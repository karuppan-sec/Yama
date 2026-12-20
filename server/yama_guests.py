"""Sandbox settings for yama-ctl: list CAPE guests and start "harden and rebuild snapshot" (admins only).

  GET  /yama-api/guests                     -> {"guests": [{name, label, ip, snapshot, locked, busy, job}]}
  GET  /yama-api/guests/<name>/log          -> {"lines": [...]}  last 80 lines of the latest job
  POST /yama-api/guests/<name>/harden       body {"confirm": "<name>"}  -> 202 job started
  POST /yama-api/guests/<name>/rollback     body {"confirm": "<name>"}  -> 202 job started

The job itself runs as root in systemd (yama-harden@<name>.service / yama-harden-rollback@<name>.service).
yama-ctl runs as user cape and may start only those two units, and only for a machine CAPE knows
(polkit rule /etc/polkit-1/rules.d/50-yama-harden.rules). Progress is read from
/var/lib/yama-harden/<name>/status.json, which the job writes.
"""
import json
import os
import re
import subprocess

from sqlalchemy import text

GUESTS = re.compile(r"^/yama-api/guests(?:/([A-Za-z0-9_-]{1,40})/(log|harden|rollback))?/?$")
STATE = "/var/lib/yama-harden"


def _machines(db):
    with db.engine.connect() as c:
        rows = c.execute(text("SELECT name, label, ip, snapshot, locked FROM machines ORDER BY name")).mappings().all()
        busy = {r["name"]: r["n"] for r in c.execute(text(
            "SELECT g.name, count(*) AS n FROM tasks t JOIN guests g ON g.task_id = t.id "
            "WHERE t.status = 'running' GROUP BY g.name")).mappings().all()}
    return [dict(r, busy=bool(busy.get(r["name"]))) for r in rows]


def _job(name):
    try:
        with open(os.path.join(STATE, name, "status.json")) as f:
            job = json.load(f)
    except (OSError, ValueError):
        return None
    if job.get("state") == "running":  # the unit may have died without updating the file
        active = subprocess.run(["systemctl", "is-active", f"yama-harden@{name}.service",
                                 f"yama-harden-rollback@{name}.service"], capture_output=True, text=True).stdout
        if "active" not in active.split() and "activating" not in active.split():
            job.update(state="error", message=job.get("message", "") + " (the job stopped unexpectedly; see the log)")
    return job


def handle(h, method, user, admin, db):
    """Returns True when the request was a /yama-api/guests request (answered here)."""
    m = GUESTS.match(h.path.split("?", 1)[0])
    if not m:
        return False
    if not admin:
        h.err(403, "Only admins can change sandbox settings.")
        return True
    name, what = m.group(1), m.group(2)
    machines = {r["name"]: r for r in _machines(db)}
    if not name:
        if method != "GET":
            h.err(405, "Use GET.")
            return True
        h.send(200, {"guests": [dict(r, job=_job(n)) for n, r in machines.items()]})
        return True
    if name not in machines:
        h.err(404, f"CAPE has no guest called {name}.")
        return True
    if what == "log":
        try:
            with open(os.path.join(STATE, name, "last.log")) as f:
                lines = f.read().splitlines()[-80:]
        except OSError:
            lines = []
        h.send(200, {"lines": lines})
        return True
    if method != "POST":
        h.err(405, "Use POST.")
        return True
    if not h.csrf_ok():
        h.err(403, "Request refused (CSRF token or origin mismatch). Reload the page and try again.")
        return True
    try:
        body = json.loads(getattr(h, "body", b"") or b"{}")
    except ValueError:
        body = {}
    if body.get("confirm") != name:
        h.err(400, f"Type the guest's name ({name}) to confirm.")
        return True
    job = _job(name)
    if job and job.get("state") == "running":
        h.err(409, f"{name} is already being rebuilt.")
        return True
    unit = f"yama-harden@{name}.service" if what == "harden" else f"yama-harden-rollback@{name}.service"
    r = subprocess.run(["systemctl", "start", "--no-block", unit], capture_output=True, text=True, timeout=30)
    if r.returncode != 0:
        h.err(500, f"Could not start the job: {(r.stderr or r.stdout).strip()[:300]}")
        return True
    h.log_message("guest %s: %s started by %s", name, what, user.username)
    h.send(202, {"ok": True, "guest": name, "job": what})
    return True
