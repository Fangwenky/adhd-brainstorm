#![cfg(target_os = "macos")]
//! Stage 1 Lane A (macOS) isolated Rust platform hook.
//! Configures the native macOS menu bar, custom menu action IPC events,
//! safe close-sync Cmd+Q quit handling, and native fullscreen transition events.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{App, AppHandle, Emitter, Manager, WebviewWindow, WindowEvent, Wry};

pub const EVENT_MACOS_MENU: &str = "native-macos-menu";
pub const EVENT_MACOS_FULLSCREEN: &str = "native-macos-fullscreen";

pub const MENU_ACTION_QUIT: &str = "quit";
pub const MENU_ACTION_SETTINGS: &str = "settings";
pub const MENU_ACTION_NEW_CANVAS: &str = "new-canvas";
pub const MENU_ACTION_NEW_NOTE: &str = "new-note";
pub const MENU_ACTION_ASK_AI: &str = "ask-ai";
pub const MENU_ACTION_TOGGLE_SIDEBAR: &str = "toggle-sidebar";
pub const MENU_ACTION_OPEN_CHAT: &str = "open-chat";
pub const MENU_ACTION_SEARCH: &str = "search";
pub const MENU_ACTION_ZOOM_IN: &str = "zoom-in";
pub const MENU_ACTION_ZOOM_OUT: &str = "zoom-out";
pub const MENU_ACTION_ZOOM_FIT: &str = "zoom-fit";
pub const MENU_ACTION_TOGGLE_THEME: &str = "toggle-theme";

pub const MENU_ACTION_IDS: &[&str] = &[
    MENU_ACTION_SETTINGS,
    MENU_ACTION_NEW_CANVAS,
    MENU_ACTION_NEW_NOTE,
    MENU_ACTION_ASK_AI,
    MENU_ACTION_TOGGLE_SIDEBAR,
    MENU_ACTION_OPEN_CHAT,
    MENU_ACTION_SEARCH,
    MENU_ACTION_ZOOM_IN,
    MENU_ACTION_ZOOM_OUT,
    MENU_ACTION_ZOOM_FIT,
    MENU_ACTION_TOGGLE_THEME,
];

#[derive(Debug, PartialEq, Eq)]
pub enum MenuDispatchTarget<'a> {
    QuitApp,
    EmitAction(&'a str),
    Ignore,
}

pub fn is_known_menu_action(id: &str) -> bool {
    MENU_ACTION_IDS.contains(&id)
}

pub fn classify_menu_event(id: &str) -> MenuDispatchTarget<'_> {
    if id == MENU_ACTION_QUIT {
        MenuDispatchTarget::QuitApp
    } else if is_known_menu_action(id) {
        MenuDispatchTarget::EmitAction(id)
    } else {
        MenuDispatchTarget::Ignore
    }
}

pub fn next_fullscreen_emission(prev: bool, current: bool) -> Option<bool> {
    if prev != current {
        Some(current)
    } else {
        None
    }
}

fn build_macos_menu(app: &App<Wry>) -> tauri::Result<Menu<Wry>> {
    let about_item = PredefinedMenuItem::about(app, Some("关于 ADHD-Brainstorm"), None)?;
    let settings_item = MenuItemBuilder::with_id(MENU_ACTION_SETTINGS, "设置…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    let services_item = PredefinedMenuItem::services(app, Some("服务"))?;
    let hide_item = PredefinedMenuItem::hide(app, Some("隐藏 ADHD-Brainstorm"))?;
    let hide_others_item = PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?;
    let show_all_item = PredefinedMenuItem::show_all(app, Some("全部显示"))?;
    // Route Cmd+Q through a custom menu item so window.close() invokes the Stage 0 close-sync guard.
    let quit_item = MenuItemBuilder::with_id(MENU_ACTION_QUIT, "退出 ADHD-Brainstorm")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;

    let app_submenu = SubmenuBuilder::new(app, "ADHD-Brainstorm")
        .item(&about_item)
        .separator()
        .item(&settings_item)
        .separator()
        .item(&services_item)
        .separator()
        .item(&hide_item)
        .item(&hide_others_item)
        .item(&show_all_item)
        .separator()
        .item(&quit_item)
        .build()?;

    let new_canvas_item = MenuItemBuilder::with_id(MENU_ACTION_NEW_CANVAS, "新建画布")
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let new_note_item = MenuItemBuilder::with_id(MENU_ACTION_NEW_NOTE, "新建笔记")
        .accelerator("CmdOrCtrl+Shift+N")
        .build(app)?;
    let close_window_item = PredefinedMenuItem::close_window(app, Some("关闭窗口"))?;

    let file_submenu = SubmenuBuilder::new(app, "文件")
        .item(&new_canvas_item)
        .item(&new_note_item)
        .separator()
        .item(&close_window_item)
        .build()?;

    let undo_item = PredefinedMenuItem::undo(app, Some("撤销"))?;
    let redo_item = PredefinedMenuItem::redo(app, Some("重做"))?;
    let cut_item = PredefinedMenuItem::cut(app, Some("剪切"))?;
    let copy_item = PredefinedMenuItem::copy(app, Some("拷贝"))?;
    let paste_item = PredefinedMenuItem::paste(app, Some("粘贴"))?;
    let select_all_item = PredefinedMenuItem::select_all(app, Some("全选"))?;
    let ask_ai_item = MenuItemBuilder::with_id(MENU_ACTION_ASK_AI, "问 AI")
        .accelerator("CmdOrCtrl+J")
        .build(app)?;

    let edit_submenu = SubmenuBuilder::new(app, "编辑")
        .item(&undo_item)
        .item(&redo_item)
        .separator()
        .item(&cut_item)
        .item(&copy_item)
        .item(&paste_item)
        .item(&select_all_item)
        .separator()
        .item(&ask_ai_item)
        .build()?;

    let toggle_sidebar_item = MenuItemBuilder::with_id(MENU_ACTION_TOGGLE_SIDEBAR, "切换侧边栏")
        .accelerator("CmdOrCtrl+\\")
        .build(app)?;
    let open_chat_item = MenuItemBuilder::with_id(MENU_ACTION_OPEN_CHAT, "打开对话")
        .accelerator("CmdOrCtrl+L")
        .build(app)?;
    let search_item = MenuItemBuilder::with_id(MENU_ACTION_SEARCH, "搜索")
        .accelerator("CmdOrCtrl+K")
        .build(app)?;
    let zoom_in_item = MenuItemBuilder::with_id(MENU_ACTION_ZOOM_IN, "放大画布")
        .accelerator("CmdOrCtrl+=")
        .build(app)?;
    let zoom_out_item = MenuItemBuilder::with_id(MENU_ACTION_ZOOM_OUT, "缩小画布")
        .accelerator("CmdOrCtrl+-")
        .build(app)?;
    let zoom_fit_item = MenuItemBuilder::with_id(MENU_ACTION_ZOOM_FIT, "适合窗口")
        .accelerator("CmdOrCtrl+0")
        .build(app)?;
    let toggle_theme_item = MenuItemBuilder::with_id(MENU_ACTION_TOGGLE_THEME, "主题：纸白 ⇄ 星图")
        .accelerator("CmdOrCtrl+Shift+L")
        .build(app)?;
    let fullscreen_item = PredefinedMenuItem::fullscreen(app, Some("进入全屏幕"))?;

    let view_submenu = SubmenuBuilder::new(app, "视图")
        .item(&toggle_sidebar_item)
        .item(&open_chat_item)
        .item(&search_item)
        .separator()
        .item(&zoom_in_item)
        .item(&zoom_out_item)
        .item(&zoom_fit_item)
        .separator()
        .item(&toggle_theme_item)
        .separator()
        .item(&fullscreen_item)
        .build()?;

    let minimize_item = PredefinedMenuItem::minimize(app, Some("最小化"))?;
    let maximize_item = PredefinedMenuItem::maximize(app, Some("缩放"))?;

    let window_submenu = SubmenuBuilder::new(app, "窗口")
        .item(&minimize_item)
        .item(&maximize_item)
        .build()?;

    MenuBuilder::new(app)
        .item(&app_submenu)
        .item(&file_submenu)
        .item(&edit_submenu)
        .item(&view_submenu)
        .item(&window_submenu)
        .build()
}

fn resolve_target_window(app_handle: &AppHandle<Wry>) -> Option<WebviewWindow<Wry>> {
    app_handle
        .get_webview_window("main")
        .or_else(|| app_handle.webview_windows().values().next().cloned())
}

fn attach_fullscreen_listener(window: WebviewWindow<Wry>) {
    let initial_fullscreen = window.is_fullscreen().unwrap_or(false);
    let last_fullscreen = Arc::new(AtomicBool::new(initial_fullscreen));
    let window_for_events = window.clone();

    window.on_window_event(move |event| {
        if !matches!(event, WindowEvent::Resized(_) | WindowEvent::Focused(true)) {
            return;
        }
        if let Ok(is_fullscreen) = window_for_events.is_fullscreen() {
            let prev = last_fullscreen.swap(is_fullscreen, Ordering::Relaxed);
            if let Some(next_state) = next_fullscreen_emission(prev, is_fullscreen) {
                let _ = window_for_events.emit(EVENT_MACOS_FULLSCREEN, next_state);
            }
        }
    });
}

pub fn setup(app: &mut App<Wry>) -> tauri::Result<()> {
    let menu = build_macos_menu(app)?;
    app.set_menu(menu)?;

    app.on_menu_event(|app_handle, event| {
        let action_id = event.id().as_ref();
        match classify_menu_event(action_id) {
            MenuDispatchTarget::QuitApp => {
                if let Some(window) = resolve_target_window(app_handle) {
                    let _ = window.close();
                } else {
                    app_handle.exit(0);
                }
            }
            MenuDispatchTarget::EmitAction(id) => {
                if let Some(window) = resolve_target_window(app_handle) {
                    let _ = window.emit(EVENT_MACOS_MENU, id);
                }
            }
            MenuDispatchTarget::Ignore => {}
        }
    });

    if let Some(main_window) = app.get_webview_window("main") {
        attach_fullscreen_listener(main_window);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn menu_action_ids_are_unique_and_recognized() {
        let unique: HashSet<&str> = MENU_ACTION_IDS.iter().copied().collect();
        assert_eq!(unique.len(), MENU_ACTION_IDS.len());
        for id in MENU_ACTION_IDS {
            assert!(is_known_menu_action(id), "missing action id: {id}");
            assert_eq!(classify_menu_event(id), MenuDispatchTarget::EmitAction(id));
        }
        assert!(!is_known_menu_action(MENU_ACTION_QUIT));
        assert!(!is_known_menu_action("unknown-action"));
        assert!(!is_known_menu_action(""));
    }

    #[test]
    fn quit_menu_event_routes_to_safe_close_sync_guard() {
        assert_eq!(
            classify_menu_event(MENU_ACTION_QUIT),
            MenuDispatchTarget::QuitApp
        );
        assert_eq!(
            classify_menu_event("unknown-action"),
            MenuDispatchTarget::Ignore
        );
    }

    #[test]
    fn fullscreen_emission_deduplicates_unchanged_state() {
        assert_eq!(next_fullscreen_emission(false, false), None);
        assert_eq!(next_fullscreen_emission(true, true), None);
        assert_eq!(next_fullscreen_emission(false, true), Some(true));
        assert_eq!(next_fullscreen_emission(true, false), Some(false));
    }

    #[test]
    fn event_names_match_frontend_contract() {
        assert_eq!(EVENT_MACOS_MENU, "native-macos-menu");
        assert_eq!(EVENT_MACOS_FULLSCREEN, "native-macos-fullscreen");
    }
}
