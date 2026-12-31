#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::env;
use std::io::{BufRead, BufReader, Cursor, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use zip::ZipArchive;

const DIST_ZIP: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/dist.zip"));

fn load_assets() -> HashMap<String, Vec<u8>> {
    let mut map = HashMap::new();
    let reader = Cursor::new(DIST_ZIP);
    let mut archive = ZipArchive::new(reader).expect("embedded dist.zip is valid");
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).expect("zip entry");
        if file.is_dir() {
            continue;
        }
        let name = file.name().replace('\\', "/");
        let mut data = Vec::with_capacity(file.size() as usize);
        std::io::copy(&mut file, &mut data).expect("decompress asset");
        map.insert(name, data);
    }
    map
}

fn mime_type(path: &str) -> &'static str {
    let lower = path.to_lowercase();
    if lower.ends_with(".html") || lower.ends_with(".htm") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".wasm") {
        "application/wasm"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".zip") {
        "application/zip"
    } else if lower.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if lower.ends_with(".txt") || lower.ends_with(".csv") || lower.ends_with(".pos") {
        "text/plain; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
    head_only: bool,
) {
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    if !head_only && !body.is_empty() {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn handle_client(mut stream: TcpStream, assets: Arc<HashMap<String, Vec<u8>>>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let mut reader = BufReader::new(match stream.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    });

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
        return;
    }
    // Drain request headers cleanly
    loop {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) if line == "\r\n" || line == "\n" => break,
            Ok(_) => {}
        }
    }

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("/");

    let head_only = match method {
        "GET" => false,
        "HEAD" => true,
        _ => {
            write_response(&mut stream, "405 Method Not Allowed", "text/plain; charset=utf-8", b"Method Not Allowed", false);
            return;
        }
    };

    let path_part = raw_target.split('?').next().unwrap_or("/");
    let path_part = path_part.split('#').next().unwrap_or("/");
    let decoded = percent_decode(path_part);

    if decoded.contains("..") || decoded.contains('\\') || decoded.contains('\0') {
        write_response(&mut stream, "400 Bad Request", "text/plain; charset=utf-8", b"Bad Request", head_only);
        return;
    }

    let trimmed = decoded.trim_start_matches('/');
    let key = if trimmed.is_empty() { "index.html" } else { trimmed };

    if let Some(bytes) = assets.get(key) {
        write_response(&mut stream, "200 OK", mime_type(key), bytes, head_only);
    } else {
        write_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"Not Found", head_only);
    }
}

fn find_in_path(exe: &str) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let candidate = dir.join(exe);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn find_chromium_browser() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    for env_key in ["ProgramFiles(x86)", "ProgramFiles"] {
        if let Some(base) = env::var_os(env_key) {
            let b = PathBuf::from(base);
            candidates.push(b.join("Microsoft").join("Edge").join("Application").join("msedge.exe"));
        }
    }
    if let Some(p) = find_in_path("msedge.exe") {
        candidates.push(p);
    }
    for env_key in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
        if let Some(base) = env::var_os(env_key) {
            let b = PathBuf::from(base);
            candidates.push(b.join("Google").join("Chrome").join("Application").join("chrome.exe"));
        }
    }
    if let Some(p) = find_in_path("chrome.exe") {
        candidates.push(p);
    }
    candidates.into_iter().find(|p| p.is_file())
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut no_open = false;
    let mut port: u16 = 0;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--no-open" => no_open = true,
            "--port" => {
                if let Some(val) = args.get(i + 1) {
                    if let Ok(p) = val.parse::<u16>() {
                        port = p;
                    }
                    i += 1;
                }
            }
            _ => {}
        }
        i += 1;
    }

    let assets = Arc::new(load_assets());
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("failed to bind localhost port");
    let local_port = listener.local_addr().expect("local_addr").port();
    let url = format!("http://127.0.0.1:{local_port}/");

    let server_assets = Arc::clone(&assets);
    let server_handle = thread::spawn(move || {
        for incoming in listener.incoming() {
            match incoming {
                Ok(stream) => {
                    let a = Arc::clone(&server_assets);
                    thread::spawn(move || handle_client(stream, a));
                }
                Err(_) => continue,
            }
        }
    });

    if no_open {
        let _ = server_handle.join();
        return;
    }

    if let Some(browser) = find_chromium_browser() {
        let profile_dir = env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(env::temp_dir)
            .join("GerberViewer")
            .join("profile");
        let _ = std::fs::create_dir_all(&profile_dir);

        let child = Command::new(browser)
            .arg(format!("--app={url}"))
            .arg("--window-size=1440,920")
            .arg(format!("--user-data-dir={}", profile_dir.display()))
            .arg("--new-window")
            .spawn();

        if let Ok(mut c) = child {
            let _ = c.wait();
            return;
        }
    }

    // Fallback: open in default browser and keep server alive
    let _ = Command::new("cmd")
        .args(["/C", "start", "", &url])
        .spawn();
    let _ = server_handle.join();
}
