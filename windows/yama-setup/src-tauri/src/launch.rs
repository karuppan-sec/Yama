//! "Launch Yama": open the analyst UI in the default browser. On the LAN (no Tailscale) the server
//! uses a self-signed certificate; the first time, it is fetched over the pinned SSH connection and
//! added to the current user's trusted roots (Windows asks the user to confirm), so the browser opens
//! the page without a warning.

use anyhow::{bail, Context, Result};
use sha2::{Digest, Sha256};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::ssh::{Auth, Conn};
use crate::store;

const CERT: &str = "/etc/yama/tls/yama.crt";

pub async fn launch(app: &AppHandle, admin: bool) -> Result<()> {
    let mut srv = store::load().context("No Yama server set up on this PC yet.")?;
    let Some(url) = srv.ui_url.clone().filter(|u| !u.is_empty()) else {
        bail!("Yama hasn't reported where its UI is yet. Finish the install, then try again.");
    };
    // Tailscale names have a real certificate; only the LAN address needs ours.
    if !url.contains(".ts.net") {
        if let Err(e) = trust_cert(&mut srv).await {
            eprintln!("certificate not trusted: {e:#}");
        }
    }
    let url = if admin { url.replace(":8443/", ":8444/").replace(".ts.net:8443", ".ts.net") } else { url };
    app.opener().open_url(url, None::<&str>)?;
    Ok(())
}

async fn trust_cert(srv: &mut store::Server) -> Result<()> {
    let key = store::key()?;
    let c = Conn::connect(&srv.host, srv.port, &srv.user, Auth::Key(&key), Some(srv.host_key.clone())).await?;
    let out = c.run(&format!("cat {CERT}")).await?;
    c.close().await;
    let ok = out.ok();
    let pem = out.stdout;
    if !ok || !pem.contains("BEGIN CERTIFICATE") {
        bail!("no certificate on the server");
    }
    let sha = format!("{:x}", Sha256::digest(pem.as_bytes()));
    if srv.trusted_cert.as_deref() == Some(sha.as_str()) {
        return Ok(());
    }
    let path = store::dir()?.join("yama-ui.crt");
    std::fs::write(&path, pem.as_bytes())?;
    if add_to_user_roots(&path).await? {
        srv.trusted_cert = Some(sha);
        store::save(srv)?;
    }
    Ok(())
}

#[cfg(windows)]
async fn add_to_user_roots(path: &std::path::Path) -> Result<bool> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let p = path.to_path_buf();
    // Windows shows its own "install this certificate?" prompt; No leaves things as they were.
    let st = tokio::task::spawn_blocking(move || {
        std::process::Command::new("certutil")
            .args(["-user", "-addstore", "-f", "Root"])
            .arg(&p)
            .creation_flags(CREATE_NO_WINDOW)
            .status()
    })
    .await??;
    Ok(st.success())
}

#[cfg(not(windows))]
async fn add_to_user_roots(_path: &std::path::Path) -> Result<bool> {
    Ok(false)
}

/// The first admin's password, read from the server (root-only file) over the pinned SSH key.
pub async fn admin_password() -> Result<String> {
    let srv = store::load().context("No Yama server set up on this PC yet.")?;
    let key = store::key()?;
    let c = Conn::connect(&srv.host, srv.port, &srv.user, Auth::Key(&key), Some(srv.host_key.clone())).await?;
    let out = c.sudo("cat /root/cape-web-admin-password", None).await?;
    c.close().await;
    let pw = out.stdout.trim().to_string();
    if !out.ok() || pw.is_empty() {
        bail!("Couldn't read it (sudo needs a password on this server). On the server run: sudo cat /root/cape-web-admin-password");
    }
    Ok(pw)
}

/// Can this PC open the UI? A plain TCP check on the UI port, with a reason when it fails.
pub async fn check_access() -> Result<String> {
    let srv = store::load().context("No Yama server set up on this PC yet.")?;
    let url = srv.ui_url.clone().unwrap_or_default();
    if url.is_empty() {
        bail!("Yama hasn't reported a UI address yet. Press Repair to set up access.");
    }
    let hostport = url.trim_start_matches("https://").trim_end_matches('/').to_string();
    let addr = if hostport.contains(':') { hostport.clone() } else { format!("{hostport}:443") };
    match tokio::time::timeout(std::time::Duration::from_secs(5), tokio::net::TcpStream::connect(&addr)).await {
        Ok(Ok(_)) => Ok(format!("OK: this PC can reach {url}")),
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
            bail!("{addr} refused the connection: the web front door isn't running. Press Repair.")
        }
        Ok(Err(e)) => bail!("Can't reach {addr}: {e}. Check the server is on and this PC is on the same network."),
        Err(_) => bail!(
            "{addr} didn't answer. Usually this PC's address isn't on Yama's allow-list (it changed, or the UI was set up for another PC). Press Repair from this PC to allow it."
        ),
    }
}

/// How to log in to the server yourself with the key this app made.
pub fn ssh_command() -> Result<String> {
    let srv = store::load().context("No Yama server set up on this PC yet.")?;
    let key = store::dir()?.join("yama_ed25519");
    let port = if srv.port == 22 { String::new() } else { format!(" -p {}", srv.port) };
    Ok(format!("ssh -i \"{}\"{port} {}@{}", key.display(), srv.user, srv.host))
}
