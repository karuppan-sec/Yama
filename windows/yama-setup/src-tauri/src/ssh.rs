//! Small SSH client on top of russh: password or key login, host-key pinning, run a command
//! (optionally feeding stdin and streaming its output), and upload a file through `cat`.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use russh::client::{self, Handle};
use russh::keys::{HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::ChannelMsg;
use tokio::io::{AsyncRead, AsyncReadExt};

/// Checks the server's host key. With `expected` set, anything else is refused (possible
/// man in the middle). Without it, the key is accepted and recorded so the UI can show it.
pub struct Client {
    expected: Option<String>,
    seen: Arc<Mutex<Option<String>>>,
}

impl client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        let fp = match key {
            PublicKeyOrCertificate::PublicKey { key, .. } => key.fingerprint(HashAlg::Sha256).to_string(),
            _ => return Ok(false),
        };
        *self.seen.lock().unwrap() = Some(fp.clone());
        Ok(match &self.expected {
            Some(want) => *want == fp,
            None => true,
        })
    }
}

pub enum Auth<'a> {
    Password(&'a str),
    Key(&'a PrivateKey),
}

pub struct Conn {
    handle: Handle<Client>,
    pub host_key: String,
}

pub struct Output {
    pub code: u32,
    pub stdout: String,
    pub stderr: String,
}

impl Output {
    pub fn ok(&self) -> bool {
        self.code == 0
    }
}

/// Quote one argument for a POSIX shell.
pub fn q(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

impl Conn {
    pub async fn connect(host: &str, port: u16, user: &str, auth: Auth<'_>, expected_host_key: Option<String>) -> Result<Conn> {
        let config = Arc::new(client::Config {
            inactivity_timeout: None,
            keepalive_interval: Some(Duration::from_secs(15)),
            keepalive_max: 4,
            ..Default::default()
        });
        let seen = Arc::new(Mutex::new(None));
        let handler = Client { expected: expected_host_key.clone(), seen: seen.clone() };
        let connect = client::connect(config, (host, port), handler);
        let mut handle = match tokio::time::timeout(Duration::from_secs(15), connect).await {
            Err(_) => bail!("No answer from {host}:{port} within 15 s. Check the IP address and that the server is on."),
            Ok(Err(e)) => {
                let got = seen.lock().unwrap().clone();
                if let (Some(want), Some(got)) = (&expected_host_key, got) {
                    if *want != got {
                        bail!("The server's identity changed (host key {got}, expected {want}). If you reinstalled it, remove it in Yama and add it again; otherwise someone may be intercepting the connection.");
                    }
                }
                return Err(anyhow!(e).context(format!("Could not connect to {host}:{port}")));
            }
            Ok(Ok(h)) => h,
        };
        let res = match auth {
            Auth::Password(pw) => handle.authenticate_password(user, pw).await?,
            Auth::Key(key) => {
                let hash = handle.best_supported_rsa_hash().await?.flatten();
                handle
                    .authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key.clone()), hash))
                    .await?
            }
        };
        if !res.success() {
            bail!(match auth {
                Auth::Password(_) => "Wrong username or password (or the server does not allow password login).",
                Auth::Key(_) => "The server no longer accepts Yama's key for this user.",
            });
        }
        let host_key = seen.lock().unwrap().clone().unwrap_or_default();
        Ok(Conn { handle, host_key })
    }

    pub fn is_closed(&self) -> bool {
        self.handle.is_closed()
    }

    /// Run a command; `stdin` is written then closed. `on_line` sees each output line as it arrives.
    pub async fn run_streaming<F>(&self, cmd: &str, stdin: Option<&[u8]>, mut on_line: F) -> Result<Output>
    where
        F: FnMut(&str, bool) + Send,
    {
        let mut ch = self.handle.channel_open_session().await.context("open SSH channel")?;
        ch.exec(true, cmd).await?;
        if let Some(data) = stdin {
            ch.data(data).await?;
        }
        ch.eof().await?;
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let (mut out_pos, mut err_pos) = (0usize, 0usize);
        let mut code = None;
        while let Some(msg) = ch.wait().await {
            match msg {
                ChannelMsg::Data { ref data } => {
                    out.extend_from_slice(data);
                    emit_lines(&out, &mut out_pos, false, &mut on_line);
                }
                ChannelMsg::ExtendedData { ref data, .. } => {
                    err.extend_from_slice(data);
                    emit_lines(&err, &mut err_pos, true, &mut on_line);
                }
                ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                _ => {}
            }
        }
        Ok(Output {
            code: code.unwrap_or(255),
            stdout: String::from_utf8_lossy(&out).into_owned(),
            stderr: String::from_utf8_lossy(&err).into_owned(),
        })
    }

    pub async fn run(&self, cmd: &str) -> Result<Output> {
        self.run_streaming(cmd, None, |_, _| {}).await
    }

    /// Run as root. With a password, sudo reads it from stdin (never on the command line).
    pub async fn sudo(&self, cmd: &str, password: Option<&str>) -> Result<Output> {
        match password {
            Some(pw) => {
                let line = format!("{pw}\n");
                self.run_streaming(&format!("sudo -S -p '' bash -c {}", q(cmd)), Some(line.as_bytes()), |_, _| {}).await
            }
            None => self.run(&format!("sudo -n bash -c {}", q(cmd))).await,
        }
    }

    /// Stream `src` into `remote_cmd`'s stdin (e.g. `cat >> file`), reporting bytes sent.
    pub async fn upload<R, F>(&self, mut src: R, remote_cmd: &str, mut progress: F) -> Result<Output>
    where
        R: AsyncRead + Unpin,
        F: FnMut(u64),
    {
        let mut ch = self.handle.channel_open_session().await?;
        ch.exec(true, remote_cmd).await?;
        let mut buf = vec![0u8; 256 * 1024];
        let mut sent = 0u64;
        loop {
            let n = src.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            ch.data(&buf[..n]).await?;
            sent += n as u64;
            progress(sent);
        }
        ch.eof().await?;
        let (mut out, mut err, mut code) = (Vec::new(), Vec::new(), None);
        while let Some(msg) = ch.wait().await {
            match msg {
                ChannelMsg::Data { ref data } => out.extend_from_slice(data),
                ChannelMsg::ExtendedData { ref data, .. } => err.extend_from_slice(data),
                ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                _ => {}
            }
        }
        Ok(Output {
            code: code.unwrap_or(255),
            stdout: String::from_utf8_lossy(&out).into_owned(),
            stderr: String::from_utf8_lossy(&err).into_owned(),
        })
    }

    pub async fn close(self) {
        let _ = self.handle.disconnect(russh::Disconnect::ByApplication, "", "en").await;
    }
}

fn emit_lines<F: FnMut(&str, bool)>(buf: &[u8], pos: &mut usize, is_err: bool, f: &mut F) {
    while let Some(i) = buf[*pos..].iter().position(|&b| b == b'\n') {
        let line = String::from_utf8_lossy(&buf[*pos..*pos + i]);
        f(line.trim_end_matches('\r'), is_err);
        *pos += i + 1;
    }
}
