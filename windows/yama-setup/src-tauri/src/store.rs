//! What Yama Setup remembers on this PC: the server it manages and its own SSH key.
//! Lives in %APPDATA%\Yama. The password is never stored.

use std::path::PathBuf;

use anyhow::{Context, Result};
use russh::keys::ssh_key::LineEnding;
use russh::keys::{Algorithm, PrivateKey};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct Server {
    pub host: String,
    pub port: u16,
    pub user: String,
    /// SHA256 host-key fingerprint, pinned on first connect.
    pub host_key: String,
    /// Set once the installer finished stage 1 / stage 2.
    pub host_ready: bool,
    pub guests_ready: bool,
    /// Where the analyst UI is reachable (tailnet or LAN URL), if known.
    pub ui_url: Option<String>,
    /// SHA-256 of Yama's self-signed LAN certificate once this PC trusts it.
    #[serde(default)]
    pub trusted_cert: Option<String>,
}

pub fn dir() -> Result<PathBuf> {
    let d = dirs::data_dir().context("no AppData folder")?.join("Yama");
    std::fs::create_dir_all(&d)?;
    Ok(d)
}

pub fn load() -> Option<Server> {
    let p = dir().ok()?.join("server.json");
    serde_json::from_slice(&std::fs::read(p).ok()?).ok()
}

pub fn save(s: &Server) -> Result<()> {
    let p = dir()?.join("server.json");
    std::fs::write(p, serde_json::to_vec_pretty(s)?)?;
    Ok(())
}

pub fn forget() -> Result<()> {
    let p = dir()?.join("server.json");
    if p.exists() {
        std::fs::remove_file(p)?;
    }
    Ok(())
}

/// Yama's own ed25519 key, made on first use. Only its public half goes to the server.
pub fn key() -> Result<PrivateKey> {
    let p = dir()?.join("yama_ed25519");
    if let Ok(pem) = std::fs::read_to_string(&p) {
        return PrivateKey::from_openssh(pem).context("reading Yama's SSH key");
    }
    let mut k = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519)?;
    k.set_comment("yama-setup");
    std::fs::write(&p, k.to_openssh(LineEnding::LF)?.as_bytes())?;
    std::fs::write(dir()?.join("yama_ed25519.pub"), k.public_key().to_openssh()?)?;
    Ok(k)
}

pub fn public_key_line() -> Result<String> {
    Ok(key()?.public_key().to_openssh()?)
}
