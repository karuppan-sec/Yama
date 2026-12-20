#!/bin/bash
# Yama health as one JSON object (for the Windows app's tray and status page).
# Read-only. Runs as the Yama user; uses sudo -n only where it is passwordless, and skips the rest.
export LC_ALL=C
S() { sudo -n "$@" 2>/dev/null; }
read -r _ u1 n1 s1 i1 w1 x1 y1 z1 _ < /proc/stat; sleep 1; read -r _ u2 n2 s2 i2 w2 x2 y2 z2 _ < /proc/stat
busy=$(( (u2+n2+s2+x2+y2+z2) - (u1+n1+s1+x1+y1+z1) )); idle=$(( (i2+w2) - (i1+w1) ))
units="cape cape-web cape-processor cape-rooter yama-ctl yama-ui-api nginx guacd guac-web tor@default tailscaled libvirtd postgresql"
svc=$(for u in $units; do
  if [ "$(systemctl show -p LoadState --value "$u" 2>/dev/null)" = loaded ]; then st=$(systemctl is-active "$u" 2>/dev/null); else st=missing; fi
  printf '%s=%s\n' "$u" "$st"; done)
vms=$( (virsh -c qemu:///system list --all 2>/dev/null || S virsh -c qemu:///system list --all) | awk 'NR>2 && $2!="" {print $2"="$3}')
tasks=$(S -u postgres psql -d cape -Atc "select status, count(*) from tasks group by status; select 'today', count(*) from tasks where added_on > now() - interval '24 hours';" | tr '|' '=')
ts=$(tailscale status --json 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["Self"]["DNSName"].rstrip(".") if d.get("BackendState")=="Running" else "")' 2>/dev/null)
temp=$(cat /sys/class/thermal/thermal_zone*/temp 2>/dev/null | sort -n | tail -1)
CPU=$(( busy * 100 / (busy + idle + 1) )) SVC="$svc" VMS="$vms" TASKS="$tasks" TS="$ts" TEMP="$temp" python3 - <<'PY'
import json, os, shutil, socket, time
def kv(s):
    out = {}
    for line in (s or "").splitlines():
        if "=" in line:
            k, v = line.split("=", 1); out[k.strip()] = v.strip()
    return out
mem = {}
for line in open("/proc/meminfo"):
    k, v = line.split(":"); mem[k] = int(v.split()[0]) * 1024
def disk(p):
    try:
        u = shutil.disk_usage(p); return {"path": p, "total": u.total, "used": u.used, "free": u.free}
    except OSError:
        return None
up = float(open("/proc/uptime").read().split()[0])
ts = os.environ.get("TS") or None
t = os.environ.get("TEMP")
tasks = {k: int(v) for k, v in kv(os.environ.get("TASKS")).items() if v.isdigit()}
print(json.dumps({
    "hostname": socket.gethostname(),
    "time": int(time.time()),
    "uptime_s": int(up),
    "load": os.getloadavg(),
    "cpu_pct": int(os.environ.get("CPU", 0)),
    "cpus": os.cpu_count(),
    "mem": {"total": mem["MemTotal"], "available": mem["MemAvailable"]},
    "temp_c": round(int(t) / 1000) if t and t.isdigit() else None,
    "disks": [d for d in (disk("/"), disk("/srv/yama-data") if os.path.ismount("/srv/yama-data") else None) if d],
    "services": kv(os.environ.get("SVC")),
    "vms": kv(os.environ.get("VMS")),
    "tasks": tasks or None,
    "tailscale": ts,
    "ui_url": f"https://{ts}:8443/" if ts else ((open("/etc/yama/ui-url").read().strip() or None) if os.path.exists("/etc/yama/ui-url") else None),
    "admin_url": f"https://{ts}/" if ts else (((open("/etc/yama/ui-url").read().strip().replace(":8443/", ":8444/")) or None) if os.path.exists("/etc/yama/ui-url") else None),
    "installed": {"host": os.path.exists("/var/lib/yama-install/host-done"), "guest": os.path.exists("/var/lib/yama-install/guest.done")},
    "reboot_required": os.path.exists("/var/run/reboot-required"),
}))
PY
