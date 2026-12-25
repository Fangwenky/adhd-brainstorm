//! Stage 1 Lane C (Android) isolated Rust platform hook.
//! Owned exclusively by the Android worker to configure mobile lifecycle and insets integration.

use tauri::Manager;

/// Main webview label declared in `tauri.conf.json`.
const MAIN_WEBVIEW_LABEL: &str = "main";

/// Android-specific Tauri setup hook compiled exclusively for `target_os = "android"`.
///
/// Edge-to-Edge WindowInsets, dynamic status/navigation bar appearance, zero-white-flash
/// SplashScreen, and OnBackPressedDispatcher hardware-back routing live in `MainActivity.kt`
/// (injected via `apps/native/android-patches/apply-android-patches.mjs`).
/// This hook verifies the main webview handle is registered and notifies the frontend that
/// the Android Tauri backend initialized cleanly.
pub fn setup(app: &mut tauri::App) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(MAIN_WEBVIEW_LABEL) {
        let _ = window.eval("window.__ADHD_ANDROID_TAURI_READY__ = true;");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::MAIN_WEBVIEW_LABEL;

    #[test]
    fn targets_main_webview_label() {
        assert_eq!(MAIN_WEBVIEW_LABEL, "main");
    }
}
