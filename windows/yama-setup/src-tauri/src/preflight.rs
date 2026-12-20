//! First contact with a server: log in with the password, pin its host key, and check it can run Yama.

use anyhow::Result;
use serde::Serialize;
use serde_json::Value;

use crate::ssh::{Auth, Conn};

const PROBE: &str = r#"
. /etc/os-release
client=${SSH_CONNECTION%% *}
net=$(ip -o -4 route get "$client" 2>/dev/null | grep -o 'dev [^ ]*' | cut -d' ' -f2)
lan=$(ip -o -4 route show dev "$net" scope link 2>/dev/null | awk '{print $1}' | head -1)
python3 - "$ID" "$VERSION_ID" "$client" "$lan" <<'PY'
import json, os, subprocess, sys
def sh(c):
    try: return subprocess.run(c, shell=True, capture_output=True, text=True, timeout=20).stdout.strip()
    except Exception: return ""
mem = int(sh("awk '/MemTotal/ {print $2}' /proc/meminfo") or 0) * 1024
cpu = open("/proc/cpuinfo").read()
lsblk = json.loads(sh("lsblk -J -b -o NAME,PATH,SIZE,TYPE,FSTYPE,LABEL,MOUNTPOINT,MODEL,TRAN") or '{"blockdevices":[]}')
byid = {}
for n in (os.listdir("/dev/disk/by-id") if os.path.isdir("/dev/disk/by-id") else []):
    if n.startswith(("ata-", "nvme-", "usb-", "scsi-")) and "-part" not in n:
        byid.setdefault(os.path.realpath("/dev/disk/by-id/" + n), "/dev/disk/by-id/" + n)
for d in lsblk["blockdevices"]:
    d["by_id"] = byid.get(d.get("path"))
print(json.dumps({
    "os": sys.argv[1], "version": sys.argv[2],
    "pretty": sh(". /etc/os-release; echo $PRETTY_NAME"),
    "arch": os.uname().machine, "kernel": os.uname().release, "hostname": os.uname().nodename,
    "virt": ("svm" in cpu) or ("vmx" in cpu), "vendor": "AMD" if "AuthenticAMD" in cpu else ("Intel" if "GenuineIntel" in cpu else "?"),
    "cpu_model": next((l.split(":",1)[1].strip() for l in cpu.splitlines() if l.startswith("model name")), ""),
    "cpus": os.cpu_count(), "mem": mem,
    "disks": lsblk["blockdevices"],
    "yama_data": bool(sh("blkid -L yama-data 2>/dev/null")),
    "client_ip": sys.argv[3], "lan": sys.argv[4],
    "state": sorted(os.listdir("/var/lib/yama-install")) if os.access("/var/lib/yama-install", os.R_OK) else [],
    "timezone": sh("timedatectl show -p Timezone --value"),
    "pool_lv": os.path.exists("/dev/ubuntu-vg/yama-images"),
}))
PY
"#;

#[derive(Serialize)]
pub struct Report {
    pub host_key: String,
    pub facts: Value,
    pub sudo_ok: bool,
    pub problems: Vec<String>,
    pub warnings: Vec<String>,
}

pub async fn run(host: &str, port: u16, user: &str, password: &str, pinned: Option<String>) -> Result<Report> {
    // A server Yama already hardened refuses passwords; Yama's own key gets in instead.
    let c = match (&pinned, crate::store::key()) {
        (Some(_), Ok(k)) => match Conn::connect(host, port, user, Auth::Key(&k), pinned.clone()).await {
            Ok(c) => c,
            Err(_) => Conn::connect(host, port, user, Auth::Password(password), pinned).await?,
        },
        _ => Conn::connect(host, port, user, Auth::Password(password), pinned).await?,
    };
    let out = c.run_streaming("bash -s", Some(PROBE.as_bytes()), |_, _| {}).await?;
    let mut facts: Value = serde_json::from_str(out.stdout.trim())
        .map_err(|_| anyhow::anyhow!("The server answered, but the check failed: {}", out.stderr.trim()))?;
    let sudo_ok = c.sudo("true", Some(password)).await.map(|o| o.ok()).unwrap_or(false);
    // LVM needs root to read.
    let vgs = c.sudo("vgs --noheadings --units b -o vg_name,vg_free 2>/dev/null", Some(password)).await.map(|o| o.stdout).unwrap_or_default();
    facts["vg_free"] = Value::String(vgs);
    let host_key = c.host_key.clone();
    c.close().await;

    let mut problems = vec![];
    let mut warnings = vec![];
    if facts["os"] != "ubuntu" || facts["version"] != "24.04" {
        problems.push(format!("CAPEv2 needs Ubuntu Server 24.04; this is {}.", facts["pretty"].as_str().unwrap_or("?")));
    }
    if facts["arch"] != "x86_64" {
        problems.push("Only x86_64 (64-bit Intel/AMD) servers are supported.".into());
    }
    if facts["virt"] != true {
        problems.push("CPU virtualization (AMD-V / VT-x) is off. Turn it on in the BIOS.".into());
    }
    if !sudo_ok {
        problems.push(format!("{user} can't use sudo with that password."));
    }
    let gib = facts["mem"].as_u64().unwrap_or(0) as f64 / (1u64 << 30) as f64;
    if gib < 7.5 {
        problems.push(format!("{gib:.0} GB RAM is too little: each Windows guest needs 4 GB, plus the host."));
    } else if gib < 15.0 {
        warnings.push(format!("{gib:.0} GB RAM fits one Windows guest at a time."));
    }
    // VM disks live on an LV carved from Ubuntu's default volume group.
    let vgs = facts["vg_free"].as_str().unwrap_or("");
    match vgs.lines().map(|l| l.split_whitespace().collect::<Vec<_>>()).find(|v| v.first() == Some(&"ubuntu-vg")) {
        None => problems.push("Ubuntu was installed without LVM (volume group ubuntu-vg). Reinstall with the installer's default storage layout (\"Use an entire disk\" + \"Set up this disk as an LVM group\").".into()),
        Some(v) => {
            let free = v.get(1).and_then(|f| f.trim_end_matches('B').parse::<u64>().ok()).unwrap_or(0);
            if free < 100 * (1u64 << 30) && facts["pool_lv"] != true {
                problems.push(format!(
                    "ubuntu-vg has {:.0} GB free; Yama needs 100 GB there for the sandbox disks. Ubuntu's installer leaves it free by default unless the root volume was grown.",
                    free as f64 / (1u64 << 30) as f64
                ));
            }
        }
    }
    if facts["vendor"] == "Intel" {
        warnings.push("Intel hosts are untested so far (Yama was proven on AMD).".into());
    }
    Ok(Report { host_key, facts, sudo_ok, problems, warnings })
}
