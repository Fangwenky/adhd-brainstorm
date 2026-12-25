#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "android")]
mod android;

pub fn setup(app: &mut tauri::App) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        return macos::setup(app);
    }
    #[cfg(target_os = "windows")]
    {
        return windows::setup(app);
    }
    #[cfg(target_os = "android")]
    {
        return android::setup(app);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "android")))]
    {
        let _ = app;
        Ok(())
    }
}
