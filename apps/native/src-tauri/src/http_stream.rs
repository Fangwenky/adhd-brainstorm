use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Method;
use serde::Serialize;
use tauri::ipc::Channel;
use tokio::sync::oneshot;
use url::Url;

const MAX_REQUEST_ID_LEN: usize = 128;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase", tag = "event", content = "data")]
pub enum HttpStreamEvent {
    Meta {
        status: u16,
        headers: HashMap<String, String>,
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
    active: Arc<Mutex<HashMap<String, oneshot::Sender<()>>>>,
}

impl Default for HttpStreamState {
    fn default() -> Self {
        Self::new()
    }
}

impl HttpStreamState {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            client,
            active: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn register(&self, request_id: String, cancel_tx: oneshot::Sender<()>) {
        if let Ok(mut guard) = self.active.lock() {
            if let Some(previous) = guard.insert(request_id, cancel_tx) {
                let _ = previous.send(());
            }
        }
    }

    pub fn abort(&self, request_id: &str) -> bool {
        if let Ok(mut guard) = self.active.lock() {
            if let Some(tx) = guard.remove(request_id) {
                let _ = tx.send(());
                return true;
            }
        }
        false
    }

    pub fn remove(&self, request_id: &str) -> bool {
        if let Ok(mut guard) = self.active.lock() {
            return guard.remove(request_id).is_some();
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

fn contains_header_injection(input: &str) -> bool {
    input.bytes().any(|b| b == b'\r' || b == b'\n' || b == b'\0')
}

pub fn validate_and_build_headers(
    headers: &HashMap<String, String>,
) -> Result<HeaderMap, String> {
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

struct ActiveStreamGuard {
    active: Arc<Mutex<HashMap<String, oneshot::Sender<()>>>>,
    request_id: String,
}

impl Drop for ActiveStreamGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.active.lock() {
            guard.remove(&self.request_id);
        }
    }
}

#[tauri::command]
pub async fn native_http_stream_start(
    state: tauri::State<'_, HttpStreamState>,
    request_id: String,
    url: String,
    method: String,
    headers: HashMap<String, String>,
    body: Option<String>,
    on_event: Channel<HttpStreamEvent>,
) -> Result<(), String> {
    validate_request_id(&request_id)?;
    let parsed_url = validate_stream_url(&url)?;
    let http_method = validate_http_method(&method)?;
    let header_map = validate_and_build_headers(&headers)?;

    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    state.register(request_id.clone(), cancel_tx);

    let client = state.client.clone();
    let active = Arc::clone(&state.active);

    tauri::async_runtime::spawn(async move {
        let _guard = ActiveStreamGuard {
            active,
            request_id,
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
        let mut resp_headers = HashMap::new();
        for (name, value) in response.headers() {
            if let Ok(val_str) = value.to_str() {
                resp_headers.insert(name.as_str().to_ascii_lowercase(), val_str.to_string());
            }
        }
        let _ = on_event.send(HttpStreamEvent::Meta {
            status,
            headers: resp_headers,
        });

        let mut stream = response.bytes_stream();
        loop {
            tokio::select! {
                _ = &mut cancel_rx => {
                    let _ = on_event.send(HttpStreamEvent::Error {
                        message: "Stream aborted".to_string(),
                    });
                    return;
                }
                next_item = stream.next() => match next_item {
                    Some(Ok(chunk)) => {
                        if !chunk.is_empty() && on_event.send(HttpStreamEvent::Chunk { bytes: chunk.to_vec() }).is_err() {
                            return;
                        }
                    }
                    Some(Err(err)) => {
                        let _ = on_event.send(HttpStreamEvent::Error {
                            message: err.to_string(),
                        });
                        return;
                    }
                    None => {
                        let _ = on_event.send(HttpStreamEvent::Done);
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

    #[tokio::test]
    async fn manages_abort_registry_lifecycle_without_leaks() {
        let state = HttpStreamState::new();
        assert_eq!(state.active_count(), 0);

        let (tx, rx) = oneshot::channel::<()>();
        state.register("req-1".to_string(), tx);
        assert_eq!(state.active_count(), 1);

        assert!(state.abort("req-1"));
        assert_eq!(state.active_count(), 0);
        assert!(rx.await.is_ok());

        // Second abort is a clean no-op
        assert!(!state.abort("req-1"));

        // ActiveStreamGuard removes entry automatically on drop
        let (tx2, _rx2) = oneshot::channel::<()>();
        state.register("req-2".to_string(), tx2);
        assert_eq!(state.active_count(), 1);
        {
            let _guard = ActiveStreamGuard {
                active: Arc::clone(&state.active),
                request_id: "req-2".to_string(),
            };
        }
        assert_eq!(state.active_count(), 0);
    }
}
