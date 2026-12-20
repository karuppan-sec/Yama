//! The install run: from a fresh Ubuntu server and a password to a working Yama.
//! Everything heavy runs on the server (install.sh, build-guest.sh); this drives it over SSH,
//! survives the reboots, and reports progress to the window.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::Mutex;

use crate::ssh::{q, Auth, Conn};
use crate::store;

static PAYLOAD: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/payload.tgz"));
const REMOTE_DIR: &str = "/opt/yama";

#[derive(Deserialize, Clone, Debug)]
pub struct Options {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: String,
    pub host_key: String,
    pub iso_path: String,
    /// Extra public keys (e.g. your own ~/.ssh/id_ed25519.pub) allowed to log in after hardening.
    pub extra_keys: Vec<String>,
    pub ssh_allowed_cidrs: Vec<String>,
    /// Without Tailscale the UI is served on the LAN (https://<host>:8443) to these addresses only.
    #[serde(default)]
    pub ui_allowed_cidrs: Vec<String>,
    /// Only after the user said yes on the firewall page.
    pub host_firewall: bool,
    pub sudo_nopasswd: bool,
    pub timezone: String,
    /// "keep" (mount the existing yama-data disk), "format:<by-id path>" or "none".
    pub data_disk: String,
    pub guests: u8,
    pub tailscale: bool,
    pub tailscale_authkey: String,
    pub guest_username: String,
    pub guest_fullname: String,
    pub guest_timezone: String,
    pub guest_utc_offset_minutes: i32,
    pub guest_locale: String,
    pub acrobat: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum StepState {
    Waiting,
    Running,
    Done,
    Failed,
    Skipped,
}

#[derive(Serialize, Clone, Debug)]
pub struct Step {
    pub id: &'static str,
    pub title: &'static str,
    pub state: StepState,
    pub detail: String,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Progress {
    pub running: bool,
    pub steps: Vec<Step>,
    pub log: Vec<String>,
    pub error: Option<String>,
    /// Shown once at the end: where to log in and the first admin's password.
    pub result: Option<serde_json::Value>,
}

pub type Shared = Arc<Mutex<Progress>>;

const STEPS: &[(&str, &str)] = &[
    ("connect", "Connect and check the server"),
    ("key", "Give Yama its own SSH key"),
    ("upload", "Copy the installer to the server"),
    ("host", "Install the host: KVM, CAPE, Tor, web UI, hardening (2 to 3 hours, reboots once)"),
    ("iso", "Copy your Windows ISO to the server"),
    ("guest", "Build the Windows analysis guest (about 1 hour)"),
    ("clone", "Add the second guest as a linked clone"),
    ("finish", "Final checks"),
];

pub(crate) struct Run {
    /// None in tests.
    app: Option<AppHandle>,
    shared: Shared,
    o: Options,
    /// Index into STEPS of the first step to run; earlier steps are kept from the last run.
    from: usize,
}

fn step_index(id: &str) -> Option<usize> {
    STEPS.iter().position(|(s, _)| *s == id)
}

impl Run {
    fn skip(&self, id: &str) -> bool {
        step_index(id).map_or(false, |i| i < self.from)
    }

    async fn emit(&self) {
        let p = self.shared.lock().await.clone();
        if let Some(app) = &self.app {
            let _ = app.emit("install-progress", p);
        }
    }
    async fn set(&self, id: &str, state: StepState, detail: impl Into<String>) {
        {
            let mut p = self.shared.lock().await;
            if let Some(s) = p.steps.iter_mut().find(|s| s.id == id) {
                s.state = state;
                s.detail = detail.into();
            }
        }
        self.emit().await;
    }
    async fn log(&self, line: impl Into<String>) {
        {
            let mut p = self.shared.lock().await;
            p.log.push(line.into());
            let n = p.log.len();
            if n > 2000 {
                p.log.drain(0..n - 2000);
            }
        }
        self.emit().await;
    }
    fn pw(&self) -> Option<&str> {
        Some(self.o.password.as_str())
    }

    async fn key_conn(&self) -> Result<Conn> {
        let key = store::key()?;
        Conn::connect(&self.o.host, self.o.port, &self.o.user, Auth::Key(&key), Some(self.o.host_key.clone())).await
    }

    /// After a reboot the server is gone for a while: keep trying for up to 20 minutes.
    async fn reconnect(&self) -> Result<Conn> {
        for i in 0..120 {
            match self.key_conn().await {
                Ok(c) => return Ok(c),
                Err(e) if i % 6 == 0 => self.log(format!("waiting for the server to come back: {e:#}")).await,
                Err(_) => {}
            }
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
        bail!("The server did not come back within 20 minutes. Check its screen; once it is up, press Resume.")
    }

    fn config_json(&self, pubkey: &str) -> serde_json::Value {
        let mut keys = vec![pubkey.to_string()];
        keys.extend(self.o.extra_keys.iter().map(|k| k.trim().to_string()).filter(|k| !k.is_empty()));
        let (device, wipe) = match self.o.data_disk.strip_prefix("format:") {
            Some(dev) => (dev.to_string(), true),
            None => (String::new(), false),
        };
        json!({
            "yama_user": self.o.user,
            "ssh_authorized_keys": keys,
            "ssh_allowed_cidrs": self.o.ssh_allowed_cidrs,
            "host_firewall": self.o.host_firewall,
            "sudo_nopasswd": self.o.sudo_nopasswd,
            "wifi": { "ssid": "", "password": "", "realtek_rtw88_fix": "auto" },
            "host_timezone": self.o.timezone,
            "no_sleep": true,
            "screen_watch": true,
            "data_disk": { "label": "yama-data", "mount": "/srv/yama-data", "device": device, "wipe": wipe },
            "vm_pool": { "name": "yama-images", "vg": "ubuntu-vg", "size": "100G", "mount": "/var/lib/libvirt/images/yama" },
            "antivm_profile": "auto",
            "cape": {
                "repo": "https://github.com/kevoreilly/CAPEv2.git",
                "version": "cd68b9fda05d8e3c8e90ff4fcff8aaa28fe35f1d",
                "vm_network": "192.168.122",
                "resultserver_port": 62743
            },
            "lan_ui": {
                "enabled": !self.o.tailscale,
                "host": self.o.host,
                "allowed_cidrs": self.o.ui_allowed_cidrs
            },
            "remote_access": {
                "tailscale": self.o.tailscale,
                "hostname": "yama",
                "authkey": self.o.tailscale_authkey,
                "serve_cape_ui": true,
                "cape_login": true,
                "cape_admin": "admin"
            },
            "guest": {
                "name": "win10-01",
                "ip": "192.168.122.101",
                "memory_gib": 4, "vcpus": 2, "disk_gb": 60, "edition": "Pro",
                "username": self.o.guest_username.trim(),
                "fullname": self.o.guest_fullname.trim(),
                "computer_name": "auto",
                "timezone": self.o.guest_timezone,
                "utc_offset_minutes": self.o.guest_utc_offset_minutes,
                "system_locale": self.o.guest_locale,
                "user_locale": self.o.guest_locale,
                "input_locale": "0409:00000409",
                "acrobat": self.o.acrobat
            },
            "clones": if self.o.guests > 1 { json!([{ "name": "win10-02", "ip": "192.168.122.102" }]) } else { json!([]) }
        })
    }

    // ---- steps -------------------------------------------------------------------------------

    async fn step_connect(&self) -> Result<()> {
        self.set("connect", StepState::Running, "").await;
        // On a re-run the server may already refuse passwords (SSH hardening): try Yama's key first.
        let (c, by_key) = match self.key_conn().await {
            Ok(c) => (c, true),
            Err(_) => (
                Conn::connect(&self.o.host, self.o.port, &self.o.user, Auth::Password(&self.o.password), Some(self.o.host_key.clone())).await?,
                false,
            ),
        };
        let s = c.sudo("true", self.pw()).await?;
        if !s.ok() {
            bail!("{} can't use sudo with that password. Use the account made when Ubuntu was installed.", self.o.user);
        }
        self.set("connect", StepState::Done, "").await;

        self.set("key", StepState::Running, "").await;
        if !by_key {
            let pubkey = store::public_key_line()?;
            let cmd = format!(
                "umask 077; mkdir -p ~/.ssh; touch ~/.ssh/authorized_keys; grep -qxF {k} ~/.ssh/authorized_keys || echo {k} >> ~/.ssh/authorized_keys",
                k = q(&pubkey)
            );
            let r = c.run(&cmd).await?;
            if !r.ok() {
                bail!("could not add Yama's key: {}", r.stderr);
            }
            // Prove the key works before anything turns password login off.
            self.key_conn().await.context("Yama's key was added but logging in with it failed")?.close().await;
        }
        c.close().await;
        self.set("key", StepState::Done, "").await;
        Ok(())
    }

    async fn step_upload(&self, c: &Conn) -> Result<()> {
        self.set("upload", StepState::Running, format!("{} KB", PAYLOAD.len() / 1024)).await;
        let tmp = "/tmp/yama-payload.tgz";
        let r = c.upload(PAYLOAD, &format!("umask 077; cat > {tmp}"), |_| {}).await?;
        if !r.ok() {
            bail!("upload failed: {}", r.stderr);
        }
        let want = format!("{:x}", Sha256::digest(PAYLOAD));
        let cfg = serde_json::to_string_pretty(&self.config_json(&store::public_key_line()?))?;
        // config/yama.yml is JSON (a subset of YAML); written root-only because it may hold a Tailscale key.
        let script = format!(
            r#"set -e
echo "{want}  {tmp}" | sha256sum -c --quiet
mkdir -p {d}
if [ -f {d}/config/yama.yml ]; then cp -a {d}/config/yama.yml /tmp/yama.yml.keep; fi
find {d} -mindepth 1 -maxdepth 1 ! -name config -exec rm -rf {{}} +
tar -xzf {tmp} -C {d} --no-same-owner
rm -f {tmp}
chmod 755 {d} {d}/install.sh {d}/guest/build-guest.sh
mkdir -p {d}/config
umask 077
cat > {d}/config/yama.yml <<'YAMA_CONFIG_EOF'
{cfg}
YAMA_CONFIG_EOF
chmod 600 {d}/config/yama.yml
"#,
            d = REMOTE_DIR
        );
        let r = c.sudo(&script, self.pw()).await?;
        if !r.ok() {
            bail!("could not unpack the installer: {}", r.stderr.trim());
        }
        self.set("upload", StepState::Done, "").await;
        Ok(())
    }

    /// Current size of a log, so following it starts with this run's lines.
    async fn log_size(&self, c: &Conn, path: &str) -> u64 {
        match c.sudo(&format!("stat -c %s {} 2>/dev/null || echo 0", q(path)), self.pw()).await {
            Ok(o) => o.stdout.trim().parse().unwrap_or(0),
            Err(_) => 0,
        }
    }

    /// Start a long job as a transient systemd unit, so it outlives this SSH session and this PC.
    async fn start_unit(&self, c: &Conn, unit: &str, cmd: &str) -> Result<()> {
        let s = format!(
            "systemctl reset-failed {unit} 2>/dev/null || true; systemctl is-active --quiet {unit} && exit 0; \
             systemd-run --unit={unit} --description='Yama installer' --property=KillMode=process --property=IgnoreSIGPIPE=no {cmd}"
        );
        let r = c.sudo(&s, self.pw()).await?;
        if !r.ok() {
            bail!("could not start {unit}: {}", r.stderr.trim());
        }
        Ok(())
    }

    /// Follow a job's log until `done_file` appears. Survives reboots (install.sh resumes itself).
    async fn follow(&self, step: &str, unit: &str, log_file: &str, done_file: &str, from: u64) -> Result<()> {
        let mut c = self.key_conn().await?;
        let mut offset: u64 = from;
        let mut last_task = String::new();
        let mut quiet_fails = 0;
        loop {
            if c.is_closed() {
                self.set(step, StepState::Running, "server is rebooting…").await;
                c = self.reconnect().await?;
            }
            // One round trip: new log bytes, then the job state on the last line.
            let probe = format!(
                "f={lf}; s=$(stat -c %s $f 2>/dev/null || echo 0); o={offset}; [ $s -lt $o ] && o=0; \
                 echo OFFSET=$o; tail -c +$((o+1)) $f 2>/dev/null | head -c 262144; echo; \
                 d=no; test -f {done_file} && d=yes; \
                 echo STATE=$d $(systemctl is-active {unit} 2>/dev/null) $(systemctl is-active yama-install-resume 2>/dev/null) $(systemctl is-enabled yama-install-resume 2>/dev/null)",
                lf = log_file
            );
            let out = match c.sudo(&probe, self.pw()).await {
                Ok(o) => o,
                Err(_) => {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    continue;
                }
            };
            let text = out.stdout;
            let (head, rest) = text.split_once('\n').unwrap_or(("", ""));
            let base: u64 = head.strip_prefix("OFFSET=").and_then(|v| v.trim().parse().ok()).unwrap_or(0);
            let (chunk, state) = match rest.rfind("\nSTATE=") {
                Some(i) => (&rest[..i], rest[i + 7..].trim().to_string()),
                None => (rest, String::new()),
            };
            // Only consume whole lines; a half-written line is read again next time.
            let whole = match chunk.rfind('\n') {
                Some(i) => &chunk[..=i],
                None => "",
            };
            offset = base + whole.len() as u64;
            for line in whole.lines().filter(|l| !l.trim().is_empty()) {
                if let Some(t) = line.strip_prefix("TASK [").and_then(|t| t.split(']').next()) {
                    last_task = t.to_string();
                    self.set(step, StepState::Running, last_task.clone()).await;
                } else if line.starts_with('[') && line.contains("] ") && step != "host" {
                    // build-guest.sh lines: "[date time] message"
                    let msg = line.splitn(2, "] ").nth(1).unwrap_or("").to_string();
                    last_task = msg.clone();
                    self.set(step, StepState::Running, msg).await;
                }
                self.log(line.to_string()).await;
            }
            // STATE=<done file yes|no> <job unit> <resume unit> <resume enabled?>
            let f: Vec<&str> = state.split_whitespace().collect();
            let get = |i: usize| f.get(i).copied().unwrap_or("");
            let busy = |s: &str| matches!(s, "active" | "activating" | "reloading" | "deactivating");
            let (done_file, unit, resume, resume_on) = (get(0) == "yes", get(1), get(2), get(3) == "enabled");
            let running = busy(unit) || busy(resume) || (resume_on && resume != "failed");
            if done_file && !running {
                return Ok(());
            }
            if running || f.is_empty() {
                quiet_fails = 0;
            } else {
                // Give a just-started unit a moment to show up before calling it dead.
                quiet_fails += 1;
                if quiet_fails >= 3 {
                    // The job's own last words (systemd keeps them even when the log file has none).
                    if let Ok(j) = c.sudo(&format!("journalctl -u {unit} -n 12 --no-pager -o cat 2>/dev/null"), self.pw()).await {
                        for l in j.stdout.lines().filter(|l| !l.trim().is_empty()) {
                            self.log(format!("[{unit}] {l}")).await;
                        }
                    }
                    bail!(
                        "The installer stopped at: {}. The last lines of the log say why; fix it and press Resume.",
                        if last_task.is_empty() { "the start" } else { &last_task }
                    );
                }
            }
            tokio::time::sleep(Duration::from_secs(4)).await;
        }
    }

    async fn step_host(&self, c: &Conn) -> Result<()> {
        self.set("host", StepState::Running, "").await;
        // Always re-run: every role is idempotent, so this applies changed settings and is quick when
        // nothing changed. host-done is rewritten at the end of each good run, so drop the old one first.
        c.sudo("rm -f /var/lib/yama-install/host-done", self.pw()).await?;
        let from = self.log_size(c, "/var/log/yama-install.log").await;
        self.start_unit(c, "yama-install", &format!("{REMOTE_DIR}/install.sh --auto-reboot")).await?;
        self.follow("host", "yama-install", "/var/log/yama-install.log", "/var/lib/yama-install/host-done", from).await?;
        self.set("host", StepState::Done, "").await;
        Ok(())
    }

    fn iso_name(&self) -> Result<String> {
        let name = PathBuf::from(&self.o.iso_path)
            .file_name()
            .context("ISO path has no file name")?
            .to_string_lossy()
            .to_string();
        if name.contains('/') || name.contains('\'') {
            bail!("rename the ISO to a plain file name first");
        }
        Ok(name)
    }

    async fn step_iso(&self, c: &Conn) -> Result<String> {
        self.set("iso", StepState::Running, "checking the ISO").await;
        let local = PathBuf::from(&self.o.iso_path);
        let name = self.iso_name()?;
        let size = tokio::fs::metadata(&local).await.context("can't read the ISO")?.len();
        // Hash locally first so a damaged copy is caught on the server.
        let mut f = tokio::fs::File::open(&local).await?;
        let mut h = Sha256::new();
        let mut buf = vec![0u8; 4 << 20];
        let mut done = 0u64;
        loop {
            let n = f.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
            done += n as u64;
            if done % (256 << 20) < (4 << 20) {
                self.set("iso", StepState::Running, format!("checking the ISO: {}%", done * 100 / size.max(1))).await;
            }
        }
        let sha = format!("{:x}", h.finalize());
        let dir = "/srv/yama-data/iso";
        let remote = format!("{dir}/{name}");
        c.sudo(&format!("mkdir -p {dir} && chown {u} {dir}", u = q(&self.o.user)), self.pw()).await?;
        let have: u64 = c.run(&format!("stat -c %s {} 2>/dev/null || echo 0", q(&remote))).await?.stdout.trim().parse().unwrap_or(0);
        if have > size {
            c.run(&format!("rm -f {}", q(&remote))).await?;
        }
        let start = if have > size { 0 } else { have };
        if start < size {
            let mut f = tokio::fs::File::open(&local).await?;
            f.seek(std::io::SeekFrom::Start(start)).await?;
            let app = self.app.clone();
            let shared = self.shared.clone();
            let mut last = 0u64;
            let r = c
                .upload(f, &format!("cat >> {}", q(&remote)), move |sent| {
                    let total = start + sent;
                    if total - last >= 64 << 20 {
                        last = total;
                        let pct = total * 100 / size.max(1);
                        let shared = shared.clone();
                        let app = app.clone();
                        tokio::spawn(async move {
                            let mut p = shared.lock().await;
                            if let Some(s) = p.steps.iter_mut().find(|s| s.id == "iso") {
                                s.detail = format!("copying: {pct}% ({} of {} MB)", total >> 20, size >> 20);
                            }
                            if let Some(app) = app {
                                let _ = app.emit("install-progress", p.clone());
                            }
                        });
                    }
                })
                .await?;
            if !r.ok() {
                bail!("ISO copy failed: {}", r.stderr.trim());
            }
        }
        self.set("iso", StepState::Running, "verifying the copy").await;
        let got = c.run(&format!("sha256sum {} | cut -d' ' -f1", q(&remote))).await?.stdout.trim().to_string();
        if got != sha {
            c.run(&format!("rm -f {}", q(&remote))).await?;
            bail!("The ISO arrived damaged (hash mismatch). Press Resume to copy it again.");
        }
        self.set("iso", StepState::Done, format!("{name}, sha256 {}…", &sha[..12])).await;
        Ok(remote)
    }

    async fn step_guest(&self, c: &Conn, iso: &str) -> Result<()> {
        self.set("guest", StepState::Running, "").await;
        let done = c.sudo("test -f /var/lib/yama-install/guest.done && echo yes", self.pw()).await?;
        if done.stdout.trim() != "yes" {
            let log = "/srv/yama-data/guests/win10-01/build.log";
            let from = self.log_size(c, log).await;
            self.start_unit(c, "yama-guest", &format!("{REMOTE_DIR}/guest/build-guest.sh --iso {}", q(iso))).await?;
            self.follow("guest", "yama-guest", log, "/var/lib/yama-install/guest.done", from).await?;
        }
        self.set("guest", StepState::Done, "win10-01 registered with CAPE").await;
        Ok(())
    }

    async fn step_clone(&self, c: &Conn) -> Result<()> {
        if self.o.guests < 2 {
            self.set("clone", StepState::Skipped, "one guest chosen").await;
            return Ok(());
        }
        self.set("clone", StepState::Running, "").await;
        let done = c.sudo("test -f /var/lib/yama-install/guests/win10-02/done && echo yes", self.pw()).await?;
        if done.stdout.trim() != "yes" {
            let log = "/srv/yama-data/guests/win10-02/clone.log";
            let from = self.log_size(c, log).await;
            self.start_unit(c, "yama-clone", &format!("{REMOTE_DIR}/guest/clone-guest.sh --name win10-02 --ip 192.168.122.102")).await?;
            self.follow("clone", "yama-clone", log, "/var/lib/yama-install/guests/win10-02/done", from).await?;
        }
        self.set("clone", StepState::Done, "win10-02 registered with CAPE").await;
        Ok(())
    }

    async fn step_finish(&self, c: &Conn) -> Result<()> {
        self.set("finish", StepState::Running, "").await;
        let st = c.run_streaming("bash -s", Some(crate::status::SCRIPT.as_bytes()), |_, _| {}).await?;
        let status: serde_json::Value = serde_json::from_str(st.stdout.trim()).unwrap_or(json!({}));
        let pw = c.sudo("cat /root/cape-web-admin-password 2>/dev/null", self.pw()).await?.stdout.trim().to_string();
        let url = status.get("ui_url").and_then(|v| v.as_str()).map(|s| s.to_string());
        let mut srv = store::load().unwrap_or_default();
        srv.host_ready = true;
        srv.guests_ready = true;
        srv.ui_url = url.clone();
        store::save(&srv)?;
        self.shared.lock().await.result = Some(json!({ "ui_url": url, "admin_user": "admin", "admin_password": pw, "status": status }));
        self.set("finish", StepState::Done, "").await;
        Ok(())
    }

    async fn all(&self) -> Result<()> {
        if !self.skip("key") {
            self.step_connect().await?;
        }
        let mut c = self.key_conn().await?;
        if !self.skip("upload") {
            self.step_upload(&c).await?;
        }
        if !self.skip("host") {
            self.step_host(&c).await?;
            drop(c);
            c = self.reconnect().await?;
        }
        let iso = if self.skip("iso") {
            format!("/srv/yama-data/iso/{}", self.iso_name()?)
        } else {
            self.step_iso(&c).await?
        };
        if !self.skip("guest") {
            self.step_guest(&c, &iso).await?;
        }
        if !self.skip("clone") {
            self.step_clone(&c).await?;
        }
        self.step_finish(&c).await?;
        Ok(())
    }
}

#[cfg(test)]
pub(crate) async fn test_run(shared: Shared, o: Options) -> Result<()> {
    let run = Run { app: None, shared, o, from: 0 };
    run.step_connect().await?;
    let c = run.key_conn().await?;
    run.step_upload(&c).await?;
    run.step_host(&c).await
}

pub fn new_progress() -> Progress {
    Progress {
        steps: STEPS
            .iter()
            .map(|(id, title)| Step { id, title, state: StepState::Waiting, detail: String::new() })
            .collect(),
        ..Default::default()
    }
}

/// Start (or restart) the install. `from` names a step to begin at, e.g. the one that failed:
/// steps before it keep their state from the last run and are not run again.
pub async fn start(app: AppHandle, shared: Shared, o: Options, from: Option<String>) -> Result<()> {
    let from = match from.as_deref() {
        Some(id) => step_index(id).with_context(|| format!("unknown step {id}"))?,
        None => 0,
    };
    {
        let mut p = shared.lock().await;
        if p.running {
            bail!("an install is already running");
        }
        let old = std::mem::take(&mut p.steps);
        let log = std::mem::take(&mut p.log);
        *p = new_progress();
        p.log = log;
        for (i, s) in p.steps.iter_mut().enumerate() {
            if i < from {
                if let Some(o) = old.iter().find(|o| o.id == s.id) {
                    s.state = o.state.clone();
                    s.detail = o.detail.clone();
                }
            }
        }
        p.running = true;
    }
    store::save(&store::Server {
        host: o.host.clone(),
        port: o.port,
        user: o.user.clone(),
        host_key: o.host_key.clone(),
        ..store::load().unwrap_or_default()
    })?;
    tokio::spawn(async move {
        let run = Run { app: Some(app), shared: shared.clone(), o, from };
        let res = run.all().await;
        {
            let mut p = shared.lock().await;
            p.running = false;
            if let Err(e) = &res {
                p.error = Some(format!("{e:#}"));
                if let Some(s) = p.steps.iter_mut().find(|s| s.state == StepState::Running) {
                    s.state = StepState::Failed;
                }
            }
        }
        run.emit().await;
    });
    Ok(())
}
