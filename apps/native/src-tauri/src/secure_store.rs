use serde_json::Value;
use tauri_plugin_store::StoreExt;

pub const SECURE_STORE_FILE: &str = "adhd-brainstorm-secure.json";
const MAX_STORE_KEY_LEN: usize = 128;

pub fn validate_store_key(key: &str) -> Result<&str, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_STORE_KEY_LEN {
        return Err("Store key must be between 1 and 128 characters".to_string());
    }
    let valid_chars = trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'));
    if !valid_chars || trimmed.contains("..") {
        return Err("Store key contains forbidden characters".to_string());
    }
    Ok(trimmed)
}

#[tauri::command]
pub fn native_secure_store_get(
    app: tauri::AppHandle,
    key: String,
) -> Result<Option<String>, String> {
    let valid_key = validate_store_key(&key)?;
    let store = app.store(SECURE_STORE_FILE).map_err(|e| e.to_string())?;
    match store.get(valid_key) {
        Some(Value::String(s)) => Ok(Some(s)),
        Some(other) => Ok(Some(other.to_string())),
        None => Ok(None),
    }
}

#[tauri::command]
pub fn native_secure_store_set(
    app: tauri::AppHandle,
    key: String,
    value: String,
) -> Result<(), String> {
    let valid_key = validate_store_key(&key)?;
    let store = app.store(SECURE_STORE_FILE).map_err(|e| e.to_string())?;
    store.set(valid_key.to_string(), Value::String(value));
    store.save().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn native_secure_store_remove(app: tauri::AppHandle, key: String) -> Result<(), String> {
    let valid_key = validate_store_key(&key)?;
    let store = app.store(SECURE_STORE_FILE).map_err(|e| e.to_string())?;
    store.delete(valid_key);
    store.save().map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_secure_store_keys() {
        assert_eq!(
            validate_store_key("adhd_brainstorm_native_worker_tokens_v1").unwrap(),
            "adhd_brainstorm_native_worker_tokens_v1"
        );
        assert_eq!(
            validate_store_key("server_config:v1.0-prod").unwrap(),
            "server_config:v1.0-prod"
        );

        assert!(validate_store_key("").is_err());
        assert!(validate_store_key("   ").is_err());
        assert!(validate_store_key("../escape").is_err());
        assert!(validate_store_key("key/with/slash").is_err());
        assert!(validate_store_key("key\0nul").is_err());
        assert!(validate_store_key(&"a".repeat(MAX_STORE_KEY_LEN + 1)).is_err());
    }
}
