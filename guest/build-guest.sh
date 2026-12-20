#!/bin/bash
# Yama stage 2: build a hardened Windows analysis VM from YOUR Windows ISO and register it with CAPE.
#
#   sudo ./guest/build-guest.sh --iso /path/to/Win10_22H2_x64.iso        # everything (about 40 min)
#   sudo ./guest/build-guest.sh --iso ... --step define                  # one step: prep|iso|define|install|wait|finalize|snapshot|register|test|harden
#   sudo ./guest/build-guest.sh --iso ... --from install                 # resume from a step
#   sudo ./guest/build-guest.sh --iso ... --rebuild                      # wipe and rebuild a finished guest
#
# Settings: the guest: section of config/yama.yml (name, IP, size, user, locale; see yama.example.yml).
# Proven on: Windows 10 22H2 Pro x64 (English International), AMD host, 2026-12-10.
set -euo pipefail

HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"; ROOT="$(dirname "$HERE")"
CONF="$ROOT/config/yama.yml"; ISO=""; ONLY=""; FROM=""; REBUILD=0
while [ $# -gt 0 ]; do
  case "$1" in
    --iso) ISO="$2"; shift ;;
    --config) CONF="$2"; shift ;;
    --step) ONLY="$2"; shift ;;
    --from) FROM="$2"; shift ;;
    --rebuild) REBUILD=1 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac; shift
done
die() { echo "build-guest: $*" >&2; exit 1; }
log() { echo "[$(date '+%F %T')] $*"; }
[ "$(id -u)" -eq 0 ] || die "run with sudo"
[ -f "$CONF" ] || die "no $CONF (copy config/yama.example.yml)"
[ -f /var/lib/yama-install/host-done ] || die "run stage 1 first: sudo $ROOT/install.sh"

for t in xorriso wiminfo crudini pip3 curl; do
  command -v "$t" >/dev/null || { DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xorriso wimtools crudini python3-pip python3-pil python3-yaml curl >/dev/null; break; }
done
python3 -c 'import yaml, PIL' 2>/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3-yaml python3-pil >/dev/null
eval "$(python3 "$HERE/lib/config.py" "$CONF")"
V="virsh -c qemu:///system"
W="$G_DATA/guests/$G_NAME"; B="$W/build"; CACHE="$G_DATA/guests/cache"
DISK="$G_POOL_DIR/$G_NAME.qcow2"; PREP_ISO="$B/yamaprep.iso"
STATE=/var/lib/yama-install/guests/$G_NAME
CAPE=/opt/CAPEv2
mkdir -p "$W" "$B" "$CACHE" "$STATE" "$G_DATA/iso"; chmod 700 "$STATE"
exec > >(tee -a "$W/build.log") 2>&1

STEPS=(prep iso define install wait finalize snapshot register test harden)
run_step() {  # decide whether a step runs under --step / --from
  local s=$1
  [ -n "$ONLY" ] && { [ "$s" = "$ONLY" ]; return; }
  [ -z "$FROM" ] && return 0
  for x in "${STEPS[@]}"; do [ "$x" = "$FROM" ] && return 0; [ "$x" = "$s" ] && return 1; done
}

# ---------------------------------------------------------------------------------------------
# Facts about this guest that must stay the same across rebuilds (kept root-only in $STATE).
facts() {
  [ -s "$STATE/password" ] || (umask 077; head -c 18 /dev/urandom | base64 | tr -d '/+=' | head -c 16 > "$STATE/password")
  if [ ! -s "$STATE/identity" ]; then
    hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
    num() { head -c 4096 /dev/urandom | LC_ALL=C tr -dc 0-9 | cut -c1-"$1"; }   # no early-closed pipe: SIGPIPE kills it under systemd
    alnum() { head -c 4096 /dev/urandom | LC_ALL=C tr -dc A-Z0-9 | cut -c1-"$1"; }
    m=$(hex 3); cname="$G_COMPUTERNAME"; [ "$cname" = auto ] && cname="DESKTOP-$(alnum 7)"
    cat > "$STATE/identity" <<ID
YAMA_MAC=00:1b:21:${m:0:2}:${m:2:2}:${m:4:2}
YAMA_COMPUTERNAME=$cname
YAMA_SYS_SERIAL=$(num 15)
YAMA_BOARD_SERIAL=$(num 15)
YAMA_DISK_SERIAL=WD-WCC$(alnum 8)
ID
  fi
  set -a; . "$STATE/identity"; set +a
  export YAMA_PASSWORD; YAMA_PASSWORD=$(cat "$STATE/password")
  export YAMA_NAME="$G_NAME" YAMA_MEM_GIB="$G_MEM_GIB" YAMA_VCPUS="$G_VCPUS" YAMA_DISK="$DISK" YAMA_PREP_ISO="$PREP_ISO"
  export YAMA_USERNAME="$G_USERNAME" YAMA_FULLNAME="$G_FULLNAME" YAMA_TIMEZONE="$G_TIMEZONE"
  export YAMA_SYSTEM_LOCALE="$G_SYSTEM_LOCALE" YAMA_USER_LOCALE="$G_USER_LOCALE" YAMA_INPUT_LOCALE="$G_INPUT_LOCALE"
  export YAMA_GUEST_IP="$G_IP" YAMA_GATEWAY="$G_NET.1" YAMA_CLOCK_ADJUST=$(( G_UTC_OFFSET_MIN * 60 ))
  if grep -q GenuineIntel /proc/cpuinfo; then   # UNTESTED on Intel hosts
    export YAMA_CPU_ARG="Skylake-Client-IBRS,-hypervisor,kvm=off,model-id=Intel(R) Core(TM) i5-8400 CPU @ 2.80GHz"
  else
    export YAMA_CPU_ARG="EPYC-IBPB,-hypervisor,kvm=off,model-id=AMD Ryzen 5 3600 6-Core Processor"
  fi
}

# Read edition and language from the ISO. Sets YAMA_WIN_ISO, YAMA_UILANG, YAMA_IMAGE_NAME, YAMA_PRODUCT_KEY.
inspect_iso() {
  [ -n "$ISO" ] || ISO=$(cat "$STATE/iso" 2>/dev/null || true)
  [ -n "$ISO" ] && [ -f "$ISO" ] || die "give the Windows ISO with --iso"
  local dest; dest="$G_DATA/iso/$(basename "$ISO")"
  if [ "$(readlink -f "$ISO")" != "$(readlink -f "$dest")" ]; then log "copying ISO to $dest"; cp -n "$ISO" "$dest"; fi
  ISO="$dest"; echo "$ISO" > "$STATE/iso"
  export YAMA_WIN_ISO="$ISO"
  if [ ! -s "$STATE/iso.info" ] || [ "$ISO" -nt "$STATE/iso.info" ]; then
    log "inspecting $(basename "$ISO") (sha256 + editions)"
    local mnt; mnt=$(mktemp -d)
    mount -o loop,ro "$ISO" "$mnt"
    local wim; wim=$(ls "$mnt"/sources/install.wim "$mnt"/sources/install.esd 2>/dev/null | head -1) || true
    [ -n "$wim" ] || { umount "$mnt"; die "not a Windows install ISO (no sources/install.wim|esd)"; }
    { echo "SHA256=$(sha256sum "$ISO" | cut -d' ' -f1 | tr a-f A-F)"; wiminfo "$wim"; } > "$STATE/iso.info" || true
    umount "$mnt"; rmdir "$mnt"
  fi
  local sha; sha=$(sed -n 's/^SHA256=//p' "$STATE/iso.info")
  grep -qi "^$sha " "$HERE/known-isos.txt" && log "ISO hash is a known-good build" \
    || log "WARNING: ISO hash $sha is not in known-isos.txt (check it against Microsoft's published hash)"
  grep -q 'Windows 11' "$STATE/iso.info" && die "Windows 11 ISOs are not supported yet (needs TPM/Secure Boot handling); use Windows 10 22H2"
  YAMA_IMAGE_NAME=$(awk -F': *' -v e="$G_EDITION" '/^Name:/ && $2 ~ ("Windows 1[01] " e "$") {print $2; exit}' "$STATE/iso.info")
  [ -n "$YAMA_IMAGE_NAME" ] || die "edition '$G_EDITION' not in this ISO; it has: $(awk -F': *' '/^Name:/{printf "%s; ",$2}' "$STATE/iso.info")"
  YAMA_UILANG=$(awk -F': *' '/^Default Language:/{print $2; exit}' "$STATE/iso.info")
  [ -n "$YAMA_UILANG" ] || YAMA_UILANG=$(awk -F': *' '/^Languages:/{print $2; exit}' "$STATE/iso.info" | awk '{print $1}')
  [ -n "$YAMA_UILANG" ] || die "couldn't read the ISO's language"
  case "$G_EDITION" in   # Microsoft's generic setup keys: choose the edition, never activate
    Pro) YAMA_PRODUCT_KEY=VK7JG-NPHTM-C97JM-9MPGT-3V66T ;;
    Home) YAMA_PRODUCT_KEY=YTMG3-N6DKC-DKB77-7M9GH-8HVX7 ;;
    Education) YAMA_PRODUCT_KEY=YNMGQ-8RYV3-4PGQ3-C8XTP-7CFBY ;;
    Enterprise) YAMA_PRODUCT_KEY=NPPR9-FWDCX-D2C8J-H872K-2YT43 ;;
    *) die "unknown edition $G_EDITION (Pro, Home, Education, Enterprise)" ;;
  esac
  export YAMA_IMAGE_NAME YAMA_UILANG YAMA_PRODUCT_KEY
  log "ISO: $YAMA_IMAGE_NAME, language $YAMA_UILANG"
}

cape_stop() {  # CAPE powers off every machine in kvm.conf when it starts: keep it away from a guest being built
  systemctl stop cape.service 2>/dev/null || true
}

agent_up() { curl -s -m 5 "http://$G_IP:8000/" | grep -q version; }

# ---------------------------------------------------------------------------------------------
step_prep() {
  log "prep: downloading the guest's apps"
  while read -r f sum url; do
    case "$f" in ''|\#*) continue ;; esac
    [ "$G_ACROBAT" = 1 ] || case "$f" in AcroRdr*) continue ;; esac
    local out="$CACHE/$f"
    if [ ! -s "$out" ]; then
      log "downloading $f"
      if [[ "$url" == pip:* ]]; then
        local tmp; tmp=$(mktemp -d)
        pip3 download --quiet --no-deps --only-binary=:all: --platform win32 --python-version 3.12 -d "$tmp" "${url#pip:}"
        mv "$tmp"/*.whl "$out"; rm -rf "$tmp"
      else
        curl -fL --retry 3 -o "$out.part" "$url" && mv "$out.part" "$out"
      fi
    fi
    local got; got=$(sha256sum "$out" | cut -d' ' -f1)
    if [ "$sum" = - ]; then log "  $f sha256 $got (rolling link, not pinned)"
    elif [ "$got" != "$sum" ]; then rm -f "$out"; die "$f: sha256 $got does not match $sum (deleted; re-run to fetch again)"
    fi
  done < "$HERE/installers.txt"
}

step_iso() {
  log "iso: building the prep CD (answer file, scripts, installers, CAPE agent)"
  rm -f "$PREP_ISO"; rm -rf "$B/cd"; mkdir -p "$B/cd/installers"
  python3 "$HERE/lib/render.py" "$HERE/templates/autounattend.xml" "$B/cd/autounattend.xml"
  python3 "$HERE/lib/render.py" "$HERE/templates/prep.ps1" "$B/cd/prep.ps1"
  cp "$HERE/templates/firstlogon.cmd" "$HERE/templates/livedin.ps1" "$HERE/templates/finish.ps1" "$B/cd/"
  cp "$CAPE/agent/agent.py" "$B/cd/agent.py"
  for f in "$CACHE"/*; do
    case "$(basename "$f")" in AcroRdr*) [ "$G_ACROBAT" = 1 ] || continue ;; esac
    cp "$f" "$B/cd/installers/"
  done
  xorriso -as mkisofs -quiet -iso-level 3 -J -joliet-long -r -V YAMAPREP -o "$PREP_ISO" "$B/cd"
  rm -rf "$B/cd"; chmod 600 "$PREP_ISO"   # it holds the guest password
}

step_define() {
  [ ! -f "$STATE/done" ] || [ "$REBUILD" = 1 ] || die "$G_NAME is already built and tested; add --rebuild to wipe it and start over"
  log "define: $G_NAME (${G_MEM_GIB} GiB, $G_VCPUS vCPU, ${G_DISK_GB} GB SATA disk, e1000e $YAMA_MAC)"
  cape_stop
  if $V dominfo "$G_NAME" >/dev/null 2>&1; then
    [ "$($V domstate "$G_NAME")" = "shut off" ] || die "$G_NAME is running; stop it first (virsh destroy $G_NAME)"
    $V undefine "$G_NAME" --snapshots-metadata >/dev/null
  fi
  rm -f "$DISK"   # a rebuild starts from a blank disk
  qemu-img create -q -f qcow2 "$DISK" "${G_DISK_GB}G"
  chown libvirt-qemu:kvm "$DISK" "$PREP_ISO" 2>/dev/null || true
  $V pool-refresh "$(basename "$G_POOL_DIR")" >/dev/null 2>&1 || true
  python3 "$HERE/lib/render.py" "$HERE/templates/domain.xml" "$B/domain.xml"
  $V define "$B/domain.xml" >/dev/null
}

step_install() {
  log "install: booting; Windows installs and prepares itself unattended (about 25 min)"
  cape_stop
  [ "$($V domstate "$G_NAME")" = running ] || $V start "$G_NAME" >/dev/null
}

step_wait() {
  log "wait: polling the CAPE agent at $G_IP:8000 (up to 2.5 h); screenshots in $B/shots"
  mkdir -p "$B/shots"
  for i in $(seq 1 75); do
    $V screenshot "$G_NAME" "$B/shots/cur.ppm" >/dev/null 2>&1 \
      && python3 -c "from PIL import Image; Image.open('$B/shots/cur.ppm').save('$B/shots/shot-$(printf %03d "$i").png')" 2>/dev/null || true
    # finish.ps1 writes C:/ProgramData/YamaPrep/DONE as its last step
    if agent_up && [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' -X POST --form-string "filepath=C:/ProgramData/YamaPrep/DONE" "http://$G_IP:8000/retrieve")" = 200 ]; then
      log "agent up and prep finished after $((i*2)) min"; return 0
    fi
    [ "$($V domstate "$G_NAME")" = running ] || die "$G_NAME stopped during setup (see $B/shots)"
    sleep 120
  done
  die "timed out waiting for the guest (see $B/shots)"
}

step_finalize() {
  log "finalize: pulling guest logs, removing build files, ejecting both CDs"
  local A="http://$G_IP:8000"
  for f in stages.log prep.log; do curl -s -X POST --form-string "filepath=C:/ProgramData/YamaPrep/$f" "$A/retrieve" > "$B/guest-$f" || true; done
  curl -s -X POST --form-string "command=powershell -NoProfile -c Remove-Item -Recurse -Force C:/ProgramData/YamaPrep" "$A/execute" >/dev/null || true
  # quiet.ps1: OneDrive/Edge (Copilot)/Store updaters and servicing/maintenance off, no auto reboot on a bugcheck
  curl -s -X POST --form-string "filepath=C:/Windows/Temp/quiet.ps1" -F "file=@$HERE/templates/quiet.ps1" "$A/store" >/dev/null
  curl -s -m 180 -X POST --form-string "command=powershell -NoProfile -ExecutionPolicy Bypass -File C:/Windows/Temp/quiet.ps1" "$A/execute" >/dev/null || true
  curl -s -X POST --form-string "filepath=C:/Windows/Temp/quiet.log" "$A/retrieve" > "$B/guest-quiet.log" || true
  curl -s -X POST --form-string "command=powershell -NoProfile -c Remove-Item -Force C:/Windows/Temp/quiet.ps1,C:/Windows/Temp/quiet.log" "$A/execute" >/dev/null || true
  # Eject both CDs. --live and --config must be separate calls: combined, it failed silently on Yama and the
  # Windows ISO and the prep CD (which holds the guest password) stayed in the snapshot.
  for d in sdb sdc; do
    $V change-media "$G_NAME" "$d" --eject --live >/dev/null 2>&1 || true
    $V change-media "$G_NAME" "$d" --eject --config >/dev/null 2>&1 || true
  done
  if $V domblklist "$G_NAME" | grep -qE 'yamaprep|\.iso'; then die "CD media still attached; refusing to snapshot with the prep CD inside"; fi
  grep -h 'finish:' "$B/guest-stages.log" 2>/dev/null | tail -1 || true
}

step_snapshot() {
  log "snapshot: letting the guest settle for 90 s, then taking live snapshot 'clean'"
  agent_up || die "agent not answering; the snapshot must be taken with the agent running"
  sleep 90
  $V screenshot "$G_NAME" "$B/snapshot-desktop.ppm" >/dev/null 2>&1 || true
  $V snapshot-delete "$G_NAME" clean >/dev/null 2>&1 || true
  $V snapshot-create-as "$G_NAME" clean "clean idle state, agent running" --atomic >/dev/null
  $V destroy "$G_NAME" >/dev/null   # CAPE reverts to the snapshot for every analysis
}

step_register() {
  log "register: adding $G_NAME to CAPE (kvm.conf) and starting the scheduler"
  local k="$CAPE/conf/kvm.conf"
  cp -a "$k" "$k.bak-$(date +%Y%m%d-%H%M%S)"
  # Only Yama-built guests run: CAPE's sample entries (cuckoo1, cape1) made cape.service crash-loop.
  local machines; machines=$(crudini --get "$k" kvm machines 2>/dev/null | tr ',' '\n' | sed 's/ //g' | grep -vxE 'cuckoo1|cape1|' || true)
  machines=$(printf '%s\n%s\n' "$machines" "$G_NAME" | grep -v '^$' | sort -u | paste -sd, -)
  crudini --set "$k" kvm machines "$machines"
  crudini --set "$k" kvm interface virbr0
  for kv in "label=$G_NAME" platform=windows "ip=$G_IP" snapshot=clean interface=virbr0 arch=x64 "tags=$G_NAME"; do
    crudini --set "$k" "$G_NAME" "${kv%%=*}" "${kv#*=}"
  done
  chown cape:cape "$k" 2>/dev/null || true
  systemctl enable cape.service >/dev/null
  systemctl restart cape.service
  sleep 15
  systemctl is-active --quiet cape.service || die "cape.service did not stay up: journalctl -u cape -n 50"
}

step_test() {
  log "test: submitting a harmless file (7-Zip installer) and waiting for its report"
  local sample; sample=$(ls "$CACHE"/7z*-x64.exe | head -1)
  local out; out=$(sudo -u cape -H bash -c "cd $CAPE && /usr/local/bin/uv run --no-sync python utils/submit.py --machine $G_NAME --timeout 120 '$sample'" 2>&1 || true)
  echo "$out" | tail -2
  local id; id=$(echo "$out" | grep -oE 'task with ID #?[0-9]+' | grep -oE '[0-9]+$' | tail -1)
  [ -n "$id" ] || die "submission failed (see above)"
  for i in $(seq 1 40); do
    local r="$CAPE/storage/analyses/$id/reports/report.json"
    if [ -s "$r" ]; then
      local n; n=$(python3 -c "import json;d=json.load(open('$r'));print(len(d.get('behavior',{}).get('processes',[])))")
      [ "$n" -gt 0 ] || die "task $id reported, but with no behaviour: guest can't reach the result server? (check ufw)"
      log "task $id OK: $n processes monitored"
      return 0
    fi
    sleep 30
  done
  die "task $id: no report after 20 min"
}

step_harden() {  # disguise the hardware and rebuild the snapshot (ansible role guest_harden installs it)
  [ -x /usr/local/sbin/yama-harden-guest ] || { log "harden: skipped (yama-harden-guest not installed)"; return 0; }
  log "harden: making $G_NAME look like real hardware (about 35 min)"
  /usr/local/sbin/yama-harden-guest "$G_NAME" || die "hardening failed: /var/lib/yama-harden/$G_NAME/last.log"
}

# ---------------------------------------------------------------------------------------------
log "=== build-guest $G_NAME start ==="
facts
inspect_iso
for s in "${STEPS[@]}"; do run_step "$s" && "step_$s"; done
# Done only once every step through hardening has run (the Windows app waits for this file).
if [ -z "$ONLY" ]; then date -Is > "$STATE/done"; date -Is > /var/lib/yama-install/guest.done; fi
log "=== $G_NAME ready and registered with CAPE. Web UI: ssh -L 8000:127.0.0.1:8000 <host>, then http://localhost:8000 ==="
