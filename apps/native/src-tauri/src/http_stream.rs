use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Method;
use serde::Serialize;
use tauri::ipc::Channel;
use tokio::sync::oneshot;
use url::Url;

const MAX_REQUEST_ID_LEN: usize = 128;
const CONNECT_TIMEOUT_SECS: u64 = 30;
const STREAM_IDLE_TIMEOUT_SECS: u64 = 120;
const INTERNAL_REDIRECT_POLICY_HEADER: &str = "x-ab-redirect-policy";
const NATIVE_FINAL_URL_HEADER: &str = "x-native-final-url";

type ActiveStreamMap = HashMap<String, (u64, oneshot::Sender<()>)>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RedirectPolicy {
    Follow,
    Manual,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase", tag = "event", content = "data")]
pub enum HttpStreamEvent {
    Meta {
        status: u16,
        headers: HashMap<String, String>,
        #[serde(rename = "finalUrl")]
        final_url: String,
    },
    Chunk {
        bytes: Vec<u8>,
    },
    Done,
    Error {
        message: String,
    },
}

pub struct HttpStreamState {
    client: reqwest::Client,
    no_redirect_client: reqwest::Client,
    active: Arc<Mutex<ActiveStreamMap>>,
    next_gen: AtomicU64,
}

impl Default for HttpStreamState {
    fn default() -> Self {
        Self::new()
    }
}

impl HttpStreamState {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let no_redirect_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_else(|_| {
                reqwest::Client::builder()
                    .redirect(reqwest::redirect::Policy::none())
                    .build()
                    .expect("failed to construct no-redirect reqwest client")
            });
        Self {
            client,
            no_redirect_client,
            active: Arc::new(Mutex::new(HashMap::new())),
            next_gen: AtomicU64::new(1),
        }
    }

    pub fn register(&self, request_id: String, cancel_tx: oneshot::Sender<()>) -> u64 {
        let generation = self.next_gen.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut guard) = self.active.lock() {
            if let Some((_, previous)) = guard.insert(request_id, (generation, cancel_tx)) {
                let _ = previous.send(());
            }
        }
        generation
    }

    pub fn abort(&self, request_id: &str) -> bool {
        if let Ok(mut guard) = self.active.lock() {
            if let Some((_, tx)) = guard.remove(request_id) {
                let _ = tx.send(());
                return true;
            }
        }
        false
    }

    pub fn remove_if_gen(&self, request_id: &str, expected_gen: u64) -> bool {
        if let Ok(mut guard) = self.active.lock() {
            if let Some((current_gen, _)) = guard.get(request_id) {
                if *current_gen == expected_gen {
                    guard.remove(request_id);
                    return true;
                }
            }
        }
        false
    }

    pub fn active_count(&self) -> usize {
        self.active.lock().map(|g| g.len()).unwrap_or(0)
    }
}

pub fn validate_request_id(request_id: &str) -> Result<(), String> {
    let trimmed = request_id.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_REQUEST_ID_LEN {
        return Err("Invalid request_id length".to_string());
    }
    if trimmed.bytes().any(|b| b.is_ascii_control()) {
        return Err("request_id contains control characters".to_string());
    }
    Ok(())
}

pub fn validate_stream_url(raw_url: &str) -> Result<Url, String> {
    let trimmed = raw_url.trim();
    let parsed = Url::parse(trimmed).map_err(|e| format!("Invalid URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => {
            return Err(format!(
                "Unsupported URL scheme '{other}': only http and https are allowed"
            ));
        }
    }
    if parsed.host_str().is_none() {
        return Err("URL must include a valid host".to_string());
    }
    Ok(parsed)
}

pub fn validate_http_method(raw_method: &str) -> Result<Method, String> {
    let trimmed = raw_method.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b.is_ascii_control()) {
        return Err("Invalid HTTP method".to_string());
    }
    let upper = trimmed.to_ascii_uppercase();
    match upper.as_str() {
        "GET" => Ok(Method::GET),
        "POST" => Ok(Method::POST),
        "PUT" => Ok(Method::PUT),
        "PATCH" => Ok(Method::PATCH),
        "DELETE" => Ok(Method::DELETE),
        "HEAD" => Ok(Method::HEAD),
        "OPTIONS" => Ok(Method::OPTIONS),
        _ => Err(format!("Unsupported HTTP method: {trimmed}")),
    }
}

pub fn parse_redirect_policy(raw_policy: Option<&str>) -> Result<RedirectPolicy, String> {
    match raw_policy.map(|v| v.trim().to_ascii_lowercase()).as_deref() {
        None | Some("") | Some("follow") => Ok(RedirectPolicy::Follow),
        Some("manual") => Ok(RedirectPolicy::Manual),
        Some(other) => Err(format!(
            "Unsupported redirect_policy '{other}': expected 'follow' or 'manual'"
        )),
    }
}

fn contains_header_injection(input: &str) -> bool {
    input
        .bytes()
        .any(|b| b == b'\r' || b == b'\n' || b == b'\0')
}

pub fn validate_and_build_headers(headers: &HashMap<String, String>) -> Result<HeaderMap, String> {
    let mut map = HeaderMap::new();
    for (raw_name, raw_value) in headers {
        if raw_name.trim().is_empty() || contains_header_injection(raw_name) {
            return Err("Invalid header name".to_string());
        }
        if contains_header_injection(raw_value) {
            return Err(format!("Invalid header value for '{raw_name}'"));
        }
        let name = HeaderName::from_bytes(raw_name.as_bytes())
            .map_err(|e| format!("Invalid header name '{raw_name}': {e}"))?;
        let value = HeaderValue::from_str(raw_value)
            .map_err(|e| format!("Invalid header value for '{raw_name}': {e}"))?;
        map.insert(name, value);
    }
    Ok(map)
}

pub fn resolve_redirect_policy_and_headers(
    headers: &HashMap<String, String>,
    explicit_policy: Option<&str>,
) -> Result<(RedirectPolicy, HeaderMap), String> {
    let mut header_policy: Option<String> = None;
    let mut outbound_headers = HashMap::with_capacity(headers.len());

    for (raw_name, raw_value) in headers {
        if raw_name
            .trim()
            .eq_ignore_ascii_case(INTERNAL_REDIRECT_POLICY_HEADER)
        {
            if contains_header_injection(raw_value) {
                return Err("Invalid redirect policy header value".to_string());
            }
            header_policy = Some(raw_value.clone());
            continue;
        }
        outbound_headers.insert(raw_name.clone(), raw_value.clone());
    }

    let policy = parse_redirect_policy(explicit_policy.or(header_policy.as_deref()))?;
    let header_map = validate_and_build_headers(&outbound_headers)?;
    Ok((policy, header_map))
}

struct ActiveStreamGuard {
    active: Arc<Mutex<ActiveStreamMap>>,
    request_id: String,
    generation: u64,
}

impl Drop for ActiveStreamGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.active.lock() {
            if let Some((current_gen, _)) = guard.get(&self.request_id) {
                if *current_gen == self.generation {
                    guard.remove(&self.request_id);
                }
            }
        }
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn native_http_stream_start(
    state: tauri::State<'_, HttpStreamState>,
    request_id: String,
    url: String,
    method: String,
    headers: HashMap<String, String>,
    body: Option<String>,
    redirect_policy: Option<String>,
    on_event: Channel<HttpStreamEvent>,
) -> Result<(), String> {
    validate_request_id(&request_id)?;
    let parsed_url = validate_stream_url(&url)?;
    let http_method = validate_http_method(&method)?;
    let (policy, header_map) =
        resolve_redirect_policy_and_headers(&headers, redirect_policy.as_deref())?;

    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    let generation = state.register(request_id.clone(), cancel_tx);

    let client = match policy {
        RedirectPolicy::Follow => state.client.clone(),
        RedirectPolicy::Manual => state.no_redirect_client.clone(),
    };
    let active = Arc::clone(&state.active);

    tauri::async_runtime::spawn(async move {
        let _guard = ActiveStreamGuard {
            active,
            request_id,
            generation,
        };

        let mut req_builder = client.request(http_method, parsed_url).headers(header_map);
        if let Some(payload) = body {
            req_builder = req_builder.body(payload);
        }

        let response = tokio::select! {
            _ = &mut cancel_rx => {
                let _ = on_event.send(HttpStreamEvent::Error {
                    message: "Stream aborted".to_string(),
                });
                return;
            }
            res = req_builder.send() => match res {
                Ok(resp) => resp,
                Err(err) => {
                    let _ = on_event.send(HttpStreamEvent::Error {
                        message: err.to_string(),
                    });
                    return;
                }
            }
        };

        let status = response.status().as_u16();
        let final_url = response.url().as_str().to_string();
        let mut resp_headers = HashMap::new();
        for (name, value) in response.headers() {
            if let Ok(val_str) = value.to_str() {
                resp_headers.insert(name.as_str().to_ascii_lowercase(), val_str.to_string());
            }
        }
        // Overwrite after copying upstream headers so remote servers can never spoof finalUrl.
        resp_headers.insert(NATIVE_FINAL_URL_HEADER.to_string(), final_url.clone());

        if on_event
            .send(HttpStreamEvent::Meta {
                status,
                headers: resp_headers,
                final_url,
            })
            .is_err()
        {
            return;
        }

        let mut stream = response.bytes_stream();
        let idle_timeout = Duration::from_secs(STREAM_IDLE_TIMEOUT_SECS);
        loop {
            tokio::select! {
                _ = &mut cancel_rx => {
                    let _ = on_event.send(HttpStreamEvent::Error {
                        message: "Stream aborted".to_string(),
                    });
                    return;
                }
                timed = tokio::time::timeout(idle_timeout, stream.next()) => match timed {
                    Ok(Some(Ok(chunk))) => {
                        if !chunk.is_empty() && on_event.send(HttpStreamEvent::Chunk { bytes: chunk.to_vec() }).is_err() {
                            return;
                        }
                    }
                    Ok(Some(Err(err))) => {
                        let _ = on_event.send(HttpStreamEvent::Error {
                            message: err.to_string(),
                        });
                        return;
                    }
                    Ok(None) => {
                        let _ = on_event.send(HttpStreamEvent::Done);
                        return;
                    }
                    Err(_) => {
                        let _ = on_event.send(HttpStreamEvent::Error {
                            message: format!("Stream idle timeout after {STREAM_IDLE_TIMEOUT_SECS}s"),
                        });
                        return;
                    }
                }
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub fn native_http_stream_abort(
    state: tauri::State<'_, HttpStreamState>,
    request_id: String,
) -> bool {
    state.abort(&request_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn validates_allowed_http_and_https_urls_only() {
        assert!(validate_stream_url("https://api.openai.com/v1/chat/completions").is_ok());
        assert!(validate_stream_url("http://127.0.0.1:11434/v1/chat/completions").is_ok());
        assert!(validate_stream_url("http://localhost:8787/api/proxy/stream").is_ok());

        assert!(validate_stream_url("file:///etc/passwd").is_err());
        assert!(validate_stream_url("tauri://localhost/index.html").is_err());
        assert!(validate_stream_url("ftp://example.com/file").is_err());
        assert!(validate_stream_url("javascript:alert(1)").is_err());
        assert!(validate_stream_url("not a url").is_err());
    }

    #[test]
    fn validates_http_methods_strictly() {
        assert_eq!(validate_http_method("post").unwrap(), Method::POST);
        assert_eq!(validate_http_method("GET").unwrap(), Method::GET);
        assert_eq!(validate_http_method("OPTIONS").unwrap(), Method::OPTIONS);

        assert!(validate_http_method("").is_err());
        assert!(validate_http_method("TRACE").is_err());
        assert!(validate_http_method("POST\r\nX-Injected: 1").is_err());
    }

    #[test]
    fn blocks_crlf_and_nul_header_injection() {
        let mut ok_headers = HashMap::new();
        ok_headers.insert("Authorization".to_string(), "Bearer sk-test".to_string());
        ok_headers.insert("Content-Type".to_string(), "application/json".to_string());
        assert!(validate_and_build_headers(&ok_headers).is_ok());

        let mut crlf_val = HashMap::new();
        crlf_val.insert("X-Test".to_string(), "ok\r\nX-Evil: true".to_string());
        assert!(validate_and_build_headers(&crlf_val).is_err());

        let mut lf_name = HashMap::new();
        lf_name.insert("X-Test\nEvil".to_string(), "value".to_string());
        assert!(validate_and_build_headers(&lf_name).is_err());

        let mut nul_val = HashMap::new();
        nul_val.insert("X-Test".to_string(), "abc\0def".to_string());
        assert!(validate_and_build_headers(&nul_val).is_err());
    }

    #[test]
    fn resolves_redirect_policy_and_strips_internal_control_header() {
        assert_eq!(parse_redirect_policy(None).unwrap(), RedirectPolicy::Follow);
        assert_eq!(
            parse_redirect_policy(Some("follow")).unwrap(),
            RedirectPolicy::Follow
        );
        assert_eq!(
            parse_redirect_policy(Some("manual")).unwrap(),
            RedirectPolicy::Manual
        );
        assert!(parse_redirect_policy(Some("error")).is_err());

        let mut raw_headers = HashMap::new();
        raw_headers.insert("Accept".to_string(), "text/html".to_string());
        raw_headers.insert(
            INTERNAL_REDIRECT_POLICY_HEADER.to_string(),
            "manual".to_string(),
        );
        let (policy, outbound) = resolve_redirect_policy_and_headers(&raw_headers, None).unwrap();
        assert_eq!(policy, RedirectPolicy::Manual);
        assert!(outbound.get(INTERNAL_REDIRECT_POLICY_HEADER).is_none());
        assert_eq!(outbound.get("accept").unwrap(), "text/html");
    }

    #[test]
    fn serializes_meta_event_with_final_url_and_location_header() {
        let mut headers = HashMap::new();
        headers.insert(
            "location".to_string(),
            "http://169.254.169.254/latest/meta-data/".to_string(),
        );
        headers.insert(
            NATIVE_FINAL_URL_HEADER.to_string(),
            "https://short.example/redirect".to_string(),
        );
        let event = HttpStreamEvent::Meta {
            status: 302,
            headers,
            final_url: "https://short.example/redirect".to_string(),
        };
        let serialized = serde_json::to_value(&event).unwrap();
        assert_eq!(serialized["event"], "meta");
        assert_eq!(serialized["data"]["status"], 302);
        assert_eq!(
            serialized["data"]["finalUrl"],
            "https://short.example/redirect"
        );
        assert_eq!(
            serialized["data"]["headers"]["location"],
            "http://169.254.169.254/latest/meta-data/"
        );
    }

    #[tokio::test]
    async fn no_redirect_client_stops_at_302_without_following_location() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let _ = socket.read(&mut buf).await;
                let resp = "HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/latest/meta-data/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        });

        let state = HttpStreamState::new();
        let target = format!("http://{addr}/start");
        let resp = state.no_redirect_client.get(&target).send().await.unwrap();
        assert_eq!(resp.status().as_u16(), 302);
        let location = resp.headers().get("location").and_then(|v| v.to_str().ok());
        assert_eq!(location, Some("http://169.254.169.254/latest/meta-data/"));
        assert_eq!(resp.url().as_str(), target);

        let _ = server.await;
    }

    #[tokio::test]
    async fn manages_abort_registry_lifecycle_without_leaks() {
        let state = HttpStreamState::new();
        assert_eq!(state.active_count(), 0);

        let (tx, rx) = oneshot::channel::<()>();
        let gen1 = state.register("req-1".to_string(), tx);
        assert!(gen1 >= 1);
        assert_eq!(state.active_count(), 1);

        assert!(state.abort("req-1"));
        assert_eq!(state.active_count(), 0);
        assert!(rx.await.is_ok());

        // Second abort is a clean no-op
        assert!(!state.abort("req-1"));

        // ActiveStreamGuard removes entry automatically on drop when generation matches
        let (tx2, _rx2) = oneshot::channel::<()>();
        let gen2 = state.register("req-2".to_string(), tx2);
        assert_eq!(state.active_count(), 1);
        {
            let _guard = ActiveStreamGuard {
                active: Arc::clone(&state.active),
                request_id: "req-2".to_string(),
                generation: gen2,
            };
        }
        assert_eq!(state.active_count(), 0);
    }

    #[tokio::test]
    async fn generation_guarded_cleanup_never_removes_reused_request_id() {
        let state = HttpStreamState::new();

        let (tx_old, rx_old) = oneshot::channel::<()>();
        let gen_old = state.register("req-shared".to_string(), tx_old);
        assert_eq!(state.active_count(), 1);

        // Re-registering the same request_id cancels the old stream and installs a newer generation
        let (tx_new, rx_new) = oneshot::channel::<()>();
        let gen_new = state.register("req-shared".to_string(), tx_new);
        assert!(gen_new > gen_old);
        assert!(rx_old.await.is_ok());
        assert_eq!(state.active_count(), 1);

        // Stale cleanup for the older generation MUST NOT remove the newer stream's entry
        assert!(!state.remove_if_gen("req-shared", gen_old));
        {
            let _stale_guard = ActiveStreamGuard {
                active: Arc::clone(&state.active),
                request_id: "req-shared".to_string(),
                generation: gen_old,
            };
        }
        assert_eq!(state.active_count(), 1);

        // Newer stream remains abortable and cleanly removed afterwards
        assert!(state.abort("req-shared"));
        assert!(rx_new.await.is_ok());
        assert_eq!(state.active_count(), 0);
    }

    #[test]
    fn validates_request_ids_and_timeout_constants() {
        assert!(validate_request_id("req-abc-123").is_ok());
        assert!(validate_request_id("").is_err());
        assert!(validate_request_id("   ").is_err());
        assert!(validate_request_id(&"a".repeat(MAX_REQUEST_ID_LEN + 1)).is_err());
        assert!(validate_request_id("req\nnewline").is_err());
        assert_eq!(CONNECT_TIMEOUT_SECS, 30);
        assert_eq!(STREAM_IDLE_TIMEOUT_SECS, 120);
    }
}
