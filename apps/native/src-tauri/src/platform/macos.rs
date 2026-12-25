//! Stage 1 Lane A (macOS) isolated Rust platform hook.
//! Owned exclusively by the macOS worker to configure Overlay titlebar, menu bar, and traffic lights.

pub fn setup(_app: &mut tauri::App) -> tauri::Result<()> {
    Ok(())
}
