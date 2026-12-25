pub mod http_stream;
pub mod platform;
pub mod secure_store;

#[tauri::command]
fn native_signal_first_frame_ready() {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .manage(http_stream::HttpStreamState::new())
        .setup(|app| {
            platform::setup(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            http_stream::native_http_stream_start,
            http_stream::native_http_stream_abort,
            secure_store::native_secure_store_get,
            secure_store::native_secure_store_set,
            secure_store::native_secure_store_remove,
            native_signal_first_frame_ready,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ADHD-Brainstorm native application");
}
