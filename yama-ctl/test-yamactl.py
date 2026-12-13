# Test helper, run as cape inside CAPE's Django env:
#   cd /opt/CAPEv2/web && sudo -u cape /usr/local/bin/uv run --no-sync python manage.py shell -c "exec(open('/tmp/yamactl-test/test-yamactl.py').read())"
# Creates (or removes with YAMACTL_CLEAN=1) a throwaway non-staff user "yamactl-test" and prints
# session keys for it and for an existing user (YAMACTL_OWNER, default moh) into /tmp/yamactl-test/keys.env
# (mode 600). Keys are never printed.
import os
from django.contrib.auth import BACKEND_SESSION_KEY, HASH_SESSION_KEY, SESSION_KEY
from django.contrib.auth.models import User
from django.contrib.sessions.backends.db import SessionStore as DBStore
from importlib import import_module
from django.conf import settings
Store = import_module(settings.SESSION_ENGINE).SessionStore
if os.environ.get("YAMACTL_CLEAN"):
    User.objects.filter(username="yamactl-test").delete()
    print("removed yamactl-test")
else:
    t, _ = User.objects.get_or_create(username="yamactl-test", defaults={"is_staff": False})
    t.set_unusable_password(); t.save()
    out = []
    for name, u in (("TEST", t), ("OWNER", User.objects.get(username=os.environ.get("YAMACTL_OWNER", "moh")))):
        s = Store()
        s[SESSION_KEY] = str(u.pk)
        s[BACKEND_SESSION_KEY] = "django.contrib.auth.backends.ModelBackend"
        s[HASH_SESSION_KEY] = u.get_session_auth_hash()
        s.set_expiry(900)
        s.create()
        out.append(f"{name}_SID={s.session_key}")
    p = "/tmp/yamactl-test/keys.env"
    with open(os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        f.write("\n".join(out) + "\n")
    print("wrote", p)
