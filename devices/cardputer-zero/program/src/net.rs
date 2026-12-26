// SPDX-License-Identifier: GPL-3.0-or-later
//! HTTP for the applets' workers (pocket-linux-worker's `http` node). The Zero
//! performs the requests itself over HTTPS, through the proxy the environment
//! names. **Of the companion's services (`https://companion.pocket/<name>/…`)
//! the Zero answers `store`**, a JSON document per name on its own disk; the
//! others run in Pocket Hub, and a request to one fails as unreached.
use pocket_linux_worker::{Call, Exchange, Failure, Request, Response};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        mpsc::{channel, Sender},
        Arc, Mutex,
    },
};

/// Requests in flight at once.
const THREADS: usize = 4;
const STACK_BYTES: usize = 512 * 1024;
const COMPANION: &str = "https://companion.pocket/";

/// The threads that perform requests, shared by every guest of the table.
#[derive(Clone)]
pub struct Net {
    calls: Sender<Call>,
}

impl Net {
    pub fn start(store: PathBuf) -> std::io::Result<Self> {
        let (calls, waiting) = channel::<Call>();
        let waiting = Arc::new(Mutex::new(waiting));
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .max_idle_connections(THREADS)
            .user_agent("pocket-shell")
            .build()
            .into();
        for index in 0..THREADS {
            let (waiting, agent, store) = (waiting.clone(), agent.clone(), store.clone());
            std::thread::Builder::new().name(format!("http-{index}")).stack_size(STACK_BYTES).spawn(move || loop {
                let next = waiting.lock().unwrap().recv();
                let Ok(call) = next else { return };
                if !call.abandoned() {
                    let answer = perform(&agent, &store, call.request());
                    call.answer(answer);
                }
            })?;
        }
        Ok(Self { calls })
    }
}

impl Exchange for Net {
    fn start(&self, call: Call) {
        // The threads live as long as the program.
        let _ = self.calls.send(call);
    }
}

fn unreached(message: impl Into<String>) -> Failure {
    Failure { reached: false, message: message.into() }
}

fn perform(agent: &ureq::Agent, store: &Path, request: &Request) -> Result<Response, Failure> {
    if let Some(rest) = request.url.strip_prefix(COMPANION) {
        return match rest.strip_prefix("store/") {
            Some(rest) => Ok(store_answer(store, &request.method, rest, &request.body)),
            None => Err(unreached("this service runs in Pocket Hub, and the Zero has no link to one")),
        };
    }
    let result = fetch(agent, request);
    if let Err(failure) = &result {
        eprintln!("pocket-shell-zero: {} {}: {}", request.method, request.url.split('?').next().unwrap_or(""), failure.message);
    }
    result
}

fn fetch(agent: &ureq::Agent, request: &Request) -> Result<Response, Failure> {
    let mut builder = ureq::http::Request::builder().method(request.method.as_str()).uri(&request.url);
    for (name, value) in &request.headers {
        builder = builder.header(name, value);
    }
    let failed = |error: ureq::Error| Failure {
        reached: !matches!(error, ureq::Error::HostNotFound | ureq::Error::ConnectionFailed | ureq::Error::BadUri(_) | ureq::Error::InvalidProxyUrl),
        message: error.to_string(),
    };
    let sent = if request.body.is_empty() && !matches!(request.method.as_str(), "POST" | "PUT" | "PATCH") {
        let message = builder.body(()).map_err(|e| unreached(e.to_string()))?;
        agent.run(agent.configure_request(message).timeout_global(Some(request.timeout)).build())
    } else {
        let message = builder.body(request.body.as_slice()).map_err(|e| unreached(e.to_string()))?;
        agent.run(agent.configure_request(message).timeout_global(Some(request.timeout)).build())
    };
    let mut response = sent.map_err(failed)?;
    let mut headers = BTreeMap::new();
    for (name, value) in response.headers() {
        if let Ok(value) = value.to_str() {
            headers.insert(name.as_str().to_ascii_lowercase(), value.to_string());
        }
    }
    let body = response.body_mut().with_config().limit(request.max_bytes as u64).read_to_vec().map_err(failed)?;
    Ok(Response { status: response.status().as_u16(), headers, body })
}

/// The store service: `GET get?name=<name>` answers `{"value":…}` (null when
/// nothing was saved), `POST set?name=<name>` saves the body, a JSON text, and
/// `POST delete?name=<name>` removes it.
fn store_answer(directory: &Path, method: &str, rest: &str, body: &[u8]) -> Response {
    let answer = |status: u16, body: String| Response {
        status,
        headers: BTreeMap::from([("content-type".to_string(), "application/json".to_string())]),
        body: body.into_bytes(),
    };
    let refuse = |status, message: &str| answer(status, serde_json::json!({ "error": message }).to_string());
    let (route, query) = rest.split_once('?').unwrap_or((rest, ""));
    let name = query.split('&').find_map(|pair| pair.strip_prefix("name=")).unwrap_or("");
    if name.is_empty() || name.len() > 64 || name.starts_with('.') || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) {
        return refuse(400, "a name is 1 to 64 letters, digits, dots, dashes or underscores");
    }
    let path = directory.join(format!("{name}.json"));
    match (method, route) {
        ("GET", "get") => match std::fs::read_to_string(&path) {
            Ok(value) => answer(200, format!("{{\"value\":{value}}}")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => answer(200, "{\"value\":null}".into()),
            Err(error) => refuse(500, &error.to_string()),
        },
        ("POST", "set") => {
            if serde_json::from_slice::<serde_json::Value>(body).is_err() {
                return refuse(400, "the body is not JSON");
            }
            let staged = directory.join(format!(".{name}.new"));
            let saved = std::fs::create_dir_all(directory).and_then(|()| std::fs::write(&staged, body)).and_then(|()| std::fs::rename(&staged, &path));
            match saved {
                Ok(()) => answer(200, "{\"ok\":true}".into()),
                Err(error) => refuse(500, &error.to_string()),
            }
        }
        ("POST", "delete") => match std::fs::remove_file(&path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => refuse(500, &error.to_string()),
            _ => answer(200, "{\"ok\":true}".into()),
        },
        _ => refuse(404, "no such route"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_store_saves_a_document_and_reads_it_back() {
        let directory = std::env::temp_dir().join(format!("pocket-shell-zero-store-{}", std::process::id()));
        let text = |r: Response| String::from_utf8(r.body).unwrap();
        assert_eq!(text(store_answer(&directory, "GET", "get?name=weather", b"")), "{\"value\":null}");
        assert_eq!(store_answer(&directory, "POST", "set?name=weather", b"{\"a\":[1]}").status, 200);
        assert_eq!(text(store_answer(&directory, "GET", "get?name=weather", b"")), "{\"value\":{\"a\":[1]}}");
        assert_eq!(store_answer(&directory, "POST", "set?name=weather", b"{").status, 400);
        assert_eq!(store_answer(&directory, "POST", "delete?name=weather", b"").status, 200);
        assert_eq!(text(store_answer(&directory, "GET", "get?name=weather", b"")), "{\"value\":null}");
        for name in ["", "../x", "a/b", ".x"] {
            assert_eq!(store_answer(&directory, "GET", &format!("get?name={name}"), b"").status, 400);
        }
        assert_eq!(store_answer(&directory, "GET", "drop?name=a", b"").status, 404);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
