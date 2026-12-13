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
STOP_WAIT = int(os.environ.get("YAMA_STOP_WAIT", "240"))  # s for CAPE to power the guest off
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
    log.info("task %s: %s", tid, kw.get("message") or kw.get("state"))


# --- the end-and-revert worker -------------------------------------------------------------------
def end_worker(tid, label, machine_name, snapshot):
    try:
        if label:
            deadline = time.time() + STOP_WAIT
            while time.time() < deadline and domstate(label) not in ("shut off", "unknown"):
                time.sleep(3)
            if domstate(label) not in ("shut off", "unknown"):
                t = task_row(tid)
                log.warning("task %s: guest %s still %s after %ss (task %s); forcing power off",
                            tid, label, domstate(label), STOP_WAIT, t and t["status"])
                virsh("destroy", label)
            set_job(tid, state="stopped", message="Run ended. Guest powered off.")
            revert(tid, label, machine_name, snapshot)
        else:
            set_job(tid, state="stopped", message="Run ended before a guest was started.")
    except Exception as e:  # keep the service alive whatever happens
        log.exception("task %s: end worker failed", tid)
        set_job(tid, state="error", message=f"Run stopped, but reverting the guest failed: {e}")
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
    with JOBS_LOCK:
        job = JOBS.get(tid)
        if job and job.get("state") == "stopping":
            return 202, dict(job, ok=True, task_id=tid)
    if t["status"] not in ACTIVE:
        return 409, {"error": True, "error_value": f"Run #{tid} is not running (status: {t['status']})."}

    g = guest_row(tid)
    label = g["label"] if g else None
    machine_name, snapshot = (g["name"] if g else None), None
    if machine_name:
        m = sql("SELECT snapshot FROM machines WHERE name = :n", n=machine_name)
        snapshot = (m[0]["snapshot"] if m else None) or None

    if stop_analysis_task:
        res = stop_analysis_task(tid, mode="stop")
        if res.get("error"):
            return 409, {"error": True, "error_value": res.get("error_value") or "CAPE refused to stop the run."}
    else:
        db.guest_set_status(tid, "stopping")
    db.session.remove()

    set_job(tid, state="stopping", by=username, machine=label,
            message="Stopping the run and powering the guest off.")
    threading.Thread(target=end_worker, args=(tid, label, machine_name, snapshot), daemon=True).start()
    with JOBS_LOCK:
        return 202, dict(JOBS[tid], ok=True, task_id=tid)


# --- HTTP ------------------------------------------------------------------------------------------
TASK_END = re.compile(r"^/yama-api/tasks/(\d{1,10})/end/?$")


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
            m = TASK_END.match(path)
            if not m:
                return self.err(404, "Unknown route.")
            tid = int(m.group(1))
            t = task_row(tid)
            if not t:
                return self.err(404, f"Run #{tid} does not exist.")
            if not admin and t["user_id"] != u.id:
                return self.err(403, f"Run #{tid} belongs to another user. Only its owner or an admin can end it.")
            if method == "GET":
                with JOBS_LOCK:
                    job = dict(JOBS.get(tid) or {})
                return self.send(200, dict(job, task_id=tid, task_status=t["status"]))
            if not self.csrf_ok():
                return self.err(403, "Missing or wrong CSRF token. Reload the page and try again.")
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
            self.rfile.read(n)
        self.handle_one("POST")


if __name__ == "__main__":
    srv = ThreadingHTTPServer(LISTEN, Handler)
    srv.daemon_threads = True
    log.info("listening on %s:%s", *LISTEN)
    srv.serve_forever()
