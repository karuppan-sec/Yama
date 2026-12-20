#!/bin/bash
# Yama: add another analysis guest as a thin (linked) clone of a finished one.
#
#   sudo ./guest/clone-guest.sh --name win10-02 --ip 192.168.122.102            # clone win10-01
#   sudo ./guest/clone-guest.sh --name win10-03 --ip 192.168.122.103 --from win10-01
#
# What it does (about 45 min, most of it the hardening step):
#   1. base   boot the source's clean snapshot, shut Windows down cleanly, and copy its disk once into a
#             read-only base image <source>-base.qcow2 (reused by later clones)
#   2. define a new VM whose disk is a thin overlay on that base, with its own MAC, serials and UUID
#   3. ident  boot it and give Windows its own IP, computer name and MachineGuid (through the CAPE agent)
#   4. snap   take the live snapshot "clean" with the agent running
#   5. register add it to CAPE's kvm.conf
#   6. harden run yama-harden-guest on it (own fake hardware, fresh snapshot)
# The CAPE scheduler is paused while the source is borrowed, then started again.
set -euo pipefail

HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"; ROOT="$(dirname "$HERE")"
CONF="$ROOT/config/yama.yml"; NAME=""; NEWIP=""; SRC=""
while [ $# -gt 0 ]; do
  case "$1" in
    --name) NAME="$2"; shift ;;
    --ip) NEWIP="$2"; shift ;;
    --from) SRC="$2"; shift ;;
    --config) CONF="$2"; shift ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac; shift
done
die() { log "ERROR: $*"; exit 1; }
log() { echo "[$(date '+%F %T')] $*"; }
[ "$(id -u)" -eq 0 ] || { echo "run with sudo" >&2; exit 1; }
[[ "$NAME" =~ ^[A-Za-z0-9_-]{1,40}$ ]] || { echo "give --name (letters, digits, - and _)" >&2; exit 2; }
[[ "$NEWIP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "give --ip" >&2; exit 2; }

eval "$(python3 "$HERE/lib/config.py" "$CONF")"
SRC=${SRC:-$G_NAME}
V="virsh -c qemu:///system"
CAPE=/opt/CAPEv2; K="$CAPE/conf/kvm.conf"
W="$G_DATA/guests/$NAME"; STATE=/var/lib/yama-install/guests/$NAME
mkdir -p "$W" "$STATE"; chmod 700 "$STATE"
exec > >(tee -a "$W/clone.log") 2>&1
[ -f "$STATE/done" ] && { log "$NAME is already built (remove $STATE/done to rebuild)"; exit 0; }

SRC_IP=$(crudini --get "$K" "$SRC" ip 2>/dev/null) || die "$SRC is not in CAPE's kvm.conf; build it first"
SRC_SNAP=$(crudini --get "$K" "$SRC" snapshot)
[ "$NEWIP" != "$SRC_IP" ] || die "the clone needs its own IP"
[[ "$NEWIP" == "$G_NET".* ]] || die "$NEWIP is not on the guest network $G_NET.0/24"
SRC_DISK=$($V domblklist "$SRC" --details | awk '$2=="disk"{print $4; exit}')
[ -f "$SRC_DISK" ] || die "can't find $SRC's disk"
BASE="$(dirname "$SRC_DISK")/$SRC-base.qcow2"
DISK="$(dirname "$SRC_DISK")/$NAME.qcow2"

agent() { curl -s -m 5 "http://$1:8000/" | grep -q version; }
wait_agent() {  # wait_agent IP MINUTES
  for _ in $(seq 1 $(( $2 * 6 ))); do agent "$1" && return 0; sleep 10; done; return 1
}
wait_off() {  # wait_off VM MINUTES
  for _ in $(seq 1 $(( $2 * 6 ))); do [ "$($V domstate "$1")" = "shut off" ] && return 0; sleep 10; done; return 1
}
run_ps() {  # run_ps IP SCRIPT: run PowerShell in the guest through the CAPE agent
  local enc; enc=$(printf '%s' "$2" | iconv -t UTF-16LE | base64 -w0)
  curl -s -m 120 -X POST --form-string "command=powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand $enc" "http://$1:8000/execute"
}

CAPE_WAS_ON=0
systemctl is-active --quiet cape && CAPE_WAS_ON=1
resume_cape() { [ "$CAPE_WAS_ON" = 1 ] && systemctl start cape || true; }
trap resume_cape EXIT

log "=== clone $SRC -> $NAME ($NEWIP) ==="
# --- 1. base -----------------------------------------------------------------------------------
if [ ! -f "$BASE" ]; then
  log "base: pausing the CAPE scheduler while $SRC is borrowed"
  systemctl stop cape
  for i in $(seq 1 60); do [ "$($V domstate "$SRC")" = "shut off" ] && break; sleep 10; done
  [ "$($V domstate "$SRC")" = "shut off" ] || die "$SRC is busy (still running after 10 min)"
  log "base: booting $SRC's snapshot $SRC_SNAP and shutting Windows down cleanly"
  $V snapshot-revert "$SRC" "$SRC_SNAP" --running >/dev/null
  wait_agent "$SRC_IP" 5 || die "$SRC's agent did not answer after the revert"
  curl -s -m 20 -X POST --form-string "command=shutdown /s /t 5 /f" "http://$SRC_IP:8000/execute" >/dev/null || true
  wait_off "$SRC" 10 || { log "base: Windows did not shut down; forcing it off"; $V destroy "$SRC" >/dev/null; }
  log "base: copying $SRC's disk into $BASE (a few minutes)"
  qemu-img convert -p -O qcow2 "$SRC_DISK" "$BASE.tmp" | tr '\r' '\n' | awk 'NR%20==0'
  mv "$BASE.tmp" "$BASE"
  chown libvirt-qemu:kvm "$BASE" 2>/dev/null || true
  chmod 0444 "$BASE"
  resume_cape
fi

# --- 2. define ---------------------------------------------------------------------------------
if ! $V dominfo "$NAME" >/dev/null 2>&1; then
  hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
  num() { head -c 4096 /dev/urandom | LC_ALL=C tr -dc 0-9 | cut -c1-"$1"; }   # no early-closed pipe: SIGPIPE kills it under systemd
  alnum() { head -c 4096 /dev/urandom | LC_ALL=C tr -dc A-Z0-9 | cut -c1-"$1"; }
  if [ ! -s "$STATE/identity" ]; then
    m=$(hex 3)
    cat > "$STATE/identity" <<ID
YAMA_MAC=00:1b:21:${m:0:2}:${m:2:2}:${m:4:2}
YAMA_COMPUTERNAME=DESKTOP-$(alnum 7)
YAMA_SYS_SERIAL=$(num 15)
YAMA_BOARD_SERIAL=$(num 15)
YAMA_DISK_SERIAL=WD-WCC$(alnum 8)
ID
  fi
  . "$STATE/identity"
  log "define: $NAME on a thin overlay of $(basename "$BASE"), MAC $YAMA_MAC"
  [ -f "$DISK" ] || qemu-img create -q -f qcow2 -F qcow2 -b "$BASE" "$DISK"
  chown libvirt-qemu:kvm "$DISK" 2>/dev/null || true
  $V dumpxml "$SRC" --inactive > "$W/source.xml"
  python3 - "$W/source.xml" "$W/$NAME.xml" "$NAME" "$DISK" "$YAMA_MAC" "$YAMA_SYS_SERIAL" "$YAMA_BOARD_SERIAL" "$YAMA_DISK_SERIAL" <<'PY'
import sys, uuid, xml.etree.ElementTree as ET
src, dst, name, disk, mac, sys_serial, board_serial, disk_serial = sys.argv[1:9]
QNS = "http://libvirt.org/schemas/domain/qemu/1.0"
ET.register_namespace("qemu", QNS)
t = ET.parse(src); d = t.getroot()
d.find("name").text = name
u = d.find("uuid")
if u is not None: d.remove(u)
for s in d.iter("entry"):
    if s.get("name") == "uuid": s.text = str(uuid.uuid4())
for parent, serial in (("system", sys_serial), ("baseBoard", board_serial)):
    for p in d.iter(parent):
        for e in p.findall("entry"):
            if e.get("name") == "serial": e.text = serial
for dev in d.find("devices").findall("disk"):
    if dev.get("device") == "disk":
        dev.find("source").set("file", disk)
        s = dev.find("serial")
        if s is not None: s.text = disk_serial
    elif dev.get("device") == "cdrom":
        s = dev.find("source")
        if s is not None: dev.remove(s)
for i in d.find("devices").findall("interface"):
    i.find("mac").set("address", mac)
    tgt = i.find("target")
    if tgt is not None: i.remove(tgt)
t.write(dst, encoding="unicode")
PY
  $V define "$W/$NAME.xml" >/dev/null
fi

# --- 3. identity -------------------------------------------------------------------------------
. "$STATE/identity"
if ! agent "$NEWIP"; then
  for i in $(seq 1 60); do [ "$($V domstate "$SRC")" = "shut off" ] && break; sleep 10; done
  [ "$($V domstate "$SRC")" = "shut off" ] || die "$SRC is running; the clone boots with its IP, so wait until it is off"
  log "ident: booting $NAME (it starts with $SRC's address $SRC_IP)"
  systemctl stop cape
  [ "$($V domstate "$NAME")" = running ] || $V start "$NAME" >/dev/null
  wait_agent "$SRC_IP" 10 || die "$NAME's agent did not come up"
  log "ident: new address $NEWIP, name $YAMA_COMPUTERNAME, new MachineGuid; rebooting"
  # Written to a file and started detached: the address change cuts the agent's connection.
  ps=$(cat <<'PS1'
$ErrorActionPreference = 'Stop'
Set-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Cryptography' MachineGuid ([guid]::NewGuid().ToString())
Rename-Computer -NewName '@@NAME@@' -Force
$nic = Get-NetAdapter | Where-Object Status -eq 'Up' | Select-Object -First 1
$job = @"
Start-Sleep 3
Get-NetIPAddress -InterfaceIndex $($nic.ifIndex) -AddressFamily IPv4 | Remove-NetIPAddress -Confirm:`$false
Remove-NetRoute -InterfaceIndex $($nic.ifIndex) -Confirm:`$false -ErrorAction SilentlyContinue
New-NetIPAddress -InterfaceIndex $($nic.ifIndex) -IPAddress @@IP@@ -PrefixLength 24 -DefaultGateway @@GW@@
Restart-Computer -Force
"@
Set-Content -Path C:\Windows\Temp\yama-clone.ps1 -Value $job
Start-Process powershell -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','C:\Windows\Temp\yama-clone.ps1'
PS1
)
  ps=${ps//@@NAME@@/$YAMA_COMPUTERNAME}; ps=${ps//@@IP@@/$NEWIP}; ps=${ps//@@GW@@/$G_NET.1}
  run_ps "$SRC_IP" "$ps" >/dev/null || true
  sleep 30
  wait_agent "$NEWIP" 10 || die "$NAME did not come back on $NEWIP"
  log "ident: $NAME answers on $NEWIP"
fi

# --- 4. snapshot -------------------------------------------------------------------------------
log "snap: letting $NAME settle for 90 s, then taking live snapshot 'clean'"
sleep 90
$V snapshot-delete "$NAME" clean >/dev/null 2>&1 || true
$V snapshot-create-as "$NAME" clean "clean idle state, agent running" --atomic >/dev/null
$V destroy "$NAME" >/dev/null

# --- 5. register -------------------------------------------------------------------------------
log "register: adding $NAME to CAPE (kvm.conf)"
cp -a "$K" "$K.bak-$(date +%Y%m%d-%H%M%S)"
machines=$(crudini --get "$K" kvm machines | tr ',' '\n' | sed 's/ //g' | grep -v '^$' || true)
crudini --set "$K" kvm machines "$(printf '%s\n%s\n' "$machines" "$NAME" | grep -v '^$' | sort -u | paste -sd, -)"
for kv in "label=$NAME" platform=windows "ip=$NEWIP" snapshot=clean interface=virbr0 arch=x64 "tags=$(crudini --get "$K" "$SRC" tags 2>/dev/null || echo win10)"; do
  crudini --set "$K" "$NAME" "${kv%%=*}" "${kv#*=}"
done
chown cape:cape "$K" 2>/dev/null || true
CAPE_WAS_ON=1; systemctl enable cape >/dev/null; systemctl restart cape
sleep 15
systemctl is-active --quiet cape || die "cape.service did not stay up: journalctl -u cape -n 50"

# --- 6. harden ---------------------------------------------------------------------------------
if [ -x /usr/local/sbin/yama-harden-guest ]; then
  log "harden: giving $NAME its own fake hardware (about 35 min)"
  /usr/local/sbin/yama-harden-guest "$NAME" || die "hardening failed: /var/lib/yama-harden/$NAME/last.log"
fi
date -Is > "$STATE/done"
log "=== $NAME ready and registered with CAPE ==="
