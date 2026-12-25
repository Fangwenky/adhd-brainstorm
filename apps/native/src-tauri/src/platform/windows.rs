//! Stage 1 Lane B (Windows) isolated Rust platform hook.
//! Owned exclusively by the Windows worker to configure frameless WebView2 framing
//! and synchronize maximized state events with the monochrome caption controls.

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{Emitter, Manager, WindowEvent};

/// Event emitted to the frontend whenever the Windows main window maximized state changes.
pub const WINDOWS_MAXIMIZED_EVENT: &str = "native-windows-maximized";

/// Pure state transition helper used by window event callbacks and unit tests.
pub fn transition_maximized_state(state: &AtomicBool, next_maximized: bool) -> Option<bool> {
    let previous = state.swap(next_maximized, Ordering::Relaxed);
    if previous != next_maximized {
        Some(next_maximized)
    } else {
        None
    }
}

/// Returns true for window events that can alter maximized/restored geometry on Windows.
pub fn should_check_maximized(event: &WindowEvent) -> bool {
    matches!(
        event,
        WindowEvent::Resized(_)
            | WindowEvent::Moved(_)
            | WindowEvent::ScaleFactorChanged { .. }
            | WindowEvent::Focused(true)
    )
}

pub fn setup(app: &mut tauri::App) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };

    // Keep the frameless shell resizable with Windows 11 system shadow & 1px border.
    let _ = window.set_decorations(false);
    let _ = window.set_resizable(true);
    let _ = window.set_shadow(true);

    let initial_maximized = window.is_maximized().unwrap_or(false);
    // Best-effort startup hint; if fired before the frontend listener attaches,
    // initWindowsPlatform() authoritatively hydrates via syncMaximizedFromBridge().
    let _ = window.emit(WINDOWS_MAXIMIZED_EVENT, initial_maximized);

    let maximized_state = Arc::new(AtomicBool::new(initial_maximized));
    let event_window = window.clone();
    window.on_window_event(move |event| {
        if !should_check_maximized(event) {
            return;
        }
        if let Ok(is_maximized) = event_window.is_maximized() {
            if let Some(changed) = transition_maximized_state(&maximized_state, is_maximized) {
                let _ = event_window.emit(WINDOWS_MAXIMIZED_EVENT, changed);
            }
        }
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::{PhysicalPosition, PhysicalSize};

    #[test]
    fn transition_maximized_state_emits_only_on_change() {
        let state = AtomicBool::new(false);
        assert_eq!(transition_maximized_state(&state, false), None);
        assert_eq!(transition_maximized_state(&state, true), Some(true));
        assert_eq!(transition_maximized_state(&state, true), None);
        assert_eq!(transition_maximized_state(&state, false), Some(false));
        assert_eq!(transition_maximized_state(&state, false), None);
    }

    #[test]
    fn should_check_maximized_matches_geometry_and_focus_events() {
        assert!(should_check_maximized(&WindowEvent::Resized(
            PhysicalSize::new(1280, 820),
        )));
        assert!(should_check_maximized(&WindowEvent::Moved(
            PhysicalPosition::new(0, 0),
        )));
        assert!(should_check_maximized(&WindowEvent::Focused(true)));
        assert!(!should_check_maximized(&WindowEvent::Focused(false)));
        assert!(!should_check_maximized(&WindowEvent::Destroyed));
    }
}
