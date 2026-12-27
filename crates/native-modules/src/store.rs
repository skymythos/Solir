use super::NativeModuleError;
use redb::{Database, ReadableDatabase, ReadableTable, TableDefinition, Value};
use std::collections::HashMap;
use std::path::Path;

const KV_TABLE: TableDefinition<&str, &str> = TableDefinition::new("solir_kv");
const HANDLE_TABLE: TableDefinition<&str, &[u8]> = TableDefinition::new("solir_handles");
const ATTENTION_TABLE: TableDefinition<&str, u64> =
    TableDefinition::new("solir_attention_dismissals");

fn storage_error(error: impl std::fmt::Display) -> NativeModuleError {
    NativeModuleError::Storage {
        message: error.to_string(),
    }
}

pub struct RedbL2Store {
    db: Database,
}

impl RedbL2Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, NativeModuleError> {
        if let Some(parent) = path
            .as_ref()
            .parent()
            .filter(|dir| !dir.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent).map_err(storage_error)?;
        }
        let db = Database::create(path).map_err(storage_error)?;
        let txn = db.begin_write().map_err(storage_error)?;
        txn.open_table(KV_TABLE).map_err(storage_error)?;
        txn.open_table(HANDLE_TABLE).map_err(storage_error)?;
        txn.open_table(ATTENTION_TABLE).map_err(storage_error)?;
        txn.commit().map_err(storage_error)?;
        Ok(Self { db })
    }

    fn put<V: Value + 'static>(
        &self,
        table: TableDefinition<&str, V>,
        key: &str,
        value: V::SelfType<'_>,
    ) -> Result<(), NativeModuleError> {
        let txn = self.db.begin_write().map_err(storage_error)?;
        txn.open_table(table)
            .map_err(storage_error)?
            .insert(key, value)
            .map_err(storage_error)?;
        txn.commit().map_err(storage_error)
    }

    fn get<V: Value + 'static, T>(
        &self,
        table: TableDefinition<&str, V>,
        key: &str,
        copy: impl FnOnce(V::SelfType<'_>) -> T,
    ) -> Result<Option<T>, NativeModuleError> {
        let txn = self.db.begin_read().map_err(storage_error)?;
        let table = txn.open_table(table).map_err(storage_error)?;
        let value = table.get(key).map_err(storage_error)?;
        Ok(value.map(|guard| copy(guard.value())))
    }

    fn remove<V: Value + 'static>(
        &self,
        table: TableDefinition<&str, V>,
        key: &str,
    ) -> Result<bool, NativeModuleError> {
        let txn = self.db.begin_write().map_err(storage_error)?;
        let existed = txn
            .open_table(table)
            .map_err(storage_error)?
            .remove(key)
            .map_err(storage_error)?
            .is_some();
        txn.commit().map_err(storage_error)?;
        Ok(existed)
    }

    pub fn set_string(&self, key: &str, value: &str) -> Result<(), NativeModuleError> {
        self.put(KV_TABLE, key, value)
    }

    pub fn get_string(&self, key: &str) -> Result<Option<String>, NativeModuleError> {
        self.get(KV_TABLE, key, str::to_owned)
    }

    pub fn remove_string(&self, key: &str) -> Result<bool, NativeModuleError> {
        self.remove(KV_TABLE, key)
    }

    pub fn put_handle(&self, handle: &str, bytes: &[u8]) -> Result<(), NativeModuleError> {
        self.put(HANDLE_TABLE, handle, bytes)
    }

    pub fn get_handle(&self, handle: &str) -> Result<Option<Vec<u8>>, NativeModuleError> {
        self.get(HANDLE_TABLE, handle, <[u8]>::to_vec)
    }

    pub fn evict_handle(&self, handle: &str) -> Result<bool, NativeModuleError> {
        self.remove(HANDLE_TABLE, handle)
    }

    pub fn ack_session_attention(
        &self,
        session_id: &str,
        dismissed_at_unix_ms: u64,
    ) -> Result<bool, NativeModuleError> {
        let key = session_id.trim();
        if key.is_empty() {
            return Err(storage_error("session_id must not be empty"));
        }
        let txn = self.db.begin_write().map_err(storage_error)?;
        {
            let mut table = txn.open_table(ATTENTION_TABLE).map_err(storage_error)?;
            if table
                .get(key)
                .map_err(storage_error)?
                .is_some_and(|previous| previous.value() >= dismissed_at_unix_ms)
            {
                return Ok(false);
            }
            table
                .insert(key, dismissed_at_unix_ms)
                .map_err(storage_error)?;
        }
        txn.commit().map_err(storage_error)?;
        Ok(true)
    }

    pub fn is_session_attention_dismissed(
        &self,
        session_id: &str,
        notification_unix_ms: u64,
    ) -> Result<bool, NativeModuleError> {
        let key = session_id.trim();
        if key.is_empty() {
            return Ok(false);
        }
        let dismissed = self.get(ATTENTION_TABLE, key, std::convert::identity)?;
        Ok(dismissed.is_some_and(|ts| ts >= notification_unix_ms))
    }
}

/// Content-addressed in-memory handle cache (fast L1 fallback / test store).
#[derive(Default)]
pub struct HandleStore {
    entries: HashMap<String, Vec<u8>>,
}

impl HandleStore {
    pub fn put(&mut self, handle: impl Into<String>, bytes: Vec<u8>) {
        self.entries.insert(handle.into(), bytes);
    }

    pub fn get(&self, handle: &str) -> Option<&[u8]> {
        self.entries.get(handle).map(|v| v.as_slice())
    }

    pub fn evict(&mut self, handle: &str) -> bool {
        self.entries.remove(handle).is_some()
    }
}
