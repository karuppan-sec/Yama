"""Yama UI helper API. Loopback only (127.0.0.1:8010), reached through nginx at /yama-ui-api/.

It reads CAPE's own Django sessions and task database, so it needs no secrets of its own:
  GET /me     -> {"user": "analyst", "admin": true}            401 when not logged in
  GET /busy   -> {"machines": 1, "active": [run, ...]}     every user's queued/running runs (names only)
  GET /runs   -> {"admin": bool, "runs": [run, ...]}       admins: all runs; users: only their own
  GET /authz  -> 204 / 401 / 403                           nginx auth_request; checks X-Original-URI
  GET /users           -> {"users": [...]}                 admin only: accounts, roles, quotas
  POST /users          {"username","password","role","quota"}       admin only: add an account
  POST /users/<id>     {"role"?,"active"?,"quota"?,"password"?}     admin only: change one
Roles: "analyst" (own runs only) or "admin" (CAPE staff + superuser). A quota is the most runs an
analyst may submit in any 24 hours (null = no limit); admins are never limited.
A run is {"id", "status", "user", "target", "category", "interactive", "route", "machine",
          "added_on", "started_on", "completed_on"}.

Run with CAPE's own Python (same env as cape-web), e.g.
  cd /opt/CAPEv2/web && uv run --no-sync granian --interface wsgi --host 127.0.0.1 --port 8010 \
      --working-dir /usr/local/lib/yama-ui yama_ui_api:app
"""
import hmac
import json
import os
import re
import sys
import threading
from contextlib import nullcontext
from http.cookies import SimpleCookie
from datetime import datetime, timedelta, timezone
from importlib import import_module
from urllib.parse import urlsplit

CAPE_ROOT = os.environ.get("CAPE_ROOT", "/opt/CAPEv2")
for p in (CAPE_ROOT, os.path.join(CAPE_ROOT, "web")):
    if p not in sys.path:
        sys.path.insert(0, p)
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "web.settings")

import django  # noqa: E402

django.setup()

from django.conf import settings  # noqa: E402
from django.contrib.auth import HASH_SESSION_KEY, SESSION_KEY, get_user_model  # noqa: E402
from django.db import close_old_connections  # noqa: E402
from django.utils.crypto import constant_time_compare  # noqa: E402
from lib.cuckoo.core.database import Database  # noqa: E402

try:  # the web settings normally initialise CAPE's DB; make sure it is
    from lib.cuckoo.core.database import init_database

    init_database(exists_ok=True)
except Exception:
    pass

User = get_user_model()
SESSIONS = import_module(settings.SESSION_ENGINE)
db = Database()
BUSY = ("pending", "running", "distributed")
QUOTA_FILE = os.environ.get("YAMA_QUOTA_FILE", "/srv/yama-ui/data/quotas.json")
QUOTA_LOCK = threading.Lock()
MIN_PASSWORD = 12


# ---------------------------------------------------------------- who is asking
def current_user(environ):
    cookie = SimpleCookie()
    try:
        cookie.load(environ.get("HTTP_COOKIE", ""))
    except Exception:
        return None
    morsel = cookie.get(settings.SESSION_COOKIE_NAME)
    if not morsel or not morsel.value:
        return None
    session = SESSIONS.SessionStore(morsel.value)  # expired sessions load as empty
    uid = session.get(SESSION_KEY)
    if uid is None:
        return None
    user = User.objects.filter(pk=uid, is_active=True).first()
    if user is None:
        return None
    stored = session.get(HASH_SESSION_KEY)  # a password change logs every session out
    if not stored or not constant_time_compare(stored, user.get_session_auth_hash()):
        return None
    return user


def is_admin(user):
    return bool(user and (user.is_staff or user.is_superuser))


# ---------------------------------------------------------------- CAPE tasks
def _tx():
    tx = getattr(db, "transaction", None)
    return tx() if tx else nullcontext()


def _done():
    remove = getattr(getattr(db, "session", None), "remove", None)
    if remove:
        remove()


def _iso(dt):
    return dt.isoformat() + "Z" if dt else None


def _names():
    return {u.id: u.username for u in User.objects.all()}


def _run(t, names):
    options = str(t.options or "")
    return {
        "id": t.id,
        "status": t.status,
        "user": names.get(t.user_id) or (f"user {t.user_id}" if t.user_id else "unknown"),
        "target": os.path.basename(str(t.target or "")) or f"task {t.id}",
        "category": t.category,
        "interactive": "interactive=1" in options,
        "route": getattr(t, "route", None),
        "machine": t.machine or "",
        "added_on": _iso(t.added_on),
        "started_on": _iso(t.started_on),
        "completed_on": _iso(t.completed_on),
    }


def _machines():
    try:
        return len(db.list_machines() or []) or 1
    except Exception:
        return 1


def busy():
    names = _names()
    try:
        with _tx():
            rows = []
            for st in BUSY:
                rows += db.list_tasks(status=st, limit=500) or []
            active = sorted((_run(t, names) for t in rows), key=lambda r: r["id"])
            machines = _machines()
    finally:
        _done()
    return {"machines": machines, "active": active}


def runs(user, limit):
    names = _names()
    try:
        with _tx():
            kw = {"limit": limit}
            if not is_admin(user):
                kw["user_id"] = user.id
            rows = db.list_tasks(**kw) or []
            out = sorted((_run(t, names) for t in rows), key=lambda r: -r["id"])
    finally:
        _done()
    return {"admin": is_admin(user), "runs": out}


def owner_of(task_id):
    try:
        with _tx():
            t = db.view_task(task_id)
            return None if t is None else (t.user_id or 0)
    finally:
        _done()


# ---------------------------------------------------------------- quotas
def quotas():
    try:
        with open(QUOTA_FILE, encoding="utf-8") as f:
            return {int(k): int(v) for k, v in json.load(f).items()}
    except FileNotFoundError:
        return {}


def set_quota(uid, value):
    with QUOTA_LOCK:
        q = quotas()
        if value is None:
            q.pop(uid, None)
        else:
            q[uid] = value
        tmp = QUOTA_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(q, f)
        os.replace(tmp, QUOTA_FILE)


def used_today(uid):
    """Runs this user submitted in the last 24 hours (CAPE stores added_on as naive UTC)."""
    since = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(hours=24)
    try:
        with _tx():
            rows = db.list_tasks(user_id=uid, limit=1000) or []
            return sum(1 for t in rows if t.added_on and t.added_on >= since)
    finally:
        _done()


# ---------------------------------------------------------------- nginx auth_request
# Deny by default. nginx picks a location from the *decoded, normalised* path but hands us, and the
# backend, the raw one, so a raw path that could decode to something else ("%37" for "7", "..", "//")
# is refused outright.
PLAIN_PATH = re.compile(r"^/[A-Za-z0-9_\-./=|]*$")
TASK_URI = [
    re.compile(r"^/apiv2/tasks/(?:view|status)/([0-9]+)/"),
    re.compile(r"^/apiv2/tasks/get/[a-z]+/([0-9]+)/"),
    re.compile(r"^/submit/status/([0-9]+)/"),
    re.compile(r"^/guac/([0-9]+)/"),
]
ADMIN_URI = [re.compile(r"^/apiv2/tasks/delete/[0-9]+/$"), re.compile(r"^/guac/direct/"), re.compile(r"^/_cape_admin$")]
CREATE_URI = re.compile(r"^/apiv2/tasks/create/(?:file|url|dlnexec)/$")
LOGIN_ONLY_URI = [re.compile(r"^/guac/websocket-tunnel/[A-Za-z0-9_\-]+/?$")]  # the consumer checks ownership


def authz(user, uri):
    """204 allow, 401 not logged in, 403 not yours / not allowed."""
    if user is None:
        return 401
    path = uri.split("?", 1)[0]
    if not PLAIN_PATH.match(path) or "//" in path or any(part in (".", "..") for part in path.split("/")):
        return 403
    if any(r.match(path) for r in ADMIN_URI):
        return 204 if is_admin(user) else 403
    if CREATE_URI.match(path):
        if is_admin(user):
            return 204
        limit = quotas().get(user.id)
        return 204 if limit is None or used_today(user.id) < limit else 403
    for r in TASK_URI:
        m = r.match(path)
        if m:
            if is_admin(user):
                return 204
            owner = owner_of(int(m.group(1)))
            if owner is None:
                return 403  # unknown task: same answer as "not yours", no probing
            return 204 if owner == user.id else 403
    if any(r.match(path) for r in LOGIN_ONLY_URI):
        return 204
    return 403


# ---------------------------------------------------------------- user administration
class Refused(Exception):
    def __init__(self, message, code=400):
        super().__init__(message)
        self.code = code


def _user_row(u, q):
    return {
        "id": u.id,
        "username": u.username,
        "role": "admin" if is_admin(u) else "analyst",
        "active": u.is_active,
        "quota": q.get(u.id),
        "used": used_today(u.id),
        "last_login": u.last_login.isoformat() if u.last_login else None,
    }


def list_users():
    q = quotas()
    return {"users": [_user_row(u, q) for u in User.objects.order_by("username")]}


def _check_fields(data):
    if "role" in data and data["role"] not in ("analyst", "admin"):
        raise Refused("Role must be analyst or admin.")
    if "active" in data and not isinstance(data["active"], bool):
        raise Refused("Active must be true or false.")
    if "quota" in data and data["quota"] is not None:
        v = data["quota"]
        if type(v) is not int or not 0 <= v <= 1000:
            raise Refused("Quota must be a whole number from 0 to 1000, or empty for no limit.")


def _check_password(password, username):
    if not isinstance(password, str) or len(password) < MIN_PASSWORD:
        raise Refused(f"Password must be at least {MIN_PASSWORD} characters.")
    if len(password) > 200 or password.lower() == username.lower() or password.isdigit():
        raise Refused("Choose a password that is not the username and not only digits.")


def create_user(admin, data):
    _check_fields(data)
    name = data.get("username")
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_.\-]{2,30}", name):
        raise Refused("Username: 2 to 30 letters, digits, dot, dash or underscore.")
    if User.objects.filter(username__iexact=name).exists():
        raise Refused("That username is taken.", 409)
    _check_password(data.get("password"), name)
    boss = data.get("role") == "admin"
    u = User(username=name, is_staff=boss, is_superuser=boss)
    u.set_password(data["password"])
    u.save()
    set_quota(u.id, data.get("quota"))
    print(f"yama-ui-api: {admin.username} added user {name} ({'admin' if boss else 'analyst'})", file=sys.stderr, flush=True)
    return _user_row(u, quotas())


def update_user(admin, uid, data):
    _check_fields(data)
    u = User.objects.filter(pk=uid).first()
    if u is None:
        raise Refused("No such user.", 404)
    if u.id == admin.id and (data.get("role") == "analyst" or data.get("active") is False):
        raise Refused("You can't remove your own admin role or disable yourself.", 409)
    if "password" in data:
        if u.id == admin.id:
            raise Refused("Change your own password on CAPE's page.", 409)
        _check_password(data["password"], u.username)
        u.set_password(data["password"])  # also ends that user's sessions
    if "role" in data:
        u.is_staff = u.is_superuser = data["role"] == "admin"
    if "active" in data:
        u.is_active = data["active"]
    u.save()
    if "quota" in data:
        set_quota(u.id, data["quota"])
    changed = ", ".join(sorted(k for k in data if k in ("role", "active", "quota", "password")))
    print(f"yama-ui-api: {admin.username} changed {changed} for {u.username}", file=sys.stderr, flush=True)
    return _user_row(u, quotas())


def csrf_ok(environ):
    cookie = SimpleCookie()
    try:
        cookie.load(environ.get("HTTP_COOKIE", ""))
    except Exception:
        return False
    morsel = cookie.get(settings.CSRF_COOKIE_NAME)
    header = environ.get("HTTP_X_CSRFTOKEN", "")
    if not morsel or not morsel.value or not header or not hmac.compare_digest(morsel.value.encode(), header.encode()):
        return False
    origin = environ.get("HTTP_ORIGIN")
    if origin:
        host = environ.get("HTTP_X_FORWARDED_HOST") or environ.get("HTTP_HOST", "")
        if urlsplit(origin).netloc != host:
            return False
    return True


def handle_users(environ, user, path):
    """(status, body) for /users and /users/<id>."""
    if not user.is_superuser:
        return 403, {"error": True, "error_value": "Admins only."}
    method = environ.get("REQUEST_METHOD")
    if method == "GET" and path == "/users":
        return 200, list_users()
    if method != "POST":
        return 405, {"error": True, "error_value": "Method not allowed"}
    if not csrf_ok(environ):
        return 403, {"error": True, "error_value": "Request refused (CSRF). Reload the page and try again."}
    try:
        size = int(environ.get("CONTENT_LENGTH") or 0)
        if not 0 < size <= 4096:
            raise Refused("Bad request.")
        data = json.loads(environ["wsgi.input"].read(size))
        if not isinstance(data, dict):
            raise Refused("Bad request.")
        if path == "/users":
            return 200, create_user(user, data)
        return 200, update_user(user, int(path.rsplit("/", 1)[1]), data)
    except Refused as e:
        return e.code, {"error": True, "error_value": str(e)}
    except ValueError:
        return 400, {"error": True, "error_value": "Bad request."}


# ---------------------------------------------------------------- WSGI
STATUS = {200: "200 OK", 204: "204 No Content", 400: "400 Bad Request", 401: "401 Unauthorized",
          403: "403 Forbidden", 404: "404 Not Found", 405: "405 Method Not Allowed", 409: "409 Conflict", 500: "500 Internal Server Error"}


def _send(start, code, body=None):
    headers = [("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff")]
    if body is None:
        start(STATUS[code], headers + [("Content-Length", "0")])
        return [b""]
    data = json.dumps(body).encode()
    start(STATUS[code], headers + [("Content-Type", "application/json"), ("Content-Length", str(len(data)))])
    return [data]


def app(environ, start):
    close_old_connections()
    try:
        path = environ.get("PATH_INFO", "")
        is_users = path == "/users" or re.fullmatch(r"/users/[0-9]+", path)
        if environ.get("REQUEST_METHOD") != "GET" and not is_users:
            return _send(start, 405, {"error": True, "error_value": "GET only"})
        user = current_user(environ)
        if path == "/authz":
            return _send(start, authz(user, environ.get("HTTP_X_ORIGINAL_URI", "")))
        if user is None:
            return _send(start, 401, {"error": True, "error_value": "Not logged in"})
        if is_users:
            return _send(start, *handle_users(environ, user, path))
        if path == "/me":
            return _send(start, 200, {"user": user.username, "admin": is_admin(user)})
        if path == "/busy":
            return _send(start, 200, busy())
        if path == "/runs":
            qs = dict(p.split("=", 1) for p in environ.get("QUERY_STRING", "").split("&") if "=" in p)
            limit = max(1, min(200, int(qs.get("limit", "50")) if qs.get("limit", "50").isdigit() else 50))
            return _send(start, 200, runs(user, limit))
        return _send(start, 404, {"error": True, "error_value": "Not found"})
    except Exception as e:  # never leak a traceback to the browser
        print("yama-ui-api error:", repr(e), file=sys.stderr, flush=True)
        return _send(start, 500, {"error": True, "error_value": "Yama UI API error"})
    finally:
        close_old_connections()
