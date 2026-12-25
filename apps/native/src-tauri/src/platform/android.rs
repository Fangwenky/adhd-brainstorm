//! Stage 1 Lane C (Android) isolated Rust platform hook.
//! Owned exclusively by the Android worker to configure mobile lifecycle and insets integration.

pub fn setup(_app: &mut tauri::App) -> tauri::Result<()> {
    Ok(())
}
