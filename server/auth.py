#!/usr/bin/env python3
"""
Flosh Chess – Zugangsschutz mit Keys (1 Gerät pro Key) und Admin-Panel.

Läuft hinter Caddy (forward_auth). Nur Python-Standardbibliothek.

  python3 auth.py serve                         Dienst starten (Konfiguration über Umgebungsvariablen)
  python3 auth.py hash-password                 Admin-Passwort-Hash erzeugen (für FC_ADMIN_HASH)
  python3 auth.py create-key [--days N] [--note TEXT] [--count N]
  python3 auth.py list-keys
  python3 auth.py reset-device KEY-ID
  python3 auth.py revoke KEY-ID

Umgebungsvariablen:
  FC_SECRET          64 Hex-Zeichen, geheimer Schlüssel für Hashes (Pflicht)
  FC_ADMIN_HASH      Ergebnis von "hash-password" (Pflicht für /admin)
  FC_DB              Pfad zur SQLite-Datei      (Standard: ./auth.db)
  FC_HOST / FC_PORT  Adresse des Dienstes       (Standard: 127.0.0.1:8790)
  FC_COOKIE_SECURE   1 = Cookies nur über HTTPS (Standard: 1; lokal zum Testen 0)
  FC_SESSION_DAYS    Gültigkeit einer Anmeldung (Standard: 30)
"""
import getpass
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import sys
import threading
import time
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

HERE = Path(__file__).resolve().parent
DB_PATH = os.environ.get("FC_DB", str(HERE / "auth.db"))
SECRET = bytes.fromhex(os.environ.get("FC_SECRET", "")) if os.environ.get("FC_SECRET") else b""
ADMIN_HASH = os.environ.get("FC_ADMIN_HASH", "")
HOST = os.environ.get("FC_HOST", "127.0.0.1")
PORT = int(os.environ.get("FC_PORT", "8790"))
COOKIE_SECURE = os.environ.get("FC_COOKIE_SECURE", "1") == "1"
SESSION_DAYS = int(os.environ.get("FC_SESSION_DAYS", "30"))

DAY = 86400
ADMIN_SESSION_SECONDS = 12 * 3600
DEVICE_COOKIE_SECONDS = 400 * DAY
KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"   # ohne 0/O/1/I

# ── Datenbank ────────────────────────────────────────────────────────────────
SCHEMA = """
CREATE TABLE IF NOT EXISTS keys (
  id INTEGER PRIMARY KEY,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL,
  expires INTEGER,                 -- NULL = unbegrenzt
  revoked INTEGER NOT NULL DEFAULT 0,
  device_hash TEXT,                -- gebundenes Gerät (NULL = noch frei)
  device_bound INTEGER,
  last_seen INTEGER,
  last_ip TEXT,
  last_country TEXT,
  logins INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  key_id INTEGER NOT NULL REFERENCES keys(id) ON DELETE CASCADE,
  device_hash TEXT NOT NULL,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  key_id INTEGER,
  event TEXT NOT NULL,
  ip TEXT,
  country TEXT,
  ua TEXT
);
CREATE INDEX IF NOT EXISTS log_ts ON log(ts);
"""

_local = threading.local()


def db():
    con = getattr(_local, "con", None)
    if con is None:
        con = sqlite3.connect(DB_PATH, timeout=10, isolation_level=None)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("PRAGMA foreign_keys=ON")
        _local.con = con
    return con


def init_db():
    db().executescript(SCHEMA)


def now():
    return int(time.time())


def h(value: str) -> str:
    """HMAC eines Keys/Tokens – in der Datenbank steht nie der Klartext."""
    return hmac.new(SECRET, value.encode(), hashlib.sha256).hexdigest()


def log_event(event, key_id=None, ip=None, country=None, ua=None):
    db().execute("INSERT INTO log(ts,key_id,event,ip,country,ua) VALUES(?,?,?,?,?,?)",
                 (now(), key_id, event, ip, country, (ua or "")[:200]))
    # Log klein halten: älter als 90 Tage weg
    if secrets.randbelow(200) == 0:
        db().execute("DELETE FROM log WHERE ts < ?", (now() - 90 * DAY,))


# ── Keys ─────────────────────────────────────────────────────────────────────
def normalize_key(k: str) -> str:
    return "".join(ch for ch in k.upper() if ch.isalnum())


def new_key() -> str:
    body = "".join(secrets.choice(KEY_ALPHABET) for _ in range(16))
    return "FLOSH-" + "-".join(body[i:i + 4] for i in range(0, 16, 4))


def create_keys(count=1, days=None, note=""):
    out = []
    for _ in range(max(1, min(int(count), 500))):
        k = new_key()
        expires = now() + int(days) * DAY if days else None
        db().execute("INSERT INTO keys(prefix,key_hash,note,created,expires) VALUES(?,?,?,?,?)",
                     (k[:10], h(normalize_key(k)), note[:200], now(), expires))
        out.append(k)
    return out


def key_status(row):
    if row["revoked"]:
        return "gesperrt"
    if row["expires"] and row["expires"] < now():
        return "abgelaufen"
    return "aktiv"


def key_dict(row):
    return {
        "id": row["id"], "prefix": row["prefix"], "note": row["note"], "created": row["created"],
        "expires": row["expires"], "status": key_status(row), "device": bool(row["device_hash"]),
        "device_bound": row["device_bound"], "last_seen": row["last_seen"], "last_ip": row["last_ip"],
        "last_country": row["last_country"], "logins": row["logins"],
    }


# ── Passwort (scrypt) ────────────────────────────────────────────────────────
def hash_password(pw: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(pw.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${dk.hex()}"


def check_password(pw: str, stored: str) -> bool:
    try:
        algo, salt, dk = stored.split("$")
        if algo != "scrypt":
            return False
        test = hashlib.scrypt(pw.encode(), salt=bytes.fromhex(salt), n=2 ** 14, r=8, p=1, dklen=32)
        return hmac.compare_digest(test.hex(), dk)
    except Exception:
        return False


# ── Bremse gegen Durchprobieren ──────────────────────────────────────────────
_fails = {}
_fails_lock = threading.Lock()


def too_many(bucket, ip, limit, window=900):
    with _fails_lock:
        lst = [t for t in _fails.get((bucket, ip), []) if t > time.time() - window]
        _fails[(bucket, ip)] = lst
        return len(lst) >= limit


def note_fail(bucket, ip):
    with _fails_lock:
        _fails.setdefault((bucket, ip), []).append(time.time())


# ── HTTP ─────────────────────────────────────────────────────────────────────
LOGIN_HTML = (HERE / "pages" / "login.html").read_text(encoding="utf-8") if (HERE / "pages" / "login.html").exists() else ""
ADMIN_HTML = (HERE / "pages" / "admin.html").read_text(encoding="utf-8") if (HERE / "pages" / "admin.html").exists() else ""
PAGE_CSP = ("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
            "script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")


class Handler(BaseHTTPRequestHandler):
    server_version = "flosh-auth"
    sys_version = ""

    # Kein Konsolen-Spam pro Anfrage
    def log_message(self, *a):
        pass

    # ── Hilfen ──
    @property
    def ip(self):
        return self.headers.get("X-Real-IP") or self.client_address[0]

    @property
    def country(self):
        return self.headers.get("X-Country") or ""

    @property
    def ua(self):
        return self.headers.get("User-Agent", "")

    def cookies(self):
        c = SimpleCookie()
        try:
            c.load(self.headers.get("Cookie", ""))
        except Exception:
            pass
        return {k: v.value for k, v in c.items()}

    def cookie_header(self, name, value, max_age, same_site="Lax"):
        parts = [f"{name}={value}", "Path=/", "HttpOnly", f"SameSite={same_site}", f"Max-Age={max_age}"]
        if COOKIE_SECURE:
            parts.append("Secure")
        return "; ".join(parts)

    def send(self, code, body=b"", ctype="text/plain; charset=utf-8", headers=()):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, code, obj, headers=()):
        self.send(code, json.dumps(obj), "application/json; charset=utf-8", headers)

    def page(self, html):
        self.send(200, html, "text/html; charset=utf-8", [("Content-Security-Policy", PAGE_CSP)])

    def body_json(self):
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if n > 16384:
                return None
            return json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return None

    def same_origin_post(self):
        """Schutz gegen fremde Seiten: JSON + eigener Header (kann eine fremde Seite nicht ohne CORS senden)."""
        return (self.headers.get("X-FC") == "1"
                and self.headers.get("Content-Type", "").startswith("application/json"))

    # ── Sitzungen ──
    def user_session(self):
        tok = self.cookies().get("fc_s")
        if not tok:
            return None
        row = db().execute(
            """SELECT s.*, k.revoked, k.expires AS kexp, k.device_hash AS kdev, k.last_ip, k.last_seen
               FROM sessions s JOIN keys k ON k.id = s.key_id WHERE s.token_hash = ?""", (h(tok),)).fetchone()
        if not row or row["expires"] < now() or row["revoked"] or (row["kexp"] and row["kexp"] < now()):
            return None
        if row["kdev"] != row["device_hash"]:          # Gerät wurde zurückgesetzt/gewechselt
            return None
        return row

    def admin_ok(self):
        tok = self.cookies().get("fc_a")
        if not tok:
            return False
        row = db().execute("SELECT expires FROM admin_sessions WHERE token_hash = ?", (h(tok),)).fetchone()
        return bool(row and row["expires"] > now())

    # ── GET ──
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/auth/check":
            return self.check()
        if path == "/login":
            return self.page(LOGIN_HTML)
        if path == "/logout":
            tok = self.cookies().get("fc_s")
            if tok:
                db().execute("DELETE FROM sessions WHERE token_hash = ?", (h(tok),))
            return self.send(302, "", headers=[("Location", "/login"), ("Set-Cookie", self.cookie_header("fc_s", "", 0))])
        if path in ("/admin", "/admin/"):
            return self.page(ADMIN_HTML)
        if path == "/admin/api/keys":
            if not self.admin_ok():
                return self.json(401, {"error": "login"})
            rows = db().execute("SELECT * FROM keys ORDER BY id DESC").fetchall()
            return self.json(200, {"keys": [key_dict(r) for r in rows], "now": now()})
        if path == "/admin/api/log":
            if not self.admin_ok():
                return self.json(401, {"error": "login"})
            q = parse_qs(urlparse(self.path).query)
            key_id = q.get("key", [None])[0]
            sql = "SELECT l.*, k.prefix FROM log l LEFT JOIN keys k ON k.id = l.key_id"
            args = []
            if key_id:
                sql += " WHERE l.key_id = ?"
                args.append(int(key_id))
            rows = db().execute(sql + " ORDER BY l.id DESC LIMIT 300", args).fetchall()
            return self.json(200, {"log": [dict(r) for r in rows]})
        if path == "/admin/api/me":
            return self.json(200, {"admin": self.admin_ok(), "configured": bool(ADMIN_HASH)})
        return self.send(404, "Nicht gefunden")

    def check(self):
        """Von Caddy für jede Anfrage an die Seite aufgerufen."""
        s = self.user_session()
        if s:
            t = now()
            ip_changed = s["last_ip"] and s["last_ip"] != self.ip
            if ip_changed:
                log_event("ip_change", s["key_id"], self.ip, self.country, self.ua)
            if ip_changed or not s["last_seen"] or t - s["last_seen"] > 300:
                db().execute("UPDATE keys SET last_seen=?, last_ip=?, last_country=? WHERE id=?",
                             (t, self.ip, self.country, s["key_id"]))
            return self.send(200, "ok")
        uri = self.headers.get("X-Forwarded-Uri", "/")
        if self.headers.get("X-Forwarded-Method", "GET") == "GET" and "text/html" in self.headers.get("Accept", ""):
            nxt = quote(uri if uri.startswith("/") and not uri.startswith("//") else "/")
            return self.send(302, "", headers=[("Location", f"/login?next={nxt}")])
        return self.send(401, "Anmeldung nötig")

    # ── POST ──
    def do_POST(self):
        path = urlparse(self.path).path
        if not self.same_origin_post():
            return self.json(403, {"error": "Ungültige Anfrage"})
        data = self.body_json()
        if data is None:
            return self.json(400, {"error": "Ungültige Daten"})
        if path == "/auth/login":
            return self.login(data)
        if path == "/admin/login":
            return self.admin_login(data)
        if path == "/admin/logout":
            tok = self.cookies().get("fc_a")
            if tok:
                db().execute("DELETE FROM admin_sessions WHERE token_hash = ?", (h(tok),))
            return self.json(200, {"ok": True}, [("Set-Cookie", self.cookie_header("fc_a", "", 0, "Strict"))])
        if path.startswith("/admin/api/"):
            if not self.admin_ok():
                return self.json(401, {"error": "login"})
            return self.admin_action(path[len("/admin/api/"):], data)
        return self.json(404, {"error": "Nicht gefunden"})

    def login(self, data):
        if too_many("login", self.ip, 8):
            return self.json(429, {"error": "Zu viele Versuche. Bitte 15 Minuten warten."})
        key = normalize_key(str(data.get("key", "")))
        row = db().execute("SELECT * FROM keys WHERE key_hash = ?", (h(key),)).fetchone() if key else None
        if not row:
            note_fail("login", self.ip)
            log_event("login_bad", None, self.ip, self.country, self.ua)
            return self.json(403, {"error": "Key ist ungültig."})
        st = key_status(row)
        if st != "aktiv":
            log_event("login_" + ("revoked" if st == "gesperrt" else "expired"), row["id"], self.ip, self.country, self.ua)
            return self.json(403, {"error": f"Key ist {st}."})

        # Gerät: eigenes, dauerhaftes Geräte-Cookie
        headers = []
        dev = self.cookies().get("fc_d")
        if not dev or len(dev) < 30:
            dev = secrets.token_urlsafe(32)
        headers.append(("Set-Cookie", self.cookie_header("fc_d", dev, DEVICE_COOKIE_SECONDS)))
        dev_hash = h("dev:" + dev)

        if row["device_hash"] and row["device_hash"] != dev_hash:
            log_event("login_other_device", row["id"], self.ip, self.country, self.ua)
            return self.json(403, {"error": "Dieser Key ist schon auf einem anderen Gerät aktiv. Melde dich beim Admin, um ihn zurückzusetzen."}, headers)
        t = now()
        if not row["device_hash"]:
            db().execute("UPDATE keys SET device_hash=?, device_bound=? WHERE id=?", (dev_hash, t, row["id"]))
            log_event("device_bound", row["id"], self.ip, self.country, self.ua)

        tok = secrets.token_urlsafe(32)
        db().execute("INSERT INTO sessions(token_hash,key_id,device_hash,created,expires) VALUES(?,?,?,?,?)",
                     (h(tok), row["id"], dev_hash, t, t + SESSION_DAYS * DAY))
        db().execute("DELETE FROM sessions WHERE expires < ?", (t,))
        db().execute("UPDATE keys SET logins=logins+1, last_seen=?, last_ip=?, last_country=? WHERE id=?",
                     (t, self.ip, self.country, row["id"]))
        log_event("login_ok", row["id"], self.ip, self.country, self.ua)
        headers.append(("Set-Cookie", self.cookie_header("fc_s", tok, SESSION_DAYS * DAY)))
        return self.json(200, {"ok": True}, headers)

    def admin_login(self, data):
        if not ADMIN_HASH:
            return self.json(503, {"error": "Admin-Passwort ist auf dem Server nicht eingerichtet (FC_ADMIN_HASH)."})
        if too_many("admin", self.ip, 5):
            return self.json(429, {"error": "Zu viele Versuche. Bitte 15 Minuten warten."})
        if not check_password(str(data.get("password", "")), ADMIN_HASH):
            note_fail("admin", self.ip)
            log_event("admin_login_bad", None, self.ip, self.country, self.ua)
            return self.json(403, {"error": "Falsches Passwort."})
        tok = secrets.token_urlsafe(32)
        t = now()
        db().execute("INSERT INTO admin_sessions(token_hash,created,expires) VALUES(?,?,?)", (h(tok), t, t + ADMIN_SESSION_SECONDS))
        db().execute("DELETE FROM admin_sessions WHERE expires < ?", (t,))
        log_event("admin_login_ok", None, self.ip, self.country, self.ua)
        return self.json(200, {"ok": True}, [("Set-Cookie", self.cookie_header("fc_a", tok, ADMIN_SESSION_SECONDS, "Strict"))])

    def admin_action(self, action, data):
        if action == "keys":   # neue Keys
            days = data.get("days")
            days = int(days) if days not in (None, "", 0, "0") else None
            keys = create_keys(int(data.get("count") or 1), days, str(data.get("note") or ""))
            log_event(f"admin_created_{len(keys)}_keys", None, self.ip, self.country, self.ua)
            return self.json(200, {"keys": keys})
        parts = action.split("/")   # keys/<id>/<aktion>
        if len(parts) != 3 or parts[0] != "keys" or not parts[1].isdigit():
            return self.json(404, {"error": "Unbekannte Aktion"})
        kid, what = int(parts[1]), parts[2]
        row = db().execute("SELECT * FROM keys WHERE id = ?", (kid,)).fetchone()
        if not row:
            return self.json(404, {"error": "Key nicht gefunden"})
        if what == "revoke":
            db().execute("UPDATE keys SET revoked=1 WHERE id=?", (kid,))
            db().execute("DELETE FROM sessions WHERE key_id=?", (kid,))
        elif what == "unrevoke":
            db().execute("UPDATE keys SET revoked=0 WHERE id=?", (kid,))
        elif what == "reset":
            db().execute("UPDATE keys SET device_hash=NULL, device_bound=NULL WHERE id=?", (kid,))
            db().execute("DELETE FROM sessions WHERE key_id=?", (kid,))
        elif what == "extend":
            days = int(data.get("days") or 0)
            if days <= 0:
                db().execute("UPDATE keys SET expires=NULL WHERE id=?", (kid,))
            else:
                base = max(row["expires"] or now(), now())
                db().execute("UPDATE keys SET expires=? WHERE id=?", (base + days * DAY, kid))
        elif what == "note":
            db().execute("UPDATE keys SET note=? WHERE id=?", (str(data.get("note") or "")[:200], kid))
        elif what == "delete":
            db().execute("DELETE FROM keys WHERE id=?", (kid,))
        else:
            return self.json(404, {"error": "Unbekannte Aktion"})
        log_event(f"admin_{what}", kid, self.ip, self.country, self.ua)
        return self.json(200, {"ok": True})


# ── Befehle ──────────────────────────────────────────────────────────────────
def need_secret():
    if len(SECRET) < 32:
        sys.exit("FC_SECRET fehlt oder ist zu kurz (64 Hex-Zeichen). Erzeugen: python3 -c \"import secrets;print(secrets.token_hex(32))\"")


def main(argv):
    cmd = argv[1] if len(argv) > 1 else "serve"
    if cmd == "hash-password":
        pw = getpass.getpass("Neues Admin-Passwort: ")
        if len(pw) < 10:
            sys.exit("Bitte mindestens 10 Zeichen.")
        if pw != getpass.getpass("Wiederholen: "):
            sys.exit("Passwörter sind verschieden.")
        print(hash_password(pw))
        return
    need_secret()
    init_db()
    opts = {argv[i][2:]: argv[i + 1] for i in range(2, len(argv) - 1) if argv[i].startswith("--")}
    if cmd == "serve":
        if not LOGIN_HTML or not ADMIN_HTML:
            sys.exit("pages/login.html oder pages/admin.html fehlt.")
        srv = ThreadingHTTPServer((HOST, PORT), Handler)
        srv.daemon_threads = True
        print(f"Flosh Chess Auth läuft auf http://{HOST}:{PORT}", flush=True)
        srv.serve_forever()
    elif cmd == "create-key":
        for k in create_keys(int(opts.get("count", 1)), opts.get("days"), opts.get("note", "")):
            print(k)
    elif cmd == "list-keys":
        for r in db().execute("SELECT * FROM keys ORDER BY id").fetchall():
            d = key_dict(r)
            print(f'{d["id"]:>4}  {d["prefix"]}…  {d["status"]:<10}  Gerät: {"ja" if d["device"] else "nein":<4}  '
                  f'IP: {d["last_ip"] or "-":<16}  {d["note"]}')
    elif cmd in ("reset-device", "revoke") and len(argv) > 2:
        kid = int(argv[2])
        if cmd == "reset-device":
            db().execute("UPDATE keys SET device_hash=NULL, device_bound=NULL WHERE id=?", (kid,))
        else:
            db().execute("UPDATE keys SET revoked=1 WHERE id=?", (kid,))
        db().execute("DELETE FROM sessions WHERE key_id=?", (kid,))
        print("erledigt")
    else:
        print(__doc__)


if __name__ == "__main__":
    main(sys.argv)
