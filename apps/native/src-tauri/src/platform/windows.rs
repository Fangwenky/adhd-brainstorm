//! Stage 1 Lane B (Windows) isolated Rust platform hook.
//! Owned exclusively by the Windows worker to configure WebView2 accelerator keys and window framing.

pub fn setup(_app: &mut tauri::App) -> tauri::Result<()> {
    Ok(())
}
