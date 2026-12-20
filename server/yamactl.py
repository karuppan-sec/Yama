#!/usr/bin/env python3
"""yama-ctl: Yama's small control service for "End and revert".

Listens on 127.0.0.1 only (default port 8091). nginx proxies /yama-api/ to it.

Routes
  GET  /yama-api/health              -> {"ok": true}
  GET  /yama-api/whoami              -> {"user", "id", "admin"}            (needs CAPE login)
  GET  /yama-api/tasks/<id>/end      -> state of the end request for <id>  (owner or admin)
  POST /yama-api/tasks/<id>/end      -> stop the run now, power the guest off, revert it to its clean
                                        snapshot and leave it off           (owner or admin, CSRF)

Auth is CAPE's own Django login: the "sessionid" cookie is looked up in CAPE's session store, so a run
can only be ended by the user who submitted it, or by a staff/superuser ("admin"). Writes also need
the X-CSRFToken header to equal the csrftoken cookie, and a same-site Origin when the browser sends one.

The stop itself is CAPE's own stop_analysis_task(mode="stop") (what CAPE's "Stop Dynamic Analysis"
button does, minus its missing ownership check). CAPE then destroys the VM and processes the report as
usual. yama-ctl waits for the guest to power off and, only while CAPE has the machine unlocked, takes
CAPE's machine lock itself, reverts the domain to its snapshot (paused), powers it off and unlocks it,
so the disk is back at "clean" straight away instead of at the next run.

Run inside CAPE's environment (see yama-ctl.service):
  cd /opt/CAPEv2/web && /usr/local/bin/uv run --no-sync python /usr/local/lib/yama-ctl/yamactl.py
"""

import hmac
import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

CAPE_ROOT = os.environ.get("CAPE_ROOT", "/opt/CAPEv2")
LISTEN = ("127.0.0.1", int(os.environ.get("YAMA_CTL_PORT", "8091")))
VIRSH = ["virsh", "-c", os.environ.get("YAMA_LIBVIRT_URI", "qemu:///system")]
FORCE_AFTER = int(os.environ.get("YAMA_FORCE_AFTER", "120"))  # s after End before forcing the guest off
GIVE_UP = int(os.environ.get("YAMA_GIVE_UP", "600"))  # s after End before reporting an error
LOCK_WAIT = int(os.environ.get("YAMA_LOCK_WAIT", "300"))  # s to wait for CAPE to unlock the machine

logging.basicConfig(level=logging.INFO, format="%(levelname)s yama-ctl: %(message)s", stream=sys.stdout)
log = logging.getLogger("yama-ctl")

# --- CAPE / Django environment -------------------------------------------------------------------
sys.path.insert(0, os.path.join(CAPE_ROOT, "web"))
sys.path.insert(0, CAPE_ROOT)
os.chdir(os.path.join(CAPE_ROOT, "web"))
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "web.settings")
import django  # noqa: E402

django.setup()

from importlib import import_module  # noqa: E402

from django.conf import settings  # noqa: E402
from django.contrib.auth import get_user  # noqa: E402
from django.db import close_old_connections  # noqa: E402
from django.http import HttpRequest  # noqa: E402
from sqlalchemy import text  # noqa: E402

from lib.cuckoo.core.database import Database  # noqa: E402

try:
    from lib.cuckoo.common.web_utils import stop_analysis_task
except ImportError:  # older CAPE: fall back to the guest status flag the analysis manager watches
    stop_analysis_task = None

db = Database()
SessionStore = import_module(settings.SESSION_ENGINE).SessionStore
SESSION_COOKIE = getattr(settings, "SESSION_COOKIE_NAME", "sessionid")
CSRF_COOKIE = getattr(settings, "CSRF_COOKIE_NAME", "csrftoken")
ACTIVE = ("pending", "running", "distributed")

# task id -> {"state", "message", "by", "at", "machine"}; one worker per task at a time
JOBS = {}
JOBS_LOCK = threading.Lock()


def sql(query, **params):
    with db.engine.connect() as c:
        return c.execute(text(query), params).mappings().all()


def task_row(tid):
    rows = sql("SELECT id, status, user_id FROM tasks WHERE id = :t", t=tid)
    return rows[0] if rows else None


def guest_row(tid):
    rows = sql("SELECT name, label, status FROM guests WHERE task_id = :t", t=tid)
    return rows[0] if rows else None


def virsh(*args, check=False):
    r = subprocess.run(VIRSH + list(args), capture_output=True, text=True, timeout=120)
    if check and r.returncode != 0:
        raise RuntimeError(f"virsh {' '.join(args)}: {r.stderr.strip() or r.stdout.strip()}")
    return r.stdout.strip()


def domstate(label):
    return virsh("domstate", label) or "unknown"


def set_job(tid, **kw):
    with JOBS_LOCK:
        JOBS.setdefault(tid, {}).update(kw, at=int(time.time()))
    if "message" in kw or "state" in kw:
        log.info("task %s: %s", tid, kw.get("message") or kw.get("state"))


# --- the end-and-revert worker -------------------------------------------------------------------
# CAPE overwrites the guest status while it boots the guest (init -> starting -> running), so a stop
# set before the analysis starts in the guest is lost. The worker keeps re-asserting "stopping" until
# CAPE has let go of the run, and only forces the guest off as a last resort.
OVERWRITTEN = ("init", "starting", "running")


def reassert_stop(tid):
    g = guest_row(tid)
    if g and g["status"] in OVERWRITTEN:
        db.guest_set_status(tid, "stopping")
        db.session.remove()
        return True
    return False


def end_worker(tid):
    started = time.time()
    forced = False
    label = machine_name = None
    try:
        while True:
            t = task_row(tid)
            g = guest_row(tid)
            if g:
                label, machine_name = g["label"], g["name"]
            off = (not label) or domstate(label) in ("shut off", "unknown")
            if t is None or (t["status"] not in ACTIVE and off):
                break
            if t["status"] == "pending" and stop_analysis_task:
                stop_analysis_task(tid, mode="stop")  # not started yet: CAPE just completes it
                db.session.remove()
            elif reassert_stop(tid):
                log.info("task %s: CAPE reset the guest to %s; re-sent stop", tid, g["status"])
            waited = time.time() - started
            if label and not off and not forced and waited > FORCE_AFTER:
                log.warning("task %s: guest %s still up %ss after End; forcing power off", tid, label, int(waited))
                virsh("destroy", label)
                forced = True
            if waited > GIVE_UP:
                raise RuntimeError(f"CAPE still holds run #{tid} after {GIVE_UP}s")
            time.sleep(2)
        if not label:
            set_job(tid, state="stopped", message="Run ended before a guest was started.")
            return
        set_job(tid, state="stopped", message="Run ended. Guest powered off. Reverting to clean...")
        snapshot = None
        m = sql("SELECT snapshot FROM machines WHERE name = :n", n=machine_name)
        if m:
            snapshot = m[0]["snapshot"] or None
        revert(tid, label, machine_name, snapshot)
    except Exception as e:  # keep the service alive whatever happens
        log.exception("task %s: end worker failed", tid)
        set_job(tid, state="error", message=f"Ending the run failed: {e}")
    finally:
        db.session.remove()


def revert(tid, label, machine_name, snapshot):
    """Revert the (powered-off) guest to its clean snapshot while holding CAPE's machine lock."""
    deadline = time.time() + LOCK_WAIT
    got = False
    while time.time() < deadline:
        with db.engine.begin() as c:
            got = c.execute(
                text("UPDATE machines SET locked = true, locked_changed_on = now() AT TIME ZONE 'UTC' "
                     "WHERE name = :n AND locked = false"), {"n": machine_name}).rowcount == 1
        if got:
            break
        time.sleep(3)  # CAPE still holds it (stopping/processing hand-off); wait for it to let go
    if not got:
        set_job(tid, state="stopped",
                message="Run ended and guest powered off. CAPE is still using the machine, so it will be "
                        "reverted to clean when the next run starts.")
        return
    try:
        if domstate(label) not in ("shut off", "unknown"):
            # someone else started it between our checks: leave it to CAPE
            set_job(tid, state="stopped", message="Run ended. The guest was already busy again; not reverted.")
            return
        snap = snapshot or virsh("snapshot-current", "--name", label)
        virsh("snapshot-revert", label, snap, "--paused", check=True)
        virsh("destroy", label)  # drop the paused RAM state; disk stays at the snapshot
        set_job(tid, state="reverted", message=f"Run ended. Guest reverted to '{snap}' and powered off.")
    finally:
        with db.engine.begin() as c:
            c.execute(text("UPDATE machines SET locked = false, locked_changed_on = now() AT TIME ZONE 'UTC' "
                           "WHERE name = :n"), {"n": machine_name})


def start_end(tid, username):
    t = task_row(tid)
    with JOBS_LOCK:  # claim the task first, so parallel clicks can't start two workers
        job = dict(JOBS.get(tid) or {})
        if job.get("state") not in ("stopping", "stopped", "reverted"):  # else: already ending/ended
            if t["status"] not in ACTIVE:
                return 409, {"error": True, "error_value": f"Run #{tid} is not running (status: {t['status']})."}
            JOBS[tid] = {"state": "stopping", "by": username, "machine": None, "at": int(time.time()),
                         "message": "Stopping the run and powering the guest off."}
    if job.get("state") in ("stopping", "stopped", "reverted"):
        if job["state"] == "stopping":
            reassert_stop(tid)  # a repeat click re-sends the stop
        return 202, dict(job, ok=True, task_id=tid)

    if stop_analysis_task:
        res = stop_analysis_task(tid, mode="stop")
        db.session.remove()
        if res.get("error"):
            with JOBS_LOCK:
                JOBS.pop(tid, None)
            return 409, {"error": True, "error_value": res.get("error_value") or "CAPE refused to stop the run."}
    else:
        db.guest_set_status(tid, "stopping")
        db.session.remove()

    g = guest_row(tid)
    set_job(tid, machine=g["label"] if g else None)
    log.info("task %s: stop sent by %s", tid, username)
    threading.Thread(target=end_worker, args=(tid,), daemon=True).start()
    with JOBS_LOCK:
        return 202, dict(JOBS[tid], ok=True, task_id=tid)


# --- report progress -------------------------------------------------------------------------------
# CAPE logs only a few INFO lines per task while building the report, all into one shared file. They
# are enough to show the stages: processing -> VirusTotal -> network (tshark) -> signatures -> done.
# The processor's parent and worker processes may log in different time zones (UTC vs local) until
# cape-processor is restarted, so each timestamp is read as local or UTC, whichever is nearer.
import calendar  # noqa: E402

PROCESS_LOG = os.environ.get("YAMA_PROCESS_LOG", os.path.join(CAPE_ROOT, "log", "process.log"))
LOG_TS = re.compile(r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}),\d+ ")
STEPS = [("processing", "Behaviour and files"), ("virustotal", "VirusTotal lookups"),
         ("network", "Network traffic"), ("signatures", "Signatures"), ("reporting", "Writing report")]


def _system_tz():
    # Django sets TZ=UTC inside this process, so time.localtime() can't see the host zone: read it directly.
    from zoneinfo import ZoneInfo
    try:
        return ZoneInfo(os.path.realpath("/etc/localtime").split("zoneinfo/", 1)[1])
    except Exception:
        return None


SYSTEM_TZ = _system_tz()


def log_time(line, ref):
    """Epoch seconds for a log line; read as host-local or UTC, whichever is nearer to ref (the run's end)."""
    m = LOG_TS.match(line)
    if not m:
        return None
    tm = time.strptime(m.group(1), "%Y-%m-%d %H:%M:%S")
    utc = int(calendar.timegm(tm))
    if SYSTEM_TZ is None:
        return utc
    import datetime as _dt
    local = int(_dt.datetime(*tm[:6], tzinfo=SYSTEM_TZ).timestamp())
    return local if abs(local - ref) <= abs(utc - ref) else utc


def task_log_lines(tid, limit=4 * 1024 * 1024):
    try:
        with open(PROCESS_LOG, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - limit))
            data = f.read().decode("utf-8", "replace")
    except OSError:
        return []
    tags = (f"[Task {tid}]", f"Task #{tid}\n", f"Task #{tid} ")
    return [ln for ln in data.splitlines() if any(t in ln + "\n" for t in tags)]


def progress(tid):
    t = task_row(tid)
    now = int(time.time())
    done = sql("SELECT completed_on FROM tasks WHERE id = :t", t=tid)
    if done and done[0]["completed_on"]:  # stored as naive UTC
        now = int(calendar.timegm(done[0]["completed_on"].timetuple()))
    marks = {}  # key -> [start, end]
    current = None
    for ln in task_log_lines(tid):
        ts = log_time(ln, now)
        if "Processing analysis data for Task" in ln:
            marks.setdefault("processing", [ts, None])
            current = "Reading the behaviour log and dropped files"
        elif "virustotal" in ln.lower() or "VT: " in ln:
            marks.setdefault("virustotal", [ts, None])[1] = ts
            current = "Looking up hashes and URLs on VirusTotal"
        elif "starting processing pcap" in ln:
            marks.setdefault("network", [ts, None])
            current = "Network: reading the packet capture"
        elif "finished processing pcap" in ln:
            marks.setdefault("network", [ts, None])[1] = ts
            marks.setdefault("signatures", [ts, None])
            current = "Checking signatures against the behaviour"
        elif "Reports generation completed" in ln:
            marks.setdefault("reporting", [ts, ts])[1] = ts
            current = "Report ready"
    status = t["status"]
    reported = status == "reported" or "reporting" in marks
    order = [k for k, _ in STEPS]
    started = [k for k in order if k in marks]
    last = started[-1] if started else None
    steps = []
    for i, (key, label) in enumerate(STEPS):
        st = {"key": key, "label": label, "state": "waiting"}
        if key in marks:
            st["started_at"] = marks[key][0]
        if reported or (last and order.index(last) > i):
            st["state"] = "done"
            nxt = next((marks[k][0] for k in order[i + 1:] if k in marks), None)
            end = (marks.get(key) or [None, None])[1] or nxt
            if end and key in marks:
                st["finished_at"] = end
        elif key == last and status == "completed":
            st["state"] = "active"
        steps.append(st)
    if status in ACTIVE:
        current = "The run is still going" if status != "pending" else "Waiting for a sandbox"
    elif status == "completed" and not started:
        current = "Waiting for the report builder"
    with JOBS_LOCK:
        job_state = (JOBS.get(tid) or {}).get("state")
    body = {"task_id": tid, "task_status": status, "job_state": job_state, "steps": steps}
    if current:
        body["current"] = current
    return body


# --- HTTP ------------------------------------------------------------------------------------------
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import yama_guests  # noqa: E402  sandbox settings (admins): /yama-api/guests

TASK_END = re.compile(r"^/yama-api/tasks/(\d{1,10})/(end|progress)/?$")


class Handler(BaseHTTPRequestHandler):
    server_version = "yama-ctl"
    sys_version = ""

    def log_message(self, fmt, *args):
        log.info("%s %s", self.headers.get("X-Real-IP", "-"), fmt % args)

    def send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def err(self, code, msg):
        self.send(code, {"error": True, "error_value": msg})

    def cookies(self):
        c = SimpleCookie()
        try:
            c.load(self.headers.get("Cookie", ""))
        except Exception:
            return {}
        return {k: v.value for k, v in c.items()}

    def user(self):
        key = self.cookies().get(SESSION_COOKIE)
        if not key:
            return None
        req = HttpRequest()
        req.session = SessionStore(key)
        u = get_user(req)  # checks the session hash and is_active
        return u if u.is_authenticated else None

    def csrf_ok(self):
        token = self.cookies().get(CSRF_COOKIE, "")
        header = self.headers.get("X-CSRFToken", "")
        if not token or not header or not hmac.compare_digest(token, header):
            return False
        origin = self.headers.get("Origin")
        if origin:
            host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or ""
            if urlsplit(origin).netloc != host:
                return False
        return True

    def handle_one(self, method):
        close_old_connections()
        try:
            path = urlsplit(self.path).path
            if path == "/yama-api/health":
                return self.send(200, {"ok": True})
            u = self.user()
            if not u:
                return self.err(401, "Not logged in. Log in to Yama and try again.")
            admin = bool(u.is_staff or u.is_superuser)
            if path in ("/yama-api/whoami", "/yama-api/whoami/") and method == "GET":
                return self.send(200, {"user": u.username, "id": u.id, "admin": admin})
            if path.startswith("/yama-api/guests") and yama_guests.handle(self, method, u, admin, db):
                return None
            m = TASK_END.match(path)
            if not m:
                return self.err(404, "Unknown route.")
            tid, what = int(m.group(1)), m.group(2)
            t = task_row(tid)
            if not t:
                return self.err(404, f"Run #{tid} does not exist.")
            if not admin and t["user_id"] != u.id:
                return self.err(403, f"Run #{tid} belongs to another user. Only its owner or an admin can end it.")
            if what == "progress":
                if method != "GET":
                    return self.err(405, "Use GET.")
                return self.send(200, progress(tid))
            if method == "GET":
                with JOBS_LOCK:
                    job = dict(JOBS.get(tid) or {})
                return self.send(200, dict(job, task_id=tid, task_status=t["status"]))
            if not self.csrf_ok():
                return self.err(403, "Request refused (CSRF token or origin mismatch). Reload the page and try again.")
            log.info("task %s: end requested by %s (admin=%s)", tid, u.username, admin)
            code, body = start_end(tid, u.username)
            return self.send(code, body)
        except Exception:
            log.exception("request failed")
            return self.err(500, "yama-ctl hit an internal error; see journalctl -u yama-ctl.")
        finally:
            db.session.remove()
            close_old_connections()

    def do_GET(self):
        self.handle_one("GET")

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 4096:
            return self.err(413, "Body too large.")
        if n:
            self.body = self.rfile.read(n)
        self.handle_one("POST")


if __name__ == "__main__":
    srv = ThreadingHTTPServer(LISTEN, Handler)
    srv.daemon_threads = True
    log.info("listening on %s:%s", *LISTEN)
    srv.serve_forever()
