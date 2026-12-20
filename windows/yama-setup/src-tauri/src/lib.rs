mod installer;
mod launch;
mod preflight;
mod ssh;
mod status;
mod store;

use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tokio::sync::Mutex;

struct AppState {
    install: installer::Shared,
    last_status: Arc<Mutex<Option<Value>>>,
}

fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

#[tauri::command]
async fn preflight(host: String, port: u16, user: String, password: String) -> Result<preflight::Report, String> {
    // A server we already know must still present the same host key.
    let pinned = store::load().filter(|s| s.host == host && s.port == port).map(|s| s.host_key);
    preflight::run(&host, port, &user, &password, pinned).await.map_err(err)
}

#[tauri::command]
async fn install_start(app: AppHandle, state: State<'_, AppState>, options: installer::Options, from: Option<String>) -> Result<(), String> {
    installer::start(app, state.install.clone(), options, from).await.map_err(err)
}

/// Open the analyst UI (admin: CAPE's own page) in the default browser.
#[tauri::command]
async fn launch_ui(app: AppHandle, admin: Option<bool>) -> Result<(), String> {
    launch::launch(&app, admin.unwrap_or(false)).await.map_err(err)
}

#[tauri::command]
async fn admin_password() -> Result<String, String> {
    launch::admin_password().await.map_err(err)
}

#[tauri::command]
async fn check_access() -> Result<String, String> {
    launch::check_access().await.map_err(err)
}

#[tauri::command]
fn ssh_command() -> Result<String, String> {
    launch::ssh_command().map_err(err)
}

#[tauri::command]
async fn install_progress(state: State<'_, AppState>) -> Result<installer::Progress, String> {
    Ok(state.install.lock().await.clone())
}

#[tauri::command]
async fn server_status(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let v = status::fetch().await.map_err(err)?;
    *state.last_status.lock().await = Some(v.clone());
    update_tray(&app, Some(&v));
    Ok(v)
}

#[tauri::command]
fn saved_server() -> Option<store::Server> {
    store::load()
}

#[tauri::command]
fn forget_server() -> Result<(), String> {
    store::forget().map_err(err)
}

/// Public keys in the user's own ~/.ssh, offered as extra logins after SSH is locked to keys.
#[tauri::command]
fn local_public_keys() -> Vec<String> {
    let Some(home) = dirs::home_dir() else { return vec![] };
    let Ok(rd) = std::fs::read_dir(home.join(".ssh")) else { return vec![] };
    rd.filter_map(|e| e.ok())
        .filter(|e| e.path().extension().is_some_and(|x| x == "pub"))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| s.starts_with("ssh-") || s.starts_with("ecdsa-"))
        .collect()
}

#[tauri::command]
fn yama_public_key() -> Result<String, String> {
    store::public_key_line().map_err(err)
}

fn problems(v: &Value) -> Vec<String> {
    let mut out = vec![];
    if let Some(m) = v["services"].as_object() {
        for (k, s) in m {
            let s = s.as_str().unwrap_or("");
            // Flag any failed unit, and core services that are not running (or not installed).
            let core = ["cape", "cape-web", "cape-processor", "cape-rooter", "yama-ctl", "yama-ui-api", "nginx", "tor@default", "libvirtd"];
            if s == "failed" || (core.contains(&k.as_str()) && s != "active") {
                out.push(format!("{k} is {s}"));
            }
        }
    }
    out
}

fn update_tray(app: &AppHandle, v: Option<&Value>) {
    let Some(tray) = app.tray_by_id("yama") else { return };
    let tip = match v {
        None => "Yama: can't reach the server".to_string(),
        Some(v) => {
            let p = problems(v);
            let running = v["vms"].as_object().map(|m| m.values().filter(|s| s == &"running").count()).unwrap_or(0);
            if p.is_empty() {
                format!("Yama: all good · CPU {}% · {} sandbox(es) busy", v["cpu_pct"], running)
            } else {
                format!("Yama: {} problem(s): {}", p.len(), p.join(", "))
            }
        }
    };
    let _ = tray.set_tooltip(Some(&tip));
}

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            install: Arc::new(Mutex::new(installer::new_progress())),
            last_status: Arc::new(Mutex::new(None)),
        })
        .setup(|app| {
            let open = MenuItem::with_id(app, "open", "Open Yama", true, None::<&str>)?;
            let ui = MenuItem::with_id(app, "ui", "Launch Yama", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &ui, &quit])?;
            TrayIconBuilder::with_id("yama")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Yama")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "open" => show(app),
                    "ui" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if launch::launch(&app, false).await.is_err() {
                                show(&app);
                            }
                        });
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                        show(tray.app_handle());
                    }
                })
                .build(app)?;

            // Background health check for the tray, once a minute, when a server is set up.
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    if store::load().is_some_and(|s| s.host_ready) {
                        let v = status::fetch().await.ok();
                        update_tray(&handle, v.as_ref());
                        let _ = handle.emit("server-status", v.clone());
                        if let Some(st) = handle.try_state::<AppState>() {
                            *st.last_status.lock().await = v;
                        }
                    }
                    tokio::time::sleep(Duration::from_secs(60)).await;
                }
            });
            Ok(())
        })
        .on_window_event(|w, e| {
            // Closing the window keeps Yama in the tray; Quit is in the tray menu.
            if let WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            preflight,
            install_start,
            install_progress,
            launch_ui,
            admin_password,
            check_access,
            ssh_command,
            server_status,
            saved_server,
            forget_server,
            local_public_keys,
            yama_public_key
        ])
        .run(tauri::generate_context!())
        .expect("error while running Yama");
}

#[cfg(test)]
mod tests {
    //! Needs a local sshd: YAMA_TEST_SSH=host:port:user:password cargo test -- --ignored
    use super::*;

    #[tokio::test]
    #[ignore]
    async fn ssh_roundtrip() {
        let spec = std::env::var("YAMA_TEST_SSH").expect("YAMA_TEST_SSH");
        let p: Vec<&str> = spec.splitn(4, ':').collect();
        let (host, port, user, pw) = (p[0], p[1].parse().unwrap(), p[2], p[3]);
        let r = preflight::run(host, port, user, pw, None).await.unwrap();
        println!("host key {} sudo {} problems {:?}", r.host_key, r.sudo_ok, r.problems);
        assert!(r.sudo_ok);
        assert!(r.host_key.starts_with("SHA256:"));
        let c = ssh::Conn::connect(host, port, user, ssh::Auth::Password(pw), Some(r.host_key.clone())).await.unwrap();
        let o = c.sudo("id -u", Some(pw)).await.unwrap();
        assert_eq!(o.stdout.trim(), "0");
        // 20 MB through stdin, then check its hash on the far side.
        let data = vec![7u8; 20 << 20];
        let up = c.upload(&data[..], "cat > /tmp/yama-up-test && sha256sum /tmp/yama-up-test", |_| {}).await.unwrap();
        use sha2::Digest;
        assert!(up.stdout.starts_with(&format!("{:x}", sha2::Sha256::digest(&data))));
        let st = c.run_streaming("bash -s", Some(status::SCRIPT.as_bytes()), |_, _| {}).await.unwrap();
        let v: Value = serde_json::from_str(st.stdout.trim()).unwrap();
        assert!(v["cpus"].as_u64().unwrap() > 0);
        // A wrong pinned key must be refused.
        let bad = ssh::Conn::connect(host, port, user, ssh::Auth::Password(pw), Some("SHA256:nope".into())).await;
        assert!(bad.is_err());
        println!("preflight facts: {}", r.facts);
    }
}

#[cfg(test)]
mod flow_tests {
    //! Against a local sshd with stubbed systemd: YAMA_TEST_SSH=host:port:user:password
    use super::*;

    #[tokio::test]
    #[ignore]
    async fn install_flow_reports_host_failure() {
        let spec = std::env::var("YAMA_TEST_SSH").expect("YAMA_TEST_SSH");
        let p: Vec<&str> = spec.splitn(4, ':').collect();
        let (host, port, user, pw) = (p[0].to_string(), p[1].parse().unwrap(), p[2].to_string(), p[3].to_string());
        let r = preflight::run(&host, port, &user, &pw, None).await.unwrap();
        let o: installer::Options = serde_json::from_value(serde_json::json!({
            "host": host, "port": port, "user": user, "password": pw, "host_key": r.host_key,
            "iso_path": "/nonexistent.iso", "extra_keys": [], "ssh_allowed_cidrs": ["127.0.0.0/8"],
            "host_firewall": false, "sudo_nopasswd": false, "timezone": "UTC", "data_disk": "none",
            "guests": 1, "tailscale": false, "tailscale_authkey": "", "guest_username": "daniel",
            "guest_fullname": "Daniel Ortiz", "guest_timezone": "India Standard Time",
            "guest_utc_offset_minutes": 330, "guest_locale": "en-IN", "acrobat": false
        })).unwrap();
        let shared = Arc::new(Mutex::new(installer::new_progress()));
        let res = installer::test_run(shared.clone(), o).await;
        let prog = shared.lock().await.clone();
        for s in &prog.steps { println!("{:>8} {:?} {}", s.id, s.state, s.detail); }
        for l in prog.log.iter().rev().take(8).rev() { println!("LOG {l}"); }
        println!("RESULT {res:?}");
        // install.sh must stop on this container (no VT-x), and the app must say why.
        let e = format!("{:#}", res.unwrap_err());
        assert!(e.contains("stopped"), "{e}");
        assert!(prog.log.iter().any(|l| l.contains("virtualization")));
    }
}
