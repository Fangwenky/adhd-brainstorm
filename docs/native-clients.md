# Native Clients (macOS / Windows / Android) · 三端原生客户端指南

ADHD-Brainstorm provides official **macOS**, **Windows**, and **Android** native clients built on **Tauri v2**, sharing **100% of the Web spatial canvas core**, a unified Rust SSE streaming & secure storage backend, and the exact same single-owner Cloudflare D1 cloud sync protocol.

ADHD-Brainstorm 提供基于 **Tauri v2** 构建的 **macOS / Windows / Android** 三端原生客户端：前端 100% 复用 Web 空间画布核心，原生层共享同一套 Rust 零 CORS 流式内核与安全存储能力，并与 Web 端共用同一套单主人 Cloudflare D1 私有云同步协议。

---

## 1. Architecture Overview / 三端一体架构

```text
+------------------------------------------------------------------+
|  apps/web (100% Shared React 19 + Canvas2D + Lazy CM6 + Sync)    |
|  └── PlatformBridge (auto-detected Web vs Tauri Native runtime)  |
|      ├── platform/macos   (Overlay titlebar, NSMenu, fullscreen) |
|      ├── platform/windows (Frameless WebView2, monochrome bar)   |
|      └── platform/android (Edge-to-Edge insets, Splash, Back)    |
+------------------------------------------------------------------+
                              | Tauri v2 IPC / Channels
+------------------------------------------------------------------+
|  apps/native/src-tauri (Single Shared Rust Core)                 |
|  ├── http_stream.rs   (Zero-CORS reqwest SSE + mid-stream abort) |
|  ├── secure_store.rs  (Persistent token & server URL storage)    |
|  └── platform/        (macOS menu, Windows maximize, Android)    |
+------------------------------------------------------------------+
```

- **Shared Web Core (`apps/web` + `packages/shared`)**: Zero fork of canvas physics, LOD rendering, Markdown editing, E2EE vault, or sync logic. Native builds bundle `apps/web/dist` directly and automatically skip PWA Service Worker registration.
- **Unified Rust Core (`apps/native/src-tauri`)**:
  - `native_http_stream_start` / `native_http_stream_abort`: True incremental byte streaming over `reqwest` (`rustls-tls`) + Tauri IPC `Channel` with cancellation support.
  - `native_secure_store_*`: Persistent native storage (`tauri-plugin-store`) protecting server configuration and cross-origin Bearer tokens across WebKit/WebView cold restarts.
- **Platform-Tailored Shells**:
  - **macOS (`tauri.macos.conf.json`)**: Native Overlay titlebar with dynamic traffic-light safe inset (`80px` windowed / `12px` fullscreen), top drag strip, native macOS menu bar (`ADHD-Brainstorm / 文件 / 编辑 / 视图 / 窗口`), `⌘Q` close-sync guard, and `⇧⌘L` React-synced theme toggle (`纸白 ⇄ 星图`).
  - **Windows (`tauri.windows.conf.json`)**: Frameless WebView2 window with native shadow/snap, monochrome 3-button caption controls, maximized-state IPC sync, `Ctrl+Y` redo bridge, WebView2 zoom guard, and `currentUser` NSIS installer (with automatic WebView2 bootstrapper).
  - **Android (`tauri.android.conf.json` + `apps/native/android-patches/`)**: Deterministic Gradle/Kotlin patch pipeline for Edge-to-Edge `WindowInsets` (`--sat`/`--sab`/`--sal`/`--sar`/`--ime`), zero-white-flash SplashScreen + persisted theme sync, and `OnBackPressedDispatcher` layered hardware/gesture back navigation.

---

## 2. Four-Platform Cloud Sync & Local-First Offline Mode / 四端实时云同步与离线优先

### Connect Your Personal Cloudflare Worker / 首次连接个人 Cloudflare Worker

1. Deploy your own free Cloudflare Worker + D1 backend once (see [`docs/deploy-cloudflare.md`](./deploy-cloudflare.md)).
2. On first launch of any native client, enter your personal Worker URL (e.g. `https://adhd-brainstorm.your-name.workers.dev` — `https://` is added automatically if omitted; `http://localhost` / `http://127.0.0.1` is also supported for local development).
3. The connection gate automatically probes `/api/auth/status`:
   - **Existing instance**: Sign in with your account & password (or legacy password-only setup).
   - **Fresh deployment**: Create your owner account & password directly from the native client.
4. Once authenticated, **Web, macOS, Windows, and Android** stay in near-realtime sync (`280ms` outbox push debounce, visibility-gated pull, full `user_settings` + E2EE encrypted model API keys). Desktop clients also include a **window close sync guard** (up to 10s automatic wait with manual override) so edits are not lost when closing mid-sync.

### Local-First Offline Mode & Offline-to-Cloud Merge / 离线使用与离线转云端合并

- Click **「先不连云端，本地离线使用」** on the welcome screen to enter the canvas immediately with zero server setup. All data is stored locally on the device.
- Whenever you decide to bind a Cloudflare Worker later (**设置 → 同步与安全 → 连接云端** or the top-right **仅本地** badge):
  - If local canvases exist on the device, ADHD-Brainstorm automatically shows the **Local-to-Cloud Merge Confirmation** dialog:
    - **上传并合并（Upload & Merge）**: Preserves your offline canvases and uploads them to merge cleanly with your cloud workspaces.
    - **仅使用云端（Use Cloud Only）**: Discards local offline drafts and hydrates cleanly from your cloud snapshot.
- In **设置 → 同步与安全**, you can switch servers or unbind at any time (with local data wipe defaulting to **unchecked** for safety).

---

## 3. Zero-CORS BYOK Direct Streaming (Including Local & LAN Ollama) / BYOK 零 CORS 流式直连

In a browser, direct calls to many AI endpoints (such as Anthropic, custom OpenAI-compatible gateways, or local/LAN Ollama servers) are blocked by browser CORS policies and require a server proxy.

In all three native clients, **BYOK streaming defaults to direct native mode (`useProxy: false`)**:

- Requests flow directly from the Rust `reqwest` runtime (`PlatformBridge.streamHttp`) to your configured provider endpoint — **zero CORS errors, zero extra latency, and zero API traffic passing through your Cloudflare Worker**.
- Works out of the box with:
  - OpenAI / OpenAI-compatible endpoints (`https://api.openai.com/v1`, OpenRouter, DeepSeek, etc.)
  - Anthropic Messages API (`https://api.anthropic.com`)
  - Google Gemini API
  - **Local & LAN Ollama / LM Studio / vLLM** (e.g. `http://127.0.0.1:11434/v1` on macOS/Windows, or `http://192.168.x.x:11434/v1` from Android over your local network)
- Mid-stream stop/cancellation immediately aborts the underlying Rust HTTP stream via `native_http_stream_abort`.

---

## 4. First-Run Guide for Community Builds (Without Paid Certificates) / 三端免证书首次打开实操指引

Community builds published from GitHub Actions use Ad-hoc signing (macOS), unsigned NSIS (Windows), or a self-signed keystore (Android) until official signing secrets are configured.

### macOS (macOS Sequoia 15+ & macOS 11+)

1. Open the downloaded `ADHD-Brainstorm_<version>_macos-aarch64.dmg` and drag **`ADHD-Brainstorm.app`** into **Applications（应用程序）**.
2. Because the community build is Ad-hoc signed, macOS Gatekeeper may display _"ADHD-Brainstorm cannot be opened because Apple cannot check it for malicious software"_ (「无法验证开发者」 / 「已损坏」):
   - **GUI method (Sequoia 15+)**: Attempt to open the app once, dismiss the alert, then go to **System Settings → Privacy & Security → Open Anyway（系统设置 → 隐私与安全性 → 仍要打开）**.
   - **One-line Terminal method**: Remove the downloaded quarantine attribute and launch normally:

     ```sh
     xattr -cr "/Applications/ADHD-Brainstorm.app"
     ```

### Windows (Windows 10 / 11 x64)

1. Download and run `ADHD-Brainstorm_<version>_windows-x64-setup.exe`.
2. If **Windows Defender SmartScreen** displays _"Windows protected your PC"_:
   - Click **More info（更多信息）** → **Run anyway（仍要运行）**.
3. The NSIS installer installs per-user (`currentUser`, no admin prompt required) and automatically downloads the Microsoft Edge WebView2 runtime if it is not already present.

### Android (Android 7.0+ / arm64-v8a)

1. Transfer or download `ADHD-Brainstorm_<version>_android-aarch64.apk` onto your Android device and tap to install.
2. When prompted by Android, enable **Allow from this source（允许安装来自此来源的应用）** for your browser or file manager.
3. **In-place upgrades**: Android requires matching APK signing certificates to upgrade over an existing installation while keeping local data. If a future build switches from an ephemeral self-signed key to a fixed release keystore, sync your canvases to your Cloudflare Worker first, uninstall the old APK, then install the new APK.

---

## 5. Automated Releases & Official Code Signing Secrets / 自动发布与正式代码签名 Secrets 清单

The unified release workflow [`.github/workflows/release-native.yml`](../.github/workflows/release-native.yml) triggers automatically on `v*` git tags (or manually via **Actions → Release Native Clients → Run workflow** with optional `publish_draft_release: true`). It builds all three targets in parallel, verifies checksums, and creates/updates a **GitHub Draft Release** with `.dmg`, `-setup.exe`, `.apk`, and `SHA256SUMS.txt`.

To upgrade from community/self-signed builds to officially signed & notarized releases without editing workflow YAML, configure the following **Repository Secrets** in GitHub (**Settings → Secrets and variables → Actions**):

### macOS (Apple Developer ID Signing & Notarization)

| Secret                       | Required                          | Description                                                                                                                                                                               |
| ---------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APPLE_CERTIFICATE`          | Required for formal signing       | Base64-encoded `.p12` Developer ID Application certificate (`base64 -i cert.p12 \| pbcopy`). When unset, builds automatically fall back to Ad-hoc signing (`APPLE_SIGNING_IDENTITY="-"`). |
| `APPLE_CERTIFICATE_PASSWORD` | Required with `APPLE_CERTIFICATE` | Export password for the `.p12` certificate.                                                                                                                                               |
| `APPLE_SIGNING_IDENTITY`     | Optional                          | Explicit signing identity string (e.g. `Developer ID Application: Your Name (TEAMID)`). Auto-resolved by Tauri if omitted.                                                                |
| `APPLE_ID`                   | Required for notarization         | Apple ID email used with `notarytool`.                                                                                                                                                    |
| `APPLE_PASSWORD`             | Required for notarization         | App-specific password generated at `appleid.apple.com`.                                                                                                                                   |
| `APPLE_TEAM_ID`              | Required for notarization         | 10-character Apple Developer Team ID.                                                                                                                                                     |

### Windows (Authenticode Signing — SignPath or EV/OV Certificate)

Windows NSIS builds currently produce unsigned `currentUser` installers. To eliminate SmartScreen warnings in future releases, integrate either:

- **SignPath.io** (free tier for open-source projects via GitHub Actions), or
- **Azure Trusted Signing / EV Code Signing Certificate** configured in `tauri.windows.conf.json` (`bundle.windows.certificateThumbprint` / `signCommand`) with your corresponding signing secrets (`WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD` or Azure OIDC credentials).

### Android (Persistent Release Keystore)

Configure all four secrets to ensure every release APK is signed with the same persistent certificate (enabling seamless in-place upgrades without uninstalling):

| Secret                      | Required | Description                                                                                                                 |
| --------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| `ANDROID_KEYSTORE_BASE64`   | Required | Base64-encoded PKCS12/JKS keystore (`base64 -w 0 release.jks`). When unset, CI safely falls back to a self-signed keystore. |
| `ANDROID_KEYSTORE_PASSWORD` | Required | Keystore store password.                                                                                                    |
| `ANDROID_KEY_ALIAS`         | Required | Signing key alias inside the keystore.                                                                                      |
| `ANDROID_KEY_PASSWORD`      | Optional | Signing key password (defaults to `ANDROID_KEYSTORE_PASSWORD` if omitted).                                                  |
