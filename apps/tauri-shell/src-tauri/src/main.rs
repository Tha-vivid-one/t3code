#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{Manager, RunEvent};

const SERVER_HOST: &str = "127.0.0.1";
const SERVER_PORT: u16 = 3773;
const CUSTOM_SERVER_REL_ENTRY: &str = ".t3/custom-server/dist/bin.mjs";
const CUSTOM_SERVER_REL_LOG: &str = ".t3/userdata/logs/custom-server.log";

struct ServerProcessState(Mutex<Option<Child>>);

fn is_custom_server_ready() -> bool {
    let addr: SocketAddr = match format!("{SERVER_HOST}:{SERVER_PORT}").parse() {
        Ok(a) => a,
        Err(_) => return false,
    };
    let mut stream = match TcpStream::connect_timeout(&addr, Duration::from_millis(350)) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(600)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(600)));
    let req = format!(
        "GET /api/custom/external-status HTTP/1.1\r\nHost: {SERVER_HOST}:{SERVER_PORT}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 512];
    let n = match stream.read(&mut buf) {
        Ok(n) if n > 0 => n,
        _ => return false,
    };
    let head = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
    head.starts_with("http/1.1 200") && head.contains("application/json")
}

fn is_any_server_listening() -> bool {
    let addr: SocketAddr = format!("{SERVER_HOST}:{SERVER_PORT}").parse().unwrap();
    TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok()
}

fn resolve_node_binary() -> String {
    for candidate in [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
    ] {
        if PathBuf::from(candidate).exists() {
            return candidate.to_string();
        }
    }
    "node".to_string()
}

fn stop_stock_t3_if_running() {
    let _ = Command::new("osascript")
        .args(["-e", "tell application \"T3 Code (Beta)\" to quit"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();

    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if !is_any_server_listening() {
            return;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn take_fresh_pairing_url_from_log() -> Option<String> {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/Users/jarretttruett".to_string());
    let log_path = PathBuf::from(&home).join(CUSTOM_SERVER_REL_LOG);
    let content = std::fs::read_to_string(log_path).ok()?;
    let mut latest: Option<String> = None;
    for line in content.lines() {
        if let Some(rest) = line.trim().strip_prefix("Pairing URL:") {
            let url = rest.trim().to_string();
            if !url.is_empty() {
                latest = Some(url);
            }
        }
    }
    let url = latest?;
    let stamp_path = PathBuf::from(&home)
        .join(".t3")
        .join("userdata")
        .join(".tauri-last-paired-url");
    if let Ok(prev) = std::fs::read_to_string(&stamp_path) {
        if prev.trim() == url {
            // One-time pairing token was already redeemed on a previous launch; reuse session cookie.
            return None;
        }
    }
    let _ = std::fs::write(&stamp_path, &url);
    Some(url)
}

fn spawn_custom_server(pairing_url: Arc<Mutex<Option<String>>>) -> Result<Child, String> {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/Users/jarretttruett".to_string());
    let default_entry = PathBuf::from(&home)
        .join(CUSTOM_SERVER_REL_ENTRY)
        .to_string_lossy()
        .into_owned();
    let entry = std::env::var("T3_CUSTOM_SERVER_ENTRY").unwrap_or(default_entry);
    let node_bin = resolve_node_binary();
    let enriched_path = format!(
        "/opt/homebrew/bin:/usr/local/bin:{home}/.bun/bin:{home}/.cargo/bin:{home}/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    );

    let log_dir = PathBuf::from(&home)
        .join(".t3")
        .join("userdata")
        .join("logs");
    let _ = std::fs::create_dir_all(&log_dir);
    let log_path = log_dir.join("tauri-shell-server.log");
    let stderr_file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map(Stdio::from)
        .unwrap_or_else(|_| Stdio::null());

    let mut child = Command::new(node_bin)
        .args([
            &entry,
            "serve",
            "--host",
            SERVER_HOST,
            "--port",
            &SERVER_PORT.to_string(),
            "--no-browser",
        ])
        .current_dir(&home)
        .env("PATH", enriched_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(stderr_file)
        .spawn()
        .map_err(|e| format!("Failed to launch custom T3 server: {e}"))?;

    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            let mut log_writer = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&log_path)
                .ok();
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Some(rest) = line.trim().strip_prefix("Pairing URL:") {
                    let url = rest.trim().to_string();
                    if !url.is_empty() {
                        if let Ok(mut guard) = pairing_url.lock() {
                            *guard = Some(url);
                        }
                    }
                }
                if let Some(ref mut f) = log_writer {
                    let _ = writeln!(f, "{line}");
                }
            }
        });
    }

    Ok(child)
}

fn build_macos_menu(app: &tauri::App) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let app_submenu = SubmenuBuilder::new(app, "T3 Code Custom")
        .about(None)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let edit_submenu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let reload_item = MenuItemBuilder::with_id("reload", "Reload")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;

    let view_submenu = SubmenuBuilder::new(app, "View")
        .item(&reload_item)
        .separator()
        .fullscreen()
        .build()?;

    let window_submenu = SubmenuBuilder::new(app, "Window")
        .minimize()
        .item(&PredefinedMenuItem::maximize(app, None)?)
        .separator()
        .close_window()
        .build()?;

    MenuBuilder::new(app)
        .item(&app_submenu)
        .item(&edit_submenu)
        .item(&view_submenu)
        .item(&window_submenu)
        .build()
}

fn main() {
    let app = tauri::Builder::default()
        .manage(ServerProcessState(Mutex::new(None)))
        .setup(|app| {
            let menu = build_macos_menu(app)?;
            app.set_menu(menu)?;

            let app_handle = app.handle().clone();
            std::thread::spawn(move || {
                let pairing_url: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
                let mut launched_child: Option<Child> = None;

                if !is_custom_server_ready() {
                    if is_any_server_listening() {
                        stop_stock_t3_if_running();
                    }
                    match spawn_custom_server(Arc::clone(&pairing_url)) {
                        Ok(child) => launched_child = Some(child),
                        Err(err) => {
                            if let Some(win) = app_handle.get_webview_window("main") {
                                let msg = serde_json::to_string(&err).unwrap_or_default();
                                let _ = win.eval(&format!(
                                    "const el=document.getElementById('status'); if(el) el.textContent={msg};"
                                ));
                            }
                            return;
                        }
                    }
                }

                if let Some(child) = launched_child {
                    let state = app_handle.state::<ServerProcessState>();
                    if let Ok(mut guard) = state.0.lock() {
                        *guard = Some(child);
                    };
                }

                // Wait up to 120s so first-time macOS Documents permission prompt can be approved
                let deadline = Instant::now() + Duration::from_secs(120);
                while Instant::now() < deadline {
                    if is_custom_server_ready() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }

                // Give stdout reader a brief beat to capture the Pairing URL line
                std::thread::sleep(Duration::from_millis(350));

                let target = pairing_url
                    .lock()
                    .ok()
                    .and_then(|g| g.clone())
                    .or_else(take_fresh_pairing_url_from_log)
                    .unwrap_or_else(|| format!("http://{SERVER_HOST}:{SERVER_PORT}/"));

                if let Some(win) = app_handle.get_webview_window("main") {
                    if let Ok(url) = target.parse() {
                        let _ = win.navigate(url);
                    }
                }
            });

            Ok(())
        })
        .on_menu_event(|app, event| {
            if event.id() == "reload" {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.eval("window.location.reload()");
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building T3 Code Custom");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let state = app_handle.state::<ServerProcessState>();
            if let Ok(mut guard) = state.0.lock() {
                if let Some(mut child) = guard.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            };
        }
    });
}
