//! Windows 端只读本机媒体服务。
//!
//! WebView2 的自定义协议读取大图时吞吐明显低于本机 HTTP。这里只监听回环地址，
//! 页面必须携带每次启动随机生成的令牌，并通过图片 ID 访问会话中已登记的图片；
//! 不接受文件路径，也不暴露写操作。

use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::Arc,
    thread,
    time::Duration,
};

use percent_encoding::percent_decode_str;
use rand::{rngs::SysRng, TryRng};
use tauri::{AppHandle, Manager};

use super::session::{DerivedKind, SessionState};

const MAX_REQUEST_HEADER_BYTES: usize = 16 * 1024;

type MediaLoader = dyn Fn(&str, &str) -> Result<Option<Vec<u8>>, String> + Send + Sync + 'static;

/// 启动只读媒体服务并返回带会话令牌的基础地址。
pub fn start(app: AppHandle) -> Result<String, String> {
    start_with_loader(Box::new(move |kind, image_id| {
        let Some(session) = app.try_state::<SessionState>() else {
            return Ok(None);
        };
        match kind {
            "original" => session.read_original(image_id).map(Some),
            "current" => session.read_image_derived(image_id, DerivedKind::Current),
            "thumb" => session.read_image_derived(image_id, DerivedKind::Thumb),
            _ => Ok(None),
        }
    }))
}

fn start_with_loader(loader: Box<MediaLoader>) -> Result<String, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("failed to start media server: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("media server port unavailable: {error}"))?
        .port();
    let mut token_bytes = [0u8; 32];
    SysRng
        .try_fill_bytes(&mut token_bytes)
        .map_err(|error| format!("failed to generate media server token: {error}"))?;
    let token: String = token_bytes
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let accept_token = token.clone();
    let loader: Arc<MediaLoader> = Arc::from(loader);

    thread::Builder::new()
        .name("iot-media-accept".to_string())
        .spawn(move || {
            for incoming in listener.incoming() {
                let Ok(stream) = incoming else {
                    continue;
                };
                let token = accept_token.clone();
                let loader = Arc::clone(&loader);
                let spawned = thread::Builder::new()
                    .name("iot-media-request".to_string())
                    .spawn(move || handle_connection(stream, &token, loader.as_ref()));
                if let Err(error) = spawned {
                    eprintln!("failed to start media request thread: {error}");
                }
            }
        })
        .map_err(|error| format!("failed to start media server thread: {error}"))?;

    Ok(format!("http://127.0.0.1:{port}/{token}"))
}

fn handle_connection(mut stream: TcpStream, token: &str, loader: &MediaLoader) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let mut request = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => return,
            Ok(read) => {
                request.extend_from_slice(&chunk[..read]);
                if request.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
                if request.len() > MAX_REQUEST_HEADER_BYTES {
                    send_empty(&mut stream, 431, "Request Header Fields Too Large");
                    return;
                }
            }
            Err(_) => return,
        }
    }

    let head = String::from_utf8_lossy(&request);
    let request_line = head.split("\r\n").next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");

    if method == "OPTIONS" {
        send_options(&mut stream);
        return;
    }
    if method != "GET" {
        send_empty(&mut stream, 405, "Method Not Allowed");
        return;
    }

    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let path = path.strip_prefix('/').unwrap_or(path);
    let Some((provided_token, kind)) = path.split_once('/') else {
        send_empty(&mut stream, 404, "Not Found");
        return;
    };
    if !constant_time_eq(provided_token.as_bytes(), token.as_bytes()) {
        send_empty(&mut stream, 403, "Forbidden");
        return;
    }
    if !matches!(kind, "original" | "current" | "thumb") {
        send_empty(&mut stream, 404, "Not Found");
        return;
    }

    let Some(encoded_id) = query.split('&').find_map(|item| item.strip_prefix("id=")) else {
        send_empty(&mut stream, 400, "Bad Request");
        return;
    };
    let image_id = match percent_decode_str(encoded_id).decode_utf8() {
        Ok(value) if !value.is_empty() => value.into_owned(),
        _ => {
            send_empty(&mut stream, 400, "Bad Request");
            return;
        }
    };

    match loader(kind, &image_id) {
        Ok(Some(bytes)) => send_bytes(&mut stream, &bytes),
        Ok(None) => send_empty(&mut stream, 404, "Not Found"),
        Err(error)
            if error.starts_with("SOURCE_UNAVAILABLE:")
                || error.starts_with("ORIGINAL_MISSING:") =>
        {
            send_empty(&mut stream, 404, "Not Found");
        }
        Err(_) => send_empty(&mut stream, 500, "Internal Server Error"),
    }
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut difference = 0u8;
    for (a, b) in left.iter().zip(right) {
        difference |= a ^ b;
    }
    difference == 0
}

fn send_bytes(stream: &mut TcpStream, bytes: &[u8]) {
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Private-Network: true\r\nConnection: close\r\n\r\n",
        bytes.len()
    );
    if stream.write_all(header.as_bytes()).is_ok() {
        let _ = stream.write_all(bytes);
        let _ = stream.flush();
    }
}

fn send_options(stream: &mut TcpStream) {
    let header = "HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\nAccess-Control-Allow-Private-Network: true\r\nAccess-Control-Max-Age: 600\r\nConnection: close\r\n\r\n";
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.flush();
}

fn send_empty(stream: &mut TcpStream, status: u16, reason: &str) {
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Length: 0\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Private-Network: true\r\nConnection: close\r\n\r\n"
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(base: &str, path: &str) -> Vec<u8> {
        let (address, _) = base
            .strip_prefix("http://")
            .expect("http base")
            .rsplit_once('/')
            .expect("token path");
        let mut stream = TcpStream::connect(address).expect("connect media server");
        let request =
            format!("GET {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n");
        stream
            .write_all(request.as_bytes())
            .expect("write test request");
        let mut response = Vec::new();
        stream.read_to_end(&mut response).expect("read response");
        response
    }

    #[test]
    fn local_media_server_requires_token_and_serves_registered_image() {
        let base = start_with_loader(Box::new(|kind, image_id| {
            if image_id != "image-demo" {
                return Ok(None);
            }
            match kind {
                "original" => Ok(Some(b"original-bytes".to_vec())),
                "current" => Ok(Some(b"current-bytes".to_vec())),
                "thumb" => Ok(None),
                _ => Ok(None),
            }
        }))
        .expect("start local media server");
        let (_, token) = base.rsplit_once('/').expect("base token");

        let response = request(&base, &format!("/{token}/original?id=image-demo"));
        assert!(response.starts_with(b"HTTP/1.1 200 OK"));
        assert!(response.ends_with(b"original-bytes"));

        let response = request(&base, &format!("/{token}/current?id=image-demo"));
        assert!(response.starts_with(b"HTTP/1.1 200 OK"));
        assert!(response.ends_with(b"current-bytes"));

        let response = request(&base, &format!("/{token}/thumb?id=image-demo"));
        assert!(response.starts_with(b"HTTP/1.1 404 Not Found"));

        let response = request(&base, "/bad-token/original?id=image-demo");
        assert!(response.starts_with(b"HTTP/1.1 403 Forbidden"));

        let response = request(&base, &format!("/{token}/original?id=missing"));
        assert!(response.starts_with(b"HTTP/1.1 404 Not Found"));
    }
}
