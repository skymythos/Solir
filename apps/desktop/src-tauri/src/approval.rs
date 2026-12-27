use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use prost::Message;
use serde::{Deserialize, Deserializer};

pub(crate) const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
pub const RPC_REQUEST: u8 = 0x10;
const RPC_RESPONSE: u8 = 0x11;
const SYNC_DELTA: u8 = 0x21;
const APPROVAL_REQUEST: u32 = 10;
const APPROVAL_UPDATED: u32 = 6;
const PENDING: u32 = 1;

#[derive(Clone, PartialEq, Message)]
struct RpcRequest {
    #[prost(string, tag = "1")]
    req_id: String,
    #[prost(string, tag = "3")]
    idempotency_key: String,
    #[prost(uint32, tag = "2")]
    op: u32,
    #[prost(bytes, tag = "4")]
    payload: Vec<u8>,
}

#[derive(Clone, PartialEq, Message)]
struct RpcResponse {
    #[prost(string, tag = "1")]
    req_id: String,
    #[prost(bool, tag = "2")]
    ok: bool,
    #[prost(bytes, tag = "3")]
    payload: Vec<u8>,
    #[prost(bytes, tag = "4")]
    error: Vec<u8>,
}

fn frame(kind: u8, value: &impl Message) -> Vec<u8> {
    let len = value.encoded_len();
    let mut bytes = Vec::with_capacity(5 + len);
    bytes.push(kind);
    bytes.extend_from_slice(&(len as u32).to_be_bytes());
    value.encode_raw(&mut bytes);
    bytes
}

pub fn reply_route(sender: &str, bytes: &[u8]) -> Result<Option<(String, Vec<u8>)>, String> {
    let Some((&kind, rest)) = bytes.split_first() else {
        return Err("Missing Clef frame".into());
    };
    let (header, body) = rest.split_at_checked(4).ok_or("Missing Clef header")?;
    if header != (body.len() as u32).to_be_bytes() || body.len() > MAX_FRAME_BYTES {
        return Err("Invalid Clef frame length".into());
    }
    if kind != RPC_RESPONSE {
        return Ok(None);
    }
    if sender != "main" {
        return Err("Only the main view can answer reverse requests".into());
    }
    let mut reply = RpcResponse::decode(body).map_err(|_| "Invalid Clef reverse reply")?;
    let (route, id) = reply
        .req_id
        .split_once(':')
        .ok_or("Missing Clef reverse route")?;
    let tag = route.to_owned();
    reply.req_id = id.to_owned();
    Ok(Some((tag, frame(RPC_RESPONSE, &reply))))
}

#[derive(Clone, PartialEq, Message)]
struct SyncDelta {
    #[prost(uint32, tag = "4")]
    op: u32,
    #[prost(bytes, tag = "6")]
    payload: Vec<u8>,
}

#[derive(Clone, PartialEq, Message)]
struct ApprovalRecord {
    #[prost(string, tag = "1")]
    approval_id: String,
    #[prost(uint32, tag = "11")]
    status: u32,
}

fn parse_risk<'de, D: Deserializer<'de>>(input: D) -> Result<u32, D::Error> {
    match String::deserialize(input)?.as_str() {
        "high" => Ok(1),
        "critical" => Ok(2),
        _ => Err(serde::de::Error::custom("Unknown risk level")),
    }
}

#[derive(Clone, PartialEq, Message, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Prompt {
    #[prost(string, tag = "1")]
    approval_id: String,
    #[prost(uint32, tag = "6")]
    #[serde(deserialize_with = "parse_risk")]
    risk_level: u32,
    #[prost(string, tag = "7")]
    pub challenge_hash: String,
    #[prost(string, tag = "8")]
    pub nonce: String,
    #[prost(uint32, tag = "9")]
    text_key_index: u32,
    #[prost(string, repeated, tag = "10")]
    text_args: Vec<String>,
    #[prost(string, tag = "11")]
    target_resource: String,
    #[prost(string, tag = "12")]
    impact_scope: String,
    #[prost(bool, tag = "13")]
    allow_remember_for_project: bool,
    #[prost(int64, tag = "14")]
    expires_at_unix: i64,
}

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Once,
    Deny,
    Project,
}

impl Scope {
    pub fn name(self) -> &'static str {
        match self {
            Self::Once => "once",
            Self::Deny => "deny",
            Self::Project => "project",
        }
    }
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_secs() as i64)
        .unwrap_or(i64::MAX)
}

fn valid_field(field: &str) -> bool {
    !field.is_empty() && field.trim() == field && !field.contains(['|', '\n', '\r', '\0'])
}

#[derive(Default)]
pub struct Pending(Mutex<HashMap<String, Prompt>>);

impl Pending {
    pub fn route_request(&self, tag: &str, bytes: &[u8]) -> Option<Vec<u8>> {
        let mut rpc = RpcRequest::decode(bytes).ok()?;
        if rpc.req_id.is_empty() {
            return None;
        }
        rpc.req_id = format!("{tag}:{}", rpc.req_id);
        if rpc.op == APPROVAL_REQUEST {
            self.register(&rpc.payload);
        }
        Some(frame(RPC_REQUEST, &rpc))
    }

    pub fn observe_update(&self, kind: u8, bytes: &[u8]) {
        if kind != SYNC_DELTA {
            return;
        }
        let Ok(mut pending) = self.0.lock() else {
            return;
        };
        if pending.is_empty() {
            return;
        }
        let Ok(delta) = SyncDelta::decode(bytes) else {
            return;
        };
        if delta.op != APPROVAL_UPDATED {
            return;
        }
        let Ok(record) = ApprovalRecord::decode(delta.payload.as_slice()) else {
            return;
        };
        if record.status != PENDING {
            pending.remove(&record.approval_id);
        }
    }

    fn register(&self, bytes: &[u8]) {
        let Ok(mut pending) = self.0.lock() else {
            return;
        };
        let Ok(request) = Prompt::decode(bytes) else {
            return;
        };
        let time = now();
        pending.retain(|_, value| value.expires_at_unix > time);
        if request.approval_id.is_empty()
            || !valid_field(&request.challenge_hash)
            || !valid_field(&request.nonce)
            || request.expires_at_unix <= time
        {
            return;
        }
        pending
            .entry(request.approval_id.clone())
            .or_insert(request);
    }

    pub fn consume(&self, prompt: &Prompt, scope: Scope) -> Result<(), String> {
        let mut pending = self.0.lock().map_err(|_| "Approval state unavailable")?;
        if pending.get(&prompt.approval_id) != Some(prompt)
            || prompt.expires_at_unix <= now()
            || scope == Scope::Project && !prompt.allow_remember_for_project
        {
            return Err("No matching pending approval".into());
        }
        pending.remove(&prompt.approval_id);
        Ok(())
    }

    pub fn clear(&self) {
        if let Ok(mut pending) = self.0.lock() {
            pending.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> Prompt {
        Prompt {
            approval_id: "ap-test".into(),
            challenge_hash: "aabb".into(),
            nonce: "ccdd".into(),
            risk_level: 2,
            target_resource: "read example".into(),
            expires_at_unix: now() + 60,
            ..Default::default()
        }
    }

    fn register(pending: &Pending, prompt: &Prompt) {
        let rpc = RpcRequest {
            req_id: "kreq-1".into(),
            op: APPROVAL_REQUEST,
            payload: prompt.encode_to_vec(),
            ..Default::default()
        };
        pending.route_request("view", &rpc.encode_to_vec()).unwrap();
    }

    #[test]
    fn colliding_peer_requests_only_accept_main_replies_on_their_own_stream() {
        let pending = Pending::default();
        let rpc = RpcRequest {
            req_id: "kreq-1".into(),
            op: APPROVAL_REQUEST,
            payload: request().encode_to_vec(),
            ..Default::default()
        };
        for tag in ["detached", "overlay", "main"] {
            let forwarded = pending.route_request(tag, &rpc.encode_to_vec()).unwrap();
            assert_eq!(forwarded[0], RPC_REQUEST);
            let input = RpcRequest::decode(&forwarded[5..]).unwrap();
            assert_eq!(input.req_id, format!("{tag}:kreq-1"));
            assert_eq!(input.payload, rpc.payload);
            let response = RpcResponse {
                req_id: input.req_id,
                ok: true,
                payload: vec![1, 2, 3],
                ..Default::default()
            };
            let bytes = frame(RPC_RESPONSE, &response);
            assert!(reply_route("overlay", &bytes).is_err());
            let (route, output) = reply_route("main", &bytes).unwrap().unwrap();
            assert_eq!(route, tag);
            let decoded = RpcResponse::decode(&output[5..]).unwrap();
            assert_eq!(decoded.req_id, rpc.req_id);
            assert_eq!(decoded.payload, response.payload);
            assert!(decoded.ok);
        }
        let outbound = frame(RPC_REQUEST, &rpc);
        assert!(reply_route("overlay", &outbound).unwrap().is_none());
        assert!(reply_route("main", &[outbound.clone(), outbound].concat()).is_err());
    }

    #[test]
    fn scope_target_expiry_and_challenge_must_match_the_daemon() {
        let pending = Pending::default();
        let prompt = request();
        assert!(pending.consume(&prompt, Scope::Once).is_err());
        register(&pending, &prompt);
        assert!(pending.consume(&prompt, Scope::Project).is_err());
        for forged in [
            Prompt {
                nonce: "different".into(),
                ..prompt.clone()
            },
            Prompt {
                challenge_hash: "different".into(),
                ..prompt.clone()
            },
            Prompt {
                target_resource: "write example".into(),
                ..prompt.clone()
            },
            Prompt {
                risk_level: 1,
                ..prompt.clone()
            },
            Prompt {
                expires_at_unix: now() + 3600,
                ..prompt.clone()
            },
        ] {
            assert!(pending.consume(&forged, Scope::Once).is_err());
        }
        pending.consume(&prompt, Scope::Deny).unwrap();
        assert!(pending.consume(&prompt, Scope::Once).is_err());
        for invalid in [
            Prompt {
                nonce: "unsafe|nonce".into(),
                ..prompt.clone()
            },
            Prompt {
                expires_at_unix: now() - 1,
                ..prompt.clone()
            },
        ] {
            register(&pending, &invalid);
            assert!(pending.consume(&invalid, Scope::Once).is_err());
        }
    }

    #[test]
    fn project_scope_requires_opt_in_and_resolved_actions_are_retired() {
        let pending = Pending::default();
        let prompt = Prompt {
            allow_remember_for_project: true,
            ..request()
        };
        register(&pending, &prompt);
        pending.consume(&prompt, Scope::Project).unwrap();
        register(&pending, &prompt);
        let record = ApprovalRecord {
            approval_id: prompt.approval_id.clone(),
            status: 2,
        };
        let delta = SyncDelta {
            op: APPROVAL_UPDATED,
            payload: record.encode_to_vec(),
        };
        pending.observe_update(SYNC_DELTA, &delta.encode_to_vec());
        assert!(pending.consume(&prompt, Scope::Once).is_err());
    }
}
