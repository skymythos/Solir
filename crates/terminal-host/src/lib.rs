//! Stateless PTY Host Handover Buffer (Research Blueprint §1.2 & §6.4)
//! Implements the 5-step zero-loss daemon upgrade handover protocol:
//! `prepare_handover` (4 MiB buffer) -> `claim_controller` -> `resume_stream`.

use std::collections::VecDeque;

pub const HANDOVER_BUFFER_LIMIT_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HandoverPhase {
    Streaming,
    BufferingForHandover,
    ClaimedPendingResume,
}

pub struct PtyHandoverChannel {
    pub pty_id: String,
    pub controller_epoch: u64,
    pub phase: HandoverPhase,
    buffer: VecDeque<Vec<u8>>,
    buffered_bytes: usize,
    dropped_bytes: usize,
}

impl PtyHandoverChannel {
    pub fn new(pty_id: impl Into<String>, controller_epoch: u64) -> Self {
        Self {
            pty_id: pty_id.into(),
            controller_epoch,
            phase: HandoverPhase::Streaming,
            buffer: VecDeque::new(),
            buffered_bytes: 0,
            dropped_bytes: 0,
        }
    }

    pub fn prepare_handover(&mut self) {
        self.phase = HandoverPhase::BufferingForHandover;
    }

    pub fn push_pty_output(&mut self, mut chunk: Vec<u8>) {
        if self.phase == HandoverPhase::Streaming {
            return;
        }
        if chunk.len() > HANDOVER_BUFFER_LIMIT_BYTES {
            let excess = chunk.len() - HANDOVER_BUFFER_LIMIT_BYTES;
            chunk = chunk.split_off(excess);
            self.dropped_bytes += excess;
        }
        let len = chunk.len();
        while self.buffered_bytes + len > HANDOVER_BUFFER_LIMIT_BYTES {
            if let Some(evicted) = self.buffer.pop_front() {
                self.buffered_bytes -= evicted.len();
                self.dropped_bytes += evicted.len();
            } else {
                break;
            }
        }
        self.buffered_bytes += len;
        self.buffer.push_back(chunk);
    }

    pub fn snapshot_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.buffered_bytes);
        for chunk in &self.buffer {
            out.extend_from_slice(chunk);
        }
        out
    }

    pub fn buffered_bytes(&self) -> usize {
        self.buffered_bytes
    }

    pub fn claim_controller(&mut self, next_epoch: u64) -> Result<(), &'static str> {
        if next_epoch <= self.controller_epoch {
            return Err("controller epoch must be strictly monotonic");
        }
        self.controller_epoch = next_epoch;
        self.phase = HandoverPhase::ClaimedPendingResume;
        Ok(())
    }

    pub fn resume_stream(&mut self) -> Vec<Vec<u8>> {
        self.phase = HandoverPhase::Streaming;
        self.buffered_bytes = 0;
        self.buffer.drain(..).collect()
    }

    pub fn dropped_bytes(&self) -> usize {
        self.dropped_bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn five_step_handover_preserves_all_bytes_zero_loss() {
        let mut ch = PtyHandoverChannel::new("pty-1", 1);
        ch.prepare_handover();
        ch.push_pty_output(b"chunk-a ".to_vec());
        ch.push_pty_output(b"chunk-b".to_vec());

        assert!(ch.claim_controller(1).is_err());
        assert!(ch.claim_controller(2).is_ok());

        let replayed = ch.resume_stream();
        assert_eq!(replayed, vec![b"chunk-a ".to_vec(), b"chunk-b".to_vec()]);
        assert_eq!(ch.dropped_bytes(), 0);
        assert_eq!(ch.phase, HandoverPhase::Streaming);
    }
}
