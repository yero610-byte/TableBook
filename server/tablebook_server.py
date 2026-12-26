#!/usr/bin/env python3
"""TableBook LAN pilot server — Python standard library + SQLite only.

Serves the TableBook pages on the local network and adds a shared backend for
the menu and table orders:

* Admin / Manager / Waiter / Kitchen accounts with server-side permissions
  (PBKDF2 password hashes, HttpOnly session cookies, «Օգտատերեր» admin page)
* unguessable per-table QR tokens (rotatable)
* server-side validation of availability, prices and quantities
* atomic order creation with idempotency keys (safe against duplicate taps)
* order status synchronisation (kitchen <-> guest phones, via polling)

* guest accounts, fully separate from staff accounts and sessions (server/customers.py)
* shared reservations, tables and opening hours with atomic overlap checks (server/reservations.py)

There are no online payments.
No secrets live in the code: passwords are created on first start (or with the
add-user command) and only their hashes are stored.

Usage (Windows: see server\\start-lan-pilot.bat and docs/LAN-PILOT.md):
    python server/tablebook_server.py serve [--port 8000]
    python server/tablebook_server.py setup-admin NAME          (once: the owner's Admin account)
    python server/tablebook_server.py add-user NAME --role manager|waiter|kitchen
    python server/tablebook_server.py reset-password NAME
    python server/tablebook_server.py --test-mode --data DIR serve   (isolated test mode, see docs)
    python server/tablebook_server.py --demo-mode serve              (local demo: own data, 1-12 char passwords)
    python server/tablebook_server.py tables
    python server/tablebook_server.py rotate-tokens
"""

import argparse
import base64
import getpass
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import socket
import sqlite3
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import customers  # noqa: E402
import qr  # noqa: E402
import reservations  # noqa: E402
from reservations import ApiError, now_iso  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DATA = os.path.join(ROOT, "server", "data")
DEFAULT_DEMO_DATA = os.path.join(ROOT, "server", "demo-data")  # separate demo database (git-ignored)
SEED_MENU = os.path.join(ROOT, "server", "seed_menu.json")
SCHEMA_VERSION = 4

SESSION_COOKIE = "tb_session"
HTTPS_REQUIRED = "Հյուրերի հաշիվների համար անհրաժեշտ է HTTPS կապ։"
SESSION_HOURS = 12
PBKDF2_ITERATIONS = 310_000
MAX_PRICE = 10_000_000
MAX_LINES = 30
MAX_QTY = 50
MAX_TOTAL_QTY = 200
MAX_MEDIA_BYTES = 1_000_000
ORDER_STATUSES = ["new", "preparing", "ready", "served"]

ROLES = ("admin", "manager", "waiter", "kitchen")
# Server-side permissions: every API route checks one of these
PERMISSIONS = {
    "orders": {"admin", "manager", "waiter", "kitchen"},      # see orders, move order status
    "menu.read": {"admin", "manager", "waiter", "kitchen"},
    "menu.write": {"admin", "manager"},                         # edit menu, availability, upload images
    "tables": {"admin", "manager"},                             # table QR codes: view, rotate, (de)activate, print
    "reservations": {"admin", "manager", "waiter"},             # see, create, edit, seat, cancel, no-show
    "reservations.manage": {"admin", "manager"},                # tables, zones, opening hours, legacy import
    "guest.accounts": {"admin"},                                # turn guest (customer) accounts on or off
    "users": {"admin"},                                         # «Օգտատերեր»: accounts, roles, password resets
}
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,31}$")
TEST_PASSWORD_MAX = 20
DEMO_PASSWORD_MAX = 12
LAN_PASSWORD_MIN = 4
LAN_PASSWORD_MAX = 12
# Data modes, stamped in the database (meta.mode) so one folder never runs under another policy:
#   real     - the main LAN mode (key kept as "real" so existing pilot databases need no change):
#              any 4-12 characters, no complexity rules. Only LAN clients, private Host names, no proxies.
#   internet - internet deployments (--internet): separate data, strong password policy below.
#   test     - isolated tests (own folder, localhost only): any 1-20 characters.
#   demo     - explicit local demo (own folder, localhost only): any 1-12 characters.
# Every mode hashes passwords the same way and keeps the same login limits, permissions and session revocation.
RELAXED_MODES = {"real": (LAN_PASSWORD_MIN, LAN_PASSWORD_MAX), "test": (1, TEST_PASSWORD_MAX),
                 "demo": (1, DEMO_PASSWORD_MAX)}
MODE_NAMES = {"real": "LAN", "internet": "INTERNET", "test": "TEST-MODE", "demo": "DEMO-MODE"}
MODE_LABELS_HY = {"real": "LAN", "test": "Թեստային", "demo": "Դեմո"}
ISOLATED_MODES = ("test", "demo")
PROXY_HEADERS = ("Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Real-IP")
STRONG_PASSWORD_MIN = 12
STRONG_PASSWORD_MAX = 128
COMMON_WORDS = {"password", "passw", "qwerty", "qwertyuiop", "asdfgh", "letmein", "welcome", "admin", "administrator",
                "tablebook", "restaurant", "iloveyou", "monkey", "dragon", "sunshine", "abc", "abcdef", "secret"}
ALLERGENS = {"gluten", "dairy", "eggs", "nuts", "peanuts", "fish", "shellfish", "soy", "sesame",
             "celery", "mustard", "sulphites"}

# Static files the server may serve (everything else is 404: no source, DB or .git exposure)
STATIC_FILES = {"index.html", "menu.html", "style.css", "tokens.css", "guest.css", "core.js",
                "calendar.js", "menu-core.js", "script.js", "admin-menu.js", "guest.js", "lan.js", "admin-users.js",
                "lan-reservations.js", "login.html", "register.html", "profile.html",
                "account.js"}
ACCOUNT_PAGES = ("/login.html", "/register.html", "/profile.html")
ASSET_RE = re.compile(r"^assets/menu/[a-z0-9-]{1,60}\.jpg$")
MEDIA_RE = re.compile(r"^media/[0-9a-f]{64}\.(jpg|png|webp)$")
TEST_RE = re.compile(r"^tests/lan/[a-z0-9_-]{1,40}\.(html|js)$")
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,60}$")
IDEMPOTENCY_RE = re.compile(r"^[A-Za-z0-9_-]{16,80}$")
TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{20,100}$")

CONTENT_TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
                 ".js": "text/javascript; charset=utf-8", ".jpg": "image/jpeg", ".png": "image/png",
                 ".webp": "image/webp", ".svg": "image/svg+xml"}

USERS_DDL = """CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, display_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK(role IN ('admin','manager','waiter','kitchen')), pw_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  pw_changed_at TEXT NOT NULL, last_login_at TEXT);"""

SCHEMA = USERS_DDL + """
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at REAL NOT NULL, expires_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS restaurant(
  id INTEGER PRIMARY KEY CHECK(id = 1), name TEXT NOT NULL, tagline TEXT NOT NULL,
  welcome TEXT NOT NULL, hero_image TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS categories(id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS items(
  id TEXT PRIMARY KEY, category_id TEXT NOT NULL REFERENCES categories(id), position INTEGER NOT NULL,
  name TEXT NOT NULL, description TEXT NOT NULL, price INTEGER NOT NULL CHECK(price >= 0),
  image TEXT NOT NULL, ingredients TEXT NOT NULL, allergens TEXT NOT NULL, portion TEXT NOT NULL,
  available INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS dining_tables(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  token TEXT UNIQUE NOT NULL, token_created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY, number INTEGER UNIQUE NOT NULL, tracking TEXT UNIQUE NOT NULL,
  table_id INTEGER NOT NULL, table_name TEXT NOT NULL, note TEXT NOT NULL, total INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('new','preparing','ready','served')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, rev INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS order_items(
  order_id INTEGER NOT NULL REFERENCES orders(id), line INTEGER NOT NULL, item_id TEXT NOT NULL,
  name TEXT NOT NULL, price INTEGER NOT NULL, qty INTEGER NOT NULL, note TEXT NOT NULL,
  PRIMARY KEY(order_id, line));
CREATE TABLE IF NOT EXISTS idempotency(
  table_id INTEGER NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL,
  order_id INTEGER NOT NULL REFERENCES orders(id), created_at TEXT NOT NULL, PRIMARY KEY(table_id, key));
CREATE INDEX IF NOT EXISTS orders_status ON orders(status, updated_at);
""" + reservations.SCHEMA + customers.SCHEMA


def sha256_hex(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------- passwords

def hash_password(password):
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return "pbkdf2_sha256$%d$%s$%s" % (PBKDF2_ITERATIONS, base64.b64encode(salt).decode(),
                                       base64.b64encode(digest).decode())


_DUMMY_HASH = None


def verify_password(password, stored):
    global _DUMMY_HASH
    if stored is None:  # unknown user: spend the same time to avoid user enumeration
        if _DUMMY_HASH is None:
            _DUMMY_HASH = hash_password(secrets.token_urlsafe(16))
        stored = _DUMMY_HASH
        password = password + "\0"
    try:
        _, iterations, salt, digest = stored.split("$")
        calc = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), base64.b64decode(salt), int(iterations))
        return hmac.compare_digest(calc, base64.b64decode(digest)) and stored is not _DUMMY_HASH
    except (ValueError, TypeError):
        return False


def password_problem(password, username="", mode="real"):
    """None if the password is acceptable, otherwise an Armenian explanation.

    Main LAN mode ("real"): any 4-12 characters, no complexity rules. Internet deployments ("internet"):
    strong passwords (12-128 characters, 3 of 4 character kinds, not the user name, not a common word).
    Isolated modes: any 1-20 characters (test) or 1-12 characters (local demo).
    The length counts Unicode characters. Passwords are hashed the same way in every mode."""
    if mode is True:  # backwards compatibility: test_mode flag
        mode = "test"
    if not isinstance(password, str) or not password:
        return "Գաղտնաբառը պարտադիր է։"
    if any(ord(c) < 32 or ord(c) == 127 for c in password):
        return "Գաղտնաբառը պարունակում է անթույլատրելի նշան։"
    if mode in RELAXED_MODES:
        low, high = RELAXED_MODES[mode]
        if not low <= len(password) <= high:
            return "%s ռեժիմում գաղտնաբառը պետք է լինի %d–%d նիշ։" % (MODE_LABELS_HY[mode], low, high)
        return None
    if len(password) < STRONG_PASSWORD_MIN:
        return "Գաղտնաբառը պետք է լինի առնվազն %d նիշ։" % STRONG_PASSWORD_MIN
    if len(password) > STRONG_PASSWORD_MAX:
        return "Գաղտնաբառը պետք է լինի առավելագույնը %d նիշ։" % STRONG_PASSWORD_MAX
    kinds = sum((any(c.islower() for c in password), any(c.isupper() for c in password),
                 any(c.isdigit() for c in password), any(not c.isalnum() for c in password)))
    if kinds < 3:
        return "Օգտագործեք առնվազն 3 տեսակ՝ փոքրատառ, մեծատառ, թիվ, նշան։"
    if len(set(password)) < 6:
        return "Գաղտնաբառը չափազանց պարզ է (շատ կրկնվող նիշեր)։"
    low = password.lower()
    if username and len(username) >= 3 and username.lower() in low:
        return "Գաղտնաբառը չպետք է պարունակի օգտանունը։"
    letters = re.sub(r"[^a-z]", "", low)
    if letters in COMMON_WORDS or any(w in low for w in ("password", "tablebook", "qwerty")):
        return "Գաղտնաբառը չափազանց տարածված է։ Ընտրեք այլ գաղտնաբառ։"
    return None


# ---------------------------------------------------------------- database

class Store:
    def __init__(self, data_dir):
        self.data_dir = os.path.abspath(data_dir)
        self.media_dir = os.path.join(self.data_dir, "media")
        os.makedirs(self.media_dir, exist_ok=True)
        self.db_path = os.path.join(self.data_dir, "tablebook.db")
        self.mode = "real"

    def connect(self):
        conn = sqlite3.connect(self.db_path, timeout=10, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 10000")
        return conn

    @property
    def test_mode(self):
        return self.mode == "test"

    def init(self, mode="real"):
        if mode is True or mode is False:  # backwards compatibility: test_mode flag
            mode = "test" if mode else "real"
        conn = self.connect()
        try:
            self.backup_before_upgrade(conn, mode)
            conn.execute("PRAGMA journal_mode = WAL")
            conn.executescript(SCHEMA)
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
            stored = conn.execute("SELECT value FROM meta WHERE key = 'mode'").fetchone()
            if stored is None:
                # a brand-new folder takes the requested mode; an existing pilot database is always real
                stored = mode if existing is None else "real"
                conn.execute("INSERT INTO meta VALUES ('mode', ?)", (stored,))
            else:
                stored = stored["value"]
            if stored != mode:
                conn.execute("ROLLBACK")
                self.refuse_mode(stored, mode)
            self.mode = stored
            conn.execute("INSERT OR IGNORE INTO meta VALUES ('schema_version', ?)", (str(SCHEMA_VERSION),))
            conn.execute("INSERT OR IGNORE INTO meta VALUES ('menu_revision', '1')")
            conn.execute("INSERT OR IGNORE INTO meta VALUES ('order_rev', '0')")
            reservations.init(conn)
            if conn.execute("SELECT COUNT(*) FROM categories").fetchone()[0] == 0:
                with open(SEED_MENU, encoding="utf-8") as f:
                    seed = json.load(f)
                write_menu(conn, validate_menu(seed, self))
            if conn.execute("SELECT COUNT(*) FROM dining_tables").fetchone()[0] == 0:
                for i in range(1, 11):  # synthetic tables matching the default reservation settings
                    conn.execute("INSERT INTO dining_tables(id, name, active, token, token_created_at) VALUES (?,?,1,?,?)",
                                 (i, "Սեղան %d" % i, new_table_token(), now_iso()))
            conn.execute("COMMIT")
            if self.meta_int(conn, "schema_version") < 2:
                self.migrate_v1_to_v2(conn)
            if conn.execute("UPDATE meta SET value = '3' WHERE key = 'schema_version' AND value = '2'").rowcount:
                print("Database upgraded to v3 (shared reservations).")
            if conn.execute("UPDATE meta SET value = '4' WHERE key = 'schema_version' AND value = '3'").rowcount:
                print("Database upgraded to v4 (guest accounts).")
        finally:
            conn.close()

    @staticmethod
    def refuse_mode(stored, mode):
        hint = {"test": "Add --test-mode to use it.", "demo": "Add --demo-mode to use it.",
                "internet": "Add --internet to use it (internet deployments keep the strong password policy)."
                }.get(stored, "The LAN database runs only in the main LAN mode (no --test-mode, --demo-mode "
                              "or --internet).")
        if stored != "real" and mode != "real":
            hint = "Test, demo and internet data are kept apart: use a different --data folder."
        elif stored == "real":
            hint = "%s mode needs its own new, empty --data folder." % {
                "demo": "Demo", "test": "Test", "internet": "Internet"}[mode]
        raise SystemExit("This data folder holds a %s database. %s" % (MODE_NAMES.get(stored, stored), hint))

    def backup_before_upgrade(self, conn, mode):
        """Before the first change to an older database: save a full, verified copy in the data folder."""
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").fetchone():
            return  # new, empty database
        meta = dict(conn.execute("SELECT key, value FROM meta").fetchall())
        if "schema_version" not in meta:
            return
        if meta.get("mode", "real") != mode:
            self.refuse_mode(meta.get("mode", "real"), mode)
        version = int(meta["schema_version"])
        if version > SCHEMA_VERSION:
            raise SystemExit("This database was made by a newer TableBook version (v%d). Update the program." % version)
        if version < SCHEMA_VERSION:
            print("Backup of the old database: %s" % self.backup(conn, "v%d-backup" % version))

    def backup(self, conn, label):
        name = "tablebook.%s-%s.db" % (label, time.strftime("%Y%m%d-%H%M%S"))
        return reservations.backup_database(conn, os.path.join(self.data_dir, name))

    def migrate_v1_to_v2(self, conn):
        """v1 users (staff|kitchen) -> v2 users (admin|manager|waiter|kitchen). Nothing is deleted:
        'staff' becomes 'manager' (same rights as before), 'kitchen' stays 'kitchen', ids, password hashes,
        sessions, menu, tables and orders are kept. backup_before_upgrade() has saved a full copy."""
        conn.execute("PRAGMA foreign_keys = OFF")  # rebuild the users table (SQLite cannot alter a CHECK)
        try:
            conn.execute("BEGIN IMMEDIATE")
            try:
                conn.execute(USERS_DDL.replace("users(", "users_v2(", 1))
                conn.execute("INSERT INTO users_v2(id, username, display_name, role, pw_hash, active, created_at, "
                             "updated_at, pw_changed_at, last_login_at) "
                             "SELECT id, lower(username), username, CASE role WHEN 'staff' THEN 'manager' ELSE role END, "
                             "pw_hash, 1, created_at, created_at, created_at, NULL FROM users")
                conn.execute("DROP TABLE users")
                conn.execute("ALTER TABLE users_v2 RENAME TO users")
                conn.execute("UPDATE meta SET value = '2' WHERE key = 'schema_version'")
                if conn.execute("PRAGMA foreign_key_check").fetchall():
                    raise RuntimeError("foreign key check failed during migration")
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
        finally:
            conn.execute("PRAGMA foreign_keys = ON")
        print("Database upgraded to v2 (roles: staff -> manager).")

    def meta_int(self, conn, key):
        return int(conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()[0])

    def bump(self, conn, key):
        value = self.meta_int(conn, key) + 1
        conn.execute("UPDATE meta SET value = ? WHERE key = ?", (str(value), key))
        return value


PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"  # no 0/O, 1/l/I, - or _


def generate_password(length=16):
    """Random password that is easy to copy and type: letters and digits only, mixed case + digit."""
    while True:
        pw = "".join(secrets.choice(PASSWORD_ALPHABET) for _ in range(length))
        if any(c.islower() for c in pw) and any(c.isupper() for c in pw) and any(c.isdigit() for c in pw) \
                and (length < STRONG_PASSWORD_MIN or password_problem(pw, "", "internet") is None):
            return pw


def new_table_token():
    return secrets.token_urlsafe(24)  # 192 bits


# ---------------------------------------------------------------- menu

def _text(value, field, max_len, required=False):
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ApiError(422, "invalid-menu", "%s must be text" % field)
    value = value.strip()
    if required and not value:
        raise ApiError(422, "invalid-menu", "%s is required" % field)
    if len(value) > max_len:
        raise ApiError(422, "invalid-menu", "%s is longer than %d characters" % (field, max_len))
    return value


def valid_image(ref, store):
    if ref == "":
        return True
    if not isinstance(ref, str) or ".." in ref:
        return False
    if ASSET_RE.match(ref):
        return os.path.isfile(os.path.join(ROOT, *ref.split("/")))
    if MEDIA_RE.match(ref):
        return os.path.isfile(os.path.join(store.media_dir, ref.split("/")[1]))
    return False


def validate_menu(doc, store):
    """Strictly validate a client menu document. Raises ApiError(422) on any problem."""
    if not isinstance(doc, dict):
        raise ApiError(422, "invalid-menu", "menu must be an object")
    r = doc.get("restaurant") or {}
    if not isinstance(r, dict):
        raise ApiError(422, "invalid-menu", "restaurant must be an object")
    hero = r.get("heroImage") or "assets/menu/hero.jpg"
    if not valid_image(hero, store) or hero == "":
        raise ApiError(422, "invalid-menu", "invalid hero image")
    restaurant = {"name": _text(r.get("name"), "restaurant.name", 60, True),
                  "tagline": _text(r.get("tagline"), "restaurant.tagline", 80),
                  "welcome": _text(r.get("welcome"), "restaurant.welcome", 300), "heroImage": hero}
    cats_in, items_in = doc.get("categories"), doc.get("items")
    if not isinstance(cats_in, list) or not 1 <= len(cats_in) <= 50:
        raise ApiError(422, "invalid-menu", "1-50 categories required")
    if not isinstance(items_in, list) or len(items_in) > 500:
        raise ApiError(422, "invalid-menu", "at most 500 items")
    categories, names = [], set()
    for c in sorted(cats_in, key=lambda c: c.get("order", 0) if isinstance(c, dict) and isinstance(c.get("order", 0), (int, float)) else 0):
        if not isinstance(c, dict) or not isinstance(c.get("id"), str) or not ID_RE.match(c["id"]):
            raise ApiError(422, "invalid-menu", "invalid category id")
        name = _text(c.get("name"), "category name", 40, True)
        if c["id"] in {x["id"] for x in categories} or name.lower() in names:
            raise ApiError(422, "invalid-menu", "duplicate category")
        names.add(name.lower())
        categories.append({"id": c["id"], "name": name, "order": len(categories) + 1})
    cat_ids = {c["id"] for c in categories}
    items, ids = [], set()
    for it in items_in:
        if not isinstance(it, dict) or not isinstance(it.get("id"), str) or not ID_RE.match(it["id"]) or it["id"] in ids:
            raise ApiError(422, "invalid-menu", "invalid or duplicate item id")
        ids.add(it["id"])
        if it.get("categoryId") not in cat_ids:
            raise ApiError(422, "invalid-menu", "unknown category for item %s" % it["id"])
        price = it.get("price")
        if isinstance(price, bool) or not isinstance(price, int) or not 0 <= price <= MAX_PRICE:
            raise ApiError(422, "invalid-menu", "price must be a whole number of AMD (item %s)" % it["id"])
        allergens = it.get("allergens") or []
        if not isinstance(allergens, list) or any(a not in ALLERGENS for a in allergens) or len(set(allergens)) != len(allergens):
            raise ApiError(422, "invalid-menu", "invalid allergens (item %s)" % it["id"])
        image = it.get("image") or ""
        if not valid_image(image, store):
            raise ApiError(422, "invalid-menu", "invalid image (item %s): upload images first" % it["id"])
        available = it.get("available", True)
        if not isinstance(available, bool):
            raise ApiError(422, "invalid-menu", "available must be true/false")
        order = it.get("order", 0)
        items.append({"id": it["id"], "categoryId": it["categoryId"],
                      "order": order if isinstance(order, (int, float)) and not isinstance(order, bool) else 0,
                      "name": _text(it.get("name"), "item name", 80, True),
                      "description": _text(it.get("description"), "description", 300),
                      "price": price, "image": image,
                      "ingredients": _text(it.get("ingredients"), "ingredients", 300),
                      "allergens": allergens, "portion": _text(it.get("portion"), "portion", 40),
                      "available": available})
    for cid in cat_ids:  # renumber 1..n inside each category, keeping the client's order
        group = sorted((i for i in items if i["categoryId"] == cid), key=lambda i: i["order"])
        for pos, item in enumerate(group, 1):
            item["order"] = pos
    return {"version": 1, "restaurant": restaurant, "categories": categories, "items": items}


def write_menu(conn, menu):
    r = menu["restaurant"]
    conn.execute("INSERT OR REPLACE INTO restaurant(id, name, tagline, welcome, hero_image) VALUES (1,?,?,?,?)",
                 (r["name"], r["tagline"], r["welcome"], r["heroImage"]))
    conn.execute("DELETE FROM items")
    conn.execute("DELETE FROM categories")
    for c in menu["categories"]:
        conn.execute("INSERT INTO categories(id, name, position) VALUES (?,?,?)", (c["id"], c["name"], c["order"]))
    for i in menu["items"]:
        conn.execute("INSERT INTO items(id, category_id, position, name, description, price, image, ingredients, "
                     "allergens, portion, available) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                     (i["id"], i["categoryId"], i["order"], i["name"], i["description"], i["price"], i["image"],
                      i["ingredients"], json.dumps(i["allergens"]), i["portion"], 1 if i["available"] else 0))


def read_menu(conn):
    r = conn.execute("SELECT * FROM restaurant WHERE id = 1").fetchone()
    return {
        "version": 1,
        "restaurant": {"name": r["name"], "tagline": r["tagline"], "welcome": r["welcome"], "heroImage": r["hero_image"]},
        "categories": [{"id": c["id"], "name": c["name"], "order": c["position"]}
                       for c in conn.execute("SELECT * FROM categories ORDER BY position")],
        "items": [{"id": i["id"], "categoryId": i["category_id"], "order": i["position"], "name": i["name"],
                   "description": i["description"], "price": i["price"], "image": i["image"],
                   "ingredients": i["ingredients"], "allergens": json.loads(i["allergens"]),
                   "portion": i["portion"], "available": bool(i["available"])}
                  for i in conn.execute("SELECT * FROM items ORDER BY category_id, position")],
    }


# ---------------------------------------------------------------- orders

def order_view(conn, row, staff):
    items = [{"itemId": i["item_id"], "name": i["name"], "price": i["price"], "qty": i["qty"], "note": i["note"]}
             for i in conn.execute("SELECT * FROM order_items WHERE order_id = ? ORDER BY line", (row["id"],))]
    view = {"number": row["number"], "tableId": row["table_id"], "tableName": row["table_name"], "items": items,
            "note": row["note"], "total": row["total"], "status": row["status"], "createdAt": row["created_at"],
            "updatedAt": row["updated_at"], "demo": False}
    if staff:
        view["id"] = str(row["id"])
    else:
        view["tracking"] = row["tracking"]
    return view


def clean_order_request(body):
    if not isinstance(body, dict):
        raise ApiError(422, "invalid-order", "body must be an object")
    lines = body.get("items")
    if not isinstance(lines, list) or not 1 <= len(lines) <= MAX_LINES:
        raise ApiError(422, "invalid-order", "an order needs 1-%d lines" % MAX_LINES)
    clean = []
    for line in lines:
        if not isinstance(line, dict) or not isinstance(line.get("itemId"), str) or not ID_RE.match(line["itemId"]):
            raise ApiError(422, "invalid-order", "invalid item id")
        qty = line.get("qty")
        if isinstance(qty, bool) or not isinstance(qty, int) or not 1 <= qty <= MAX_QTY:
            raise ApiError(422, "invalid-order", "quantity must be 1-%d" % MAX_QTY)
        note = line.get("note") or ""
        if not isinstance(note, str) or len(note.strip()) > 200:
            raise ApiError(422, "invalid-order", "line note too long")
        clean.append({"itemId": line["itemId"], "qty": qty, "note": note.strip()})  # client prices are ignored
    if sum(l["qty"] for l in clean) > MAX_TOTAL_QTY:
        raise ApiError(422, "invalid-order", "too many portions in one order")
    note = body.get("note") or ""
    if not isinstance(note, str) or len(note.strip()) > 300:
        raise ApiError(422, "invalid-order", "order note too long")
    return {"items": clean, "note": note.strip()}


# ---------------------------------------------------------------- rate limiting

class RateLimiter:
    def __init__(self, limit, window):
        self.limit, self.window = limit, window
        self.hits = {}
        self.lock = threading.Lock()

    def blocked(self, key):
        with self.lock:
            now = time.monotonic()
            hits = [t for t in self.hits.get(key, []) if now - t < self.window]
            self.hits[key] = hits
            return len(hits) >= self.limit

    def hit(self, key):
        with self.lock:
            self.hits.setdefault(key, []).append(time.monotonic())

    def reset(self, key):
        with self.lock:
            self.hits.pop(key, None)


# ---------------------------------------------------------------- network helpers

def lan_addresses():
    found = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))  # no packet is sent; picks the outgoing interface
        found.append(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            found.append(info[4][0])
    except OSError:
        pass
    result = []
    for ip in found:
        addr = ipaddress.ip_address(ip)
        if addr.is_private and not addr.is_loopback and ip not in result:
            result.append(ip)
    return result


def allowed_client(ip):
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    if getattr(addr, "ipv4_mapped", None):
        addr = addr.ipv4_mapped
    return addr.is_loopback or addr.is_private or addr.is_link_local


def host_allowed(host_header, extra_hosts):
    if not host_header:
        return False
    host = host_header.strip().lower()
    if host.startswith("["):
        name = host[1:host.find("]")]
    else:
        name = host.rsplit(":", 1)[0] if host.count(":") == 1 else host
    if name in ("localhost",) or name in extra_hosts:
        return True
    try:
        addr = ipaddress.ip_address(name)
    except ValueError:
        return False  # other host names are refused (DNS-rebinding protection)
    return addr.is_loopback or addr.is_private or addr.is_link_local


# ---------------------------------------------------------------- HTTP handler

class App:
    def __init__(self, store, public_url, serve_tests=False, extra_hosts=(), http_guests=False):
        self.store = store
        self.http_guests = http_guests  # local test opt-in: guest accounts without HTTPS
        self.public_url = public_url.rstrip("/")
        self.serve_tests = serve_tests
        self.extra_hosts = set(h.lower() for h in extra_hosts)
        self.login_limiter = RateLimiter(5, 600)     # 5 failures / 10 min per account (per password)
        self.ip_limiter = RateLimiter(20, 600)       # 20 failures / 10 min per device IP
        self.token_limiter = RateLimiter(30, 60)     # 30 invalid table tokens / min per IP
        # Guests have their own counters: their mistakes never lock out staff on the same network
        self.customer_limiter = RateLimiter(5, 600)     # 5 failures / 10 min per email
        self.customer_ip_limiter = RateLimiter(20, 600)  # 20 failures / 10 min per device IP
        self.register_limiter = RateLimiter(10, 600)    # 10 registrations / 10 min per device IP
        self.test_results = {}
        self.page_cache = {}

    def table_url(self, token):
        return "%s/menu.html?t=%s" % (self.public_url, token)


class Handler(BaseHTTPRequestHandler):
    server_version = "TableBookLAN/1.0"
    sys_version = ""
    app = None  # set by make_server

    # ---- plumbing
    def log_message(self, fmt, *args):
        # never log query strings: table tokens travel in ?t= on the first page load
        line = fmt % args
        line = re.sub(r"\?[^\s\"]*", "?…", line)
        sys.stderr.write("%s %s\n" % (self.address_string(), line))

    def send_body(self, status, body, content_type, extra_headers=None, cache="no-store"):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        for k, v in (extra_headers or {}).items():
            if isinstance(v, list):
                for item in v:
                    self.send_header(k, item)
            else:
                self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, status, payload, headers=None):
        self.send_body(status, json.dumps(payload, ensure_ascii=False), "application/json; charset=utf-8", headers)

    def redirect(self, location):
        self.send_body(302, "", "text/plain; charset=utf-8", {"Location": location})

    def client_ip(self):
        return self.client_address[0]

    def read_json(self, max_bytes):
        length = self.headers.get("Content-Length")
        if length is None or not length.isdigit():
            raise ApiError(411, "length-required")
        length = int(length)
        if length > max_bytes:
            raise ApiError(413, "too-large")
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8")) if raw else {}
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ApiError(400, "invalid-json")

    # ---- entry points
    def do_GET(self):
        self.dispatch("GET")

    def do_HEAD(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def dispatch(self, method):
        app = self.app
        if not allowed_client(self.client_ip()):
            return self.send_json(403, {"error": "lan-only"})
        if not host_allowed(self.headers.get("Host"), app.extra_hosts):
            return self.send_json(421, {"error": "host-not-allowed"})
        if app.store.mode != "internet" and any(self.headers.get(h) for h in PROXY_HEADERS):
            # short LAN passwords must never be reachable through a reverse proxy / tunnel from the internet
            return self.send_json(403, {"error": "proxy-not-allowed",
                                        "message": "internet deployments use --internet (strong passwords)"})
        parts = urlsplit(self.path)
        path = unquote(parts.path)
        if "\\" in path or "\0" in path or "/../" in path + "/" or "/./" in path + "/":
            return self.send_json(400, {"error": "bad-path"})
        conn = None
        try:
            if path.startswith("/api/") or path == "/print-qr" or path.startswith("/__test/"):
                if method != "GET":
                    self.check_csrf()
                conn = app.store.connect()
                self.route(method, path, parse_qs(parts.query), conn)
            elif method == "GET":
                guests = False
                path = "/" + path.lstrip("/")  # the same file as serve_static() finds
                if path == "/menu.html" or path in ACCOUNT_PAGES:
                    conn = app.store.connect()
                    guests = bool(self.guest_connection()) and customers.enabled(conn)
                    if path in ACCOUNT_PAGES and not guests:
                        return self.redirect("/menu.html")
                    if path == "/profile.html":  # the page itself is only for signed-in guests
                        token_hash = self.cookie_hash(customers.COOKIE)
                        if not token_hash or not customers.by_session(conn, token_hash):
                            return self.redirect("/login.html")
                self.serve_static(path, guests)
            else:
                self.send_json(405, {"error": "method-not-allowed"})
        except ApiError as e:
            self.send_json(e.status, e.payload)
        except sqlite3.OperationalError as e:
            sys.stderr.write("database busy: %s\n" % e)
            self.send_json(503, {"error": "busy", "message": "try again"})
        finally:
            if conn is not None:
                conn.close()

    def check_csrf(self):
        # JSON + custom header: a cross-site form cannot send either; SameSite=Strict cookies add a second layer
        if self.headers.get("X-TableBook") != "1":
            raise ApiError(403, "csrf", "missing X-TableBook header")
        if not (self.headers.get("Content-Type") or "").startswith("application/json"):
            raise ApiError(415, "json-required")
        origin = self.headers.get("Origin")
        if origin and origin != "null":
            if urlsplit(origin).netloc.lower() != (self.headers.get("Host") or "").lower():
                raise ApiError(403, "csrf", "cross-origin request")

    # ---- static files
    def serve_static(self, path, guests=False):
        rel = path.lstrip("/") or "index.html"
        app = self.app
        if rel in STATIC_FILES or ASSET_RE.match(rel) or (app.serve_tests and TEST_RE.match(rel)):
            full = os.path.join(ROOT, *rel.split("/"))
        elif MEDIA_RE.match(rel):
            full = os.path.join(app.store.media_dir, rel.split("/")[1])
        else:
            return self.send_json(404, {"error": "not-found"})
        if not os.path.isfile(full):
            return self.send_json(404, {"error": "not-found"})
        ext = os.path.splitext(full)[1]
        with open(full, "rb") as f:
            body = f.read()
        headers = {}
        if ext == ".html":
            body, csp = self.inject_backend(body.decode("utf-8"), rel, guests)
            headers["Content-Security-Policy"] = csp
        cache = "public, max-age=86400" if ext in (".jpg", ".png", ".webp") else "no-cache"
        self.send_body(200, body, CONTENT_TYPES.get(ext, "application/octet-stream"), headers, cache)

    def inject_backend(self, html, rel, guests=False):
        """Switch the page to LAN mode. Files on disk (and on GitHub Pages) stay unchanged."""
        if rel in ("index.html", "menu.html"):
            html = html.replace("<head>", '<head>\n  <meta name="tablebook-backend" content="lan">', 1)
            html = html.replace('<script src="core.js"></script>', '<script src="lan.js"></script>\n  <script src="core.js"></script>', 1)
        if guests:  # the menu and the account pages, only while guest accounts are on
            if rel != "menu.html":
                html = html.replace("<head>", '<head>\n  <meta name="tablebook-backend" content="lan">', 1)
                html = html.replace('<script src="account.js"></script>',
                                    '<script src="lan.js"></script>\n  <script src="account.js"></script>', 1)
            else:
                html = html.replace('<script src="guest.js"></script>',
                                    '<script src="guest.js"></script>\n  <script src="account.js"></script>', 1)
        if rel == "index.html":  # shared reservations and the «Օգտատերեր» page exist only in LAN mode
            html = html.replace('<script src="admin-menu.js"></script>',
                                '<script src="lan-reservations.js"></script>\n  <script src="admin-menu.js"></script>\n'
                                '  <script src="admin-users.js"></script>', 1)
        hashes = ["'sha256-%s'" % base64.b64encode(hashlib.sha256(m.encode("utf-8")).digest()).decode()
                  for m in re.findall(r"<script>(.*?)</script>", html, re.S)]
        csp = ("default-src 'self'; script-src 'self' %s; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
               "font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; "
               "frame-ancestors 'self'; base-uri 'none'; form-action 'self'; object-src 'none'") % " ".join(hashes)
        return html.encode("utf-8"), csp

    # ---- auth helpers
    def cookie_hash(self, name):
        """Hash of the session token in the named cookie, or None."""
        raw = self.headers.get("Cookie")
        if not raw:
            return None
        jar = cookies.SimpleCookie()
        try:
            jar.load(raw)
        except cookies.CookieError:
            return None
        morsel = jar.get(name)
        return sha256_hex(morsel.value) if morsel and TOKEN_RE.match(morsel.value) else None

    def current_user(self, conn):
        token_hash = self.cookie_hash(SESSION_COOKIE)
        if not token_hash:
            return None
        row = conn.execute("SELECT u.id, u.username, u.display_name, u.role FROM sessions s JOIN users u ON u.id = s.user_id "
                           "WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1", (token_hash, time.time())).fetchone()
        if not row:
            return None
        user = dict(row)
        user["token_hash"] = token_hash
        return user

    def require(self, conn, permission=None):
        user = self.current_user(conn)
        if not user:
            raise ApiError(401, "unauthorized", "login required")
        if permission and user["role"] not in PERMISSIONS[permission]:
            raise ApiError(403, "forbidden", "Այս հաշիվը չունի նման իրավունք։")
        return user

    def table_from_token(self, conn):
        app = self.app
        token = self.headers.get("X-Table-Token") or ""
        ip = self.client_ip()
        if app.token_limiter.blocked(ip):
            raise ApiError(429, "too-many-attempts")
        row = None
        if TOKEN_RE.match(token):
            row = conn.execute("SELECT * FROM dining_tables WHERE token = ?", (token,)).fetchone()
        if not row or not row["active"]:
            app.token_limiter.hit(ip)
            raise ApiError(403, "invalid-table-token", "This table QR code is not valid any more.")
        return row

    # ---- routes
    def route(self, method, path, query, conn):
        app, store = self.app, self.app.store
        m = None

        if method == "GET" and path == "/api/health":
            return self.send_json(200, {"ok": True, "mode": "lan", "dataMode": store.mode, "testMode": store.test_mode})

        if method == "GET" and path == "/api/public/menu":
            return self.send_json(200, {"menu": read_menu(conn), "revision": store.meta_int(conn, "menu_revision")})

        # ----- guests (table token)
        if method == "GET" and path == "/api/guest/session":
            table = self.table_from_token(conn)
            return self.send_json(200, {"table": {"id": table["id"], "name": table["name"]},
                                        "menu": read_menu(conn), "revision": store.meta_int(conn, "menu_revision")})
        if method == "POST" and path == "/api/guest/orders":
            return self.create_order(conn)
        m = re.match(r"^/api/guest/orders/([A-Za-z0-9_-]{10,64})$", path)
        if method == "GET" and m:
            table = self.table_from_token(conn)
            row = conn.execute("SELECT * FROM orders WHERE tracking = ? AND table_id = ?", (m.group(1), table["id"])).fetchone()
            if not row:
                raise ApiError(404, "not-found")
            return self.send_json(200, {"order": order_view(conn, row, staff=False)})

        # ----- guest accounts (own cookie, no staff rights)
        if path.startswith("/api/customer/"):
            return self.route_customer(method, path, conn)

        # ----- accounts
        if method == "POST" and path == "/api/login":
            return self.login(conn)
        if method == "POST" and path == "/api/logout":
            user = self.current_user(conn)
            jar = cookies.SimpleCookie()
            try:
                jar.load(self.headers.get("Cookie") or "")
            except cookies.CookieError:
                pass
            if user and jar.get(SESSION_COOKIE):
                conn.execute("DELETE FROM sessions WHERE token_hash = ?", (sha256_hex(jar[SESSION_COOKIE].value),))
            return self.send_json(200, {"ok": True}, {"Set-Cookie": self.session_cookie("", 0)})
        if method == "GET" and path == "/api/me":
            user = self.require(conn)
            return self.send_json(200, self.session_payload(user))

        # ----- guest accounts ON/OFF (Admin only)
        if path == "/api/settings/guest-accounts" and method in ("GET", "PUT"):
            self.require(conn, "guest.accounts")
            closed = 0
            if method == "PUT":
                on = self.json_object(self.read_json(200)).get("enabled")
                if not isinstance(on, bool):
                    raise ApiError(422, "invalid", "enabled must be true or false")
                if on and not self.guest_connection():
                    raise ApiError(409, "https-required", HTTPS_REQUIRED)
                closed = customers.set_enabled(conn, on)
            return self.send_json(200, {"enabled": customers.enabled(conn), "connection": self.guest_connection(),
                                        "closedSessions": closed})

        # ----- users (Admin only)
        if path == "/api/users" and method == "GET":
            me = self.require(conn, "users")
            rows = conn.execute("SELECT * FROM users ORDER BY active DESC, CASE role WHEN 'admin' THEN 0 WHEN 'manager' "
                                "THEN 1 WHEN 'waiter' THEN 2 ELSE 3 END, username").fetchall()
            return self.send_json(200, {"users": [user_view(r, me["id"]) for r in rows], "policy": self.policy()})
        if path == "/api/users" and method == "POST":
            return self.create_user(conn, self.require(conn, "users"), self.read_json(5000))
        m = re.match(r"^/api/users/(\d{1,9})$", path)
        if m and method == "PUT":
            return self.update_user(conn, self.require(conn, "users"), int(m.group(1)), self.read_json(5000))
        m = re.match(r"^/api/users/(\d{1,9})/password$", path)
        if m and method == "POST":
            return self.reset_user_password(conn, self.require(conn, "users"), int(m.group(1)), self.read_json(5000))

        # ----- shared reservations
        if path == "/api/reservations" or path.startswith("/api/reservations/") or path == "/api/booking-settings":
            return self.route_reservations(method, path, query, conn)

        # ----- menu
        if path == "/api/menu" and method == "GET":
            self.require(conn, "menu.read")
            return self.send_json(200, {"menu": read_menu(conn), "revision": store.meta_int(conn, "menu_revision")})
        if path == "/api/menu" and method == "PUT":
            self.require(conn, "menu.write")
            body = self.read_json(1_000_000)
            menu = validate_menu(body.get("menu"), store)
            conn.execute("BEGIN IMMEDIATE")
            try:
                current = store.meta_int(conn, "menu_revision")
                if body.get("revision") != current:
                    conn.execute("ROLLBACK")
                    raise ApiError(409, "conflict", "menu changed on another device",
                                   menu=read_menu(conn), revision=current)
                write_menu(conn, menu)
                revision = store.bump(conn, "menu_revision")
                conn.execute("COMMIT")
            except ApiError:
                raise
            except Exception:
                conn.execute("ROLLBACK")
                raise
            return self.send_json(200, {"menu": read_menu(conn), "revision": revision})
        if path == "/api/media" and method == "POST":
            self.require(conn, "menu.write")
            return self.upload_media(self.read_json(int(MAX_MEDIA_BYTES * 1.4) + 1000))

        # ----- orders (staff + kitchen)
        if path == "/api/orders" and method == "GET":
            self.require(conn, "orders")
            since = (datetime.now(timezone.utc) - timedelta(hours=24)).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            rows = conn.execute("SELECT * FROM orders WHERE status != 'served' OR updated_at >= ? ORDER BY id", (since,)).fetchall()
            return self.send_json(200, {"orders": [order_view(conn, r, staff=True) for r in rows],
                                        "rev": store.meta_int(conn, "order_rev")})
        m = re.match(r"^/api/orders/(\d{1,12})/status$", path)
        if m and method == "POST":
            self.require(conn, "orders")
            return self.change_status(conn, int(m.group(1)), self.read_json(10_000))

        # ----- tables / QR (staff)
        if path == "/api/tables" and method == "GET":
            self.require(conn, "tables")
            rows = conn.execute("SELECT * FROM dining_tables ORDER BY id").fetchall()
            return self.send_json(200, {"tables": [{"id": r["id"], "name": r["name"], "active": bool(r["active"]),
                                                    "url": app.table_url(r["token"]), "tokenCreatedAt": r["token_created_at"]}
                                                   for r in rows], "publicUrl": app.public_url})
        m = re.match(r"^/api/tables/(\d{1,6})/(rotate|active|qr\.svg)$", path)
        if m:
            self.require(conn, "tables")
            table_id, action = int(m.group(1)), m.group(2)
            row = conn.execute("SELECT * FROM dining_tables WHERE id = ?", (table_id,)).fetchone()
            if not row:
                raise ApiError(404, "not-found")
            if action == "qr.svg" and method == "GET":
                return self.send_body(200, qr.to_svg(app.table_url(row["token"])), "image/svg+xml")
            if action == "rotate" and method == "POST":
                token = new_table_token()
                conn.execute("UPDATE dining_tables SET token = ?, token_created_at = ? WHERE id = ?", (token, now_iso(), table_id))
                return self.send_json(200, {"id": table_id, "url": app.table_url(token)})
            if action == "active" and method == "POST":
                body = self.read_json(1000)
                if not isinstance(body.get("active"), bool):
                    raise ApiError(422, "invalid", "active must be true/false")
                conn.execute("UPDATE dining_tables SET active = ? WHERE id = ?", (1 if body["active"] else 0, table_id))
                return self.send_json(200, {"id": table_id, "active": body["active"]})
            raise ApiError(405, "method-not-allowed")

        if path == "/print-qr" and method == "GET":
            user = self.current_user(conn)
            if not user or user["role"] not in PERMISSIONS["tables"]:
                return self.send_body(401, "<p>Մուտք գործեք Ադմին կամ Մենեջեր հաշվով։</p>", "text/html; charset=utf-8")
            return self.print_qr(conn)

        # ----- test support (only with --serve-tests)
        if app.serve_tests and path == "/__test/results" and method == "POST":
            app.test_results[query.get("name", [""])[0]] = self.read_json(200_000)
            return self.send_json(200, {"ok": True})
        if app.serve_tests and path == "/__test/results" and method == "GET":
            return self.send_json(200, {"results": app.test_results.get(query.get("name", [""])[0])})

        raise ApiError(404, "not-found")

    def guest_connection(self):
        return customers.connection(self.app.store.mode, self.client_ip(), self.headers.get("X-Forwarded-Proto"),
                                    self.app.http_guests)

    def customer_cookie(self, value, max_age):
        return "%s=%s; HttpOnly; SameSite=Strict; Path=/; Max-Age=%d%s" % (
            customers.COOKIE, value, max_age, "; Secure" if self.guest_connection() == "https" else "")

    def route_customer(self, method, path, conn):
        customers.require_enabled(conn)  # every customer endpoint passes these two checks first
        if not self.guest_connection():
            raise ApiError(403, "https-required", HTTPS_REQUIRED)
        token_hash = self.cookie_hash(customers.COOKIE)
        if method == "GET" and path == "/api/customer/me":
            row = customers.by_session(conn, token_hash) if token_hash else None
            return self.send_json(200, {"customer": customers.view(row) if row else None})
        if method == "POST" and path == "/api/customer/logout":
            if token_hash:
                customers.close_session(conn, token_hash)
            return self.send_json(200, {"ok": True}, {"Set-Cookie": self.customer_cookie("", 0)})
        if method == "POST" and path == "/api/customer/register":
            return self.customer_register(conn, token_hash)
        if method == "POST" and path == "/api/customer/login":
            return self.customer_login(conn, token_hash)
        raise ApiError(404, "not-found")

    def customer_register(self, conn, old_session):
        app, ip = self.app, self.client_ip()
        clean = customers.clean_registration(self.json_object(self.read_json(5000)))
        if app.register_limiter.blocked(ip):
            raise ApiError(429, "too-many-attempts", "Չափազանց շատ փորձեր։ Փորձեք 10 րոպեից։")
        app.register_limiter.hit(ip)  # taken addresses count too, so emails cannot be probed in bulk
        token = customers.new_token()
        row = customers.register(conn, clean, hash_password(clean["password"]), sha256_hex(token))
        return self.customer_signed_in(conn, 201, row, token, old_session)

    def customer_login(self, conn, old_session):
        app, ip = self.app, self.client_ip()
        body = self.json_object(self.read_json(5000))
        email, password = body.get("email"), body.get("password")
        if not isinstance(email, str) or not isinstance(password, str) or len(email) > 254 or len(password) > 200 \
                or not reservations.storable(email + password):
            raise ApiError(422, "invalid", "Մուտքագրեք էլ․ հասցեն և գաղտնաբառը։")
        email = email.strip().lower()
        if app.customer_ip_limiter.blocked(ip) or app.customer_limiter.blocked(email):
            raise ApiError(429, "too-many-attempts", "Չափազանց շատ անհաջող փորձեր։ Փորձեք 10 րոպեից։")
        app.customer_limiter.hit(email)  # counted before the slow check, so parallel guesses are limited too
        row = customers.by_email(conn, email)
        if not verify_password(password, row["pw_hash"] if row else None):
            app.customer_ip_limiter.hit(ip)
            raise ApiError(401, "bad-credentials", "Սխալ էլ․ հասցե կամ գաղտնաբառ։")
        # Only this account's counter: anyone can register, so signing in must not clear the device's failures
        app.customer_limiter.reset(email)
        token = customers.new_token()
        with reservations.write(conn):
            customers.open_session(conn, row["id"], sha256_hex(token))
        return self.customer_signed_in(conn, 200, row, token, old_session)

    def customer_signed_in(self, conn, status, row, token, old_session):
        if old_session:
            customers.close_session(conn, old_session)
        return self.send_json(status, {"customer": customers.view(row)},
                              {"Set-Cookie": self.customer_cookie(token, customers.SESSION_HOURS * 3600)})

    def route_reservations(self, method, path, query, conn):
        if path == "/api/booking-settings" and method == "PUT":
            self.require(conn, "reservations.manage")
            return self.send_json(200, reservations.save_settings(conn, self.json_object(self.read_json(500_000))))
        if path == "/api/reservations/import" and method == "POST":
            return self.import_reservations(conn, self.require(conn, "reservations.manage"))
        user = self.require(conn, "reservations")
        if path == "/api/reservations" and method == "GET":
            since, settings = (int(v) if re.match(r"^[0-9]{1,15}$", v) else None
                               for v in (query.get("since", [""])[0], query.get("settings", [""])[0]))
            return self.send_json(200, reservations.changes(conn, since, settings))
        if path == "/api/reservations" and method == "POST":
            body = self.json_object(self.read_json(20_000))
            return self.send_json(*reservations.create(conn, user["id"], self.headers.get("Idempotency-Key"), body))
        m = re.match(r"^/api/reservations/([A-Za-z0-9_-]{1,60})(/status)?$", path)
        if m and method == ("POST" if m.group(2) else "PUT"):
            action = reservations.change_status if m.group(2) else reservations.update
            return self.send_json(200, action(conn, user["id"], m.group(1), self.json_object(self.read_json(20_000))))
        raise ApiError(404, "not-found")

    def import_reservations(self, conn, user):
        body = self.json_object(self.read_json(12_000_000))
        apply = body.get("dryRun") is False  # anything else is a preview that writes nothing
        if not apply:
            return self.send_json(200, reservations.import_legacy(conn, user["id"], body, False))
        self.app.store.backup(conn, "before-import")
        with reservations.write(conn):
            result = reservations.import_legacy(conn, user["id"], body, True)
        return self.send_json(200, result)

    def session_cookie(self, value, max_age):
        return "%s=%s; HttpOnly; SameSite=Strict; Path=/; Max-Age=%d" % (SESSION_COOKIE, value, max_age)

    def login(self, conn):
        app = self.app
        body = self.read_json(5000)
        username, password = body.get("username"), body.get("password")
        if not isinstance(username, str) or not isinstance(password, str) or len(username) > 60 or len(password) > 200:
            raise ApiError(422, "invalid")
        row = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
        ip_key = "ip:" + self.client_ip()
        # The account lockout is tied to the current password hash, so `reset-password` lifts it
        # immediately (the CLI runs in another process and cannot clear this in-memory counter).
        user_key = "user:" + username.lower() + ":" + (sha256_hex(row["pw_hash"])[:16] if row else "-")
        if app.ip_limiter.blocked(ip_key) or app.login_limiter.blocked(user_key):
            raise ApiError(429, "too-many-attempts", "Too many failed logins. Try again in 10 minutes.")
        valid = verify_password(password, row["pw_hash"] if row else None)
        if not valid or not row["active"]:  # deactivated accounts get the same answer as a wrong password
            app.ip_limiter.hit(ip_key)
            app.login_limiter.hit(user_key)
            raise ApiError(401, "bad-credentials", "Wrong user name or password.")
        app.login_limiter.reset(user_key)
        app.ip_limiter.reset(ip_key)
        token = secrets.token_urlsafe(32)
        conn.execute("DELETE FROM sessions WHERE expires_at < ?", (time.time(),))
        conn.execute("INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)",
                     (sha256_hex(token), row["id"], time.time(), time.time() + SESSION_HOURS * 3600))
        conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (now_iso(), row["id"]))
        return self.send_json(200, self.session_payload(dict(row)),
                              {"Set-Cookie": self.session_cookie(token, SESSION_HOURS * 3600)})

    # ---- users (Admin)
    def policy(self):
        mode = self.app.store.mode
        low, high = RELAXED_MODES.get(mode, (STRONG_PASSWORD_MIN, STRONG_PASSWORD_MAX))
        return {"mode": mode, "testMode": mode == "test", "minLength": low, "maxLength": high,
                "kinds": 0 if mode in RELAXED_MODES else 3}

    def session_payload(self, user):
        return {"user": {"id": user["id"], "username": user["username"], "displayName": user["display_name"],
                         "role": user["role"],
                         "permissions": sorted(p for p, roles in PERMISSIONS.items() if user["role"] in roles)},
                "testMode": self.app.store.test_mode, "dataMode": self.app.store.mode}

    def clean_username(self, value):
        if not isinstance(value, str) or not USERNAME_RE.match(value.strip().lower()):
            raise ApiError(422, "invalid-username", "Օգտանունը՝ 3–32 նիշ․ լատինատառեր, թվեր, «.», «_» կամ «-»։")
        return value.strip().lower()

    @staticmethod
    def json_object(body):
        if not isinstance(body, dict):
            raise ApiError(422, "invalid", "JSON object expected")
        return body

    def create_user(self, conn, me, body):
        body = self.json_object(body)
        username = self.clean_username(body.get("username"))
        display = clean_display_name(body.get("displayName"), username)
        role = body.get("role")
        if role not in ROLES:
            raise ApiError(422, "invalid-role", "Ընտրեք դերը։")
        problem = password_problem(body.get("password"), username, self.app.store.mode)
        if problem:
            raise ApiError(422, "weak-password", problem)
        stamp = now_iso()
        try:
            cur = conn.execute("INSERT INTO users(username, display_name, role, pw_hash, active, created_at, updated_at, "
                               "pw_changed_at) VALUES (?,?,?,?,1,?,?,?)",
                               (username, display, role, hash_password(body["password"]), stamp, stamp, stamp))
        except sqlite3.IntegrityError:
            raise ApiError(409, "username-taken", "«%s» օգտանունն արդեն զբաղված է։" % username)
        row = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
        return self.send_json(201, {"user": user_view(row, me["id"])})

    def update_user(self, conn, me, user_id, body):
        body = self.json_object(body)
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            if not row:
                raise ApiError(404, "not-found", "Օգտատերը չի գտնվել։")
            username = self.clean_username(body["username"]) if "username" in body else row["username"]
            display = clean_display_name(body["displayName"], username) if "displayName" in body else row["display_name"]
            role = body.get("role", row["role"])
            if role not in ROLES:
                raise ApiError(422, "invalid-role", "Ընտրեք դերը։")
            active = body.get("active", bool(row["active"]))
            if not isinstance(active, bool):
                raise ApiError(422, "invalid", "active must be true/false")
            if user_id == me["id"] and (role != row["role"] or not active):
                raise ApiError(422, "self-lockout", "Դուք չեք կարող փոխել ձեր դերը կամ անջատել ձեր հաշիվը։")
            if row["role"] == "admin" and row["active"] and (role != "admin" or not active):
                others = conn.execute("SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = 1 AND id != ?",
                                      (user_id,)).fetchone()[0]
                if others == 0:
                    raise ApiError(409, "last-admin", "Պետք է մնա առնվազն մեկ ակտիվ Ադմին։")
            try:
                conn.execute("UPDATE users SET username = ?, display_name = ?, role = ?, active = ?, updated_at = ? "
                             "WHERE id = ?", (username, display, role, 1 if active else 0, now_iso(), user_id))
            except sqlite3.IntegrityError:
                raise ApiError(409, "username-taken", "«%s» օգտանունն արդեն զբաղված է։" % username)
            revoked = 0
            if role != row["role"] or not active:  # new rights or no access: sign out everywhere
                revoked = conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,)).rowcount
            conn.execute("COMMIT")
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return self.send_json(200, {"user": user_view(row, me["id"]), "revokedSessions": revoked})

    def reset_user_password(self, conn, me, user_id, body):
        body = self.json_object(body)
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            raise ApiError(404, "not-found", "Օգտատերը չի գտնվել։")
        problem = password_problem(body.get("password"), row["username"], self.app.store.mode)
        if problem:
            raise ApiError(422, "weak-password", problem)
        stamp = now_iso()
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("UPDATE users SET pw_hash = ?, pw_changed_at = ?, updated_at = ? WHERE id = ?",
                     (hash_password(body["password"]), stamp, stamp, user_id))
        # every session of that account ends; an Admin changing their own password keeps only this session
        keep = me["token_hash"] if user_id == me["id"] else ""
        revoked = conn.execute("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?", (user_id, keep)).rowcount
        conn.execute("COMMIT")
        return self.send_json(200, {"ok": True, "revokedSessions": revoked})

    def upload_media(self, body):
        data_url = body.get("dataUrl")
        m = re.match(r"^data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$", data_url or "")
        if not m:
            raise ApiError(422, "invalid-image", "JPEG, PNG or WebP data URL expected")
        try:
            raw = base64.b64decode(m.group(2), validate=True)
        except ValueError:
            raise ApiError(422, "invalid-image")
        if len(raw) > MAX_MEDIA_BYTES:
            raise ApiError(413, "too-large")
        if raw[:3] == b"\xff\xd8\xff":
            ext = "jpg"
        elif raw[:8] == b"\x89PNG\r\n\x1a\n":
            ext = "png"
        elif raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
            ext = "webp"
        else:
            raise ApiError(422, "invalid-image", "file content is not an image")
        name = "%s.%s" % (hashlib.sha256(raw).hexdigest(), ext)
        target = os.path.join(self.app.store.media_dir, name)
        if not os.path.exists(target):
            tmp = target + ".%s.tmp" % secrets.token_hex(4)
            with open(tmp, "wb") as f:
                f.write(raw)
            os.replace(tmp, target)
        return self.send_json(201, {"path": "media/" + name})

    def create_order(self, conn):
        store = self.app.store
        key = self.headers.get("Idempotency-Key") or ""
        if not IDEMPOTENCY_RE.match(key):
            raise ApiError(400, "idempotency-key-required", "Idempotency-Key header (16-80 url-safe chars) is required")
        request = clean_order_request(self.read_json(50_000))
        request_hash = hashlib.sha256(json.dumps(request, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
        table = self.table_from_token(conn)
        conn.execute("BEGIN IMMEDIATE")  # one writer at a time: numbering + idempotency are atomic
        try:
            table = conn.execute("SELECT * FROM dining_tables WHERE id = ? AND active = 1 AND token = ?",
                                 (table["id"], table["token"])).fetchone()
            if not table:
                raise ApiError(403, "invalid-table-token", "This table QR code is not valid any more.")
            previous = conn.execute("SELECT * FROM idempotency WHERE table_id = ? AND key = ?", (table["id"], key)).fetchone()
            if previous:
                if previous["request_hash"] != request_hash:
                    raise ApiError(409, "idempotency-mismatch", "this key was already used for a different order")
                row = conn.execute("SELECT * FROM orders WHERE id = ?", (previous["order_id"],)).fetchone()
                conn.execute("COMMIT")
                return self.send_json(200, {"order": order_view(conn, row, staff=False), "replayed": True})
            lines, unavailable, total = [], [], 0
            for line in request["items"]:
                item = conn.execute("SELECT * FROM items WHERE id = ?", (line["itemId"],)).fetchone()
                if not item:
                    raise ApiError(422, "unknown-item", "unknown dish: %s" % line["itemId"])
                if not item["available"]:
                    unavailable.append(item["name"])
                    continue
                lines.append((item, line))
                total += item["price"] * line["qty"]
            if unavailable:
                raise ApiError(409, "unavailable", "Some dishes are no longer available.", items=unavailable)
            number = conn.execute("SELECT COALESCE(MAX(number), 0) + 1 FROM orders").fetchone()[0]
            stamp = now_iso()
            rev = store.bump(conn, "order_rev")
            cur = conn.execute("INSERT INTO orders(number, tracking, table_id, table_name, note, total, status, created_at, "
                               "updated_at, rev) VALUES (?,?,?,?,?,?, 'new', ?,?,?)",
                               (number, secrets.token_urlsafe(16), table["id"], table["name"], request["note"], total,
                                stamp, stamp, rev))
            order_id = cur.lastrowid
            for pos, (item, line) in enumerate(lines, 1):
                conn.execute("INSERT INTO order_items(order_id, line, item_id, name, price, qty, note) VALUES (?,?,?,?,?,?,?)",
                             (order_id, pos, item["id"], item["name"], item["price"], line["qty"], line["note"]))
            conn.execute("INSERT INTO idempotency(table_id, key, request_hash, order_id, created_at) VALUES (?,?,?,?,?)",
                         (table["id"], key, request_hash, order_id, stamp))
            conn.execute("COMMIT")
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        return self.send_json(201, {"order": order_view(conn, row, staff=False), "replayed": False})

    def change_status(self, conn, order_id, body):
        store = self.app.store
        source, target = body.get("from"), body.get("to")
        if source not in ORDER_STATUSES or target not in ORDER_STATUSES:
            raise ApiError(422, "invalid-status")
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
            if not row:
                raise ApiError(404, "not-found")
            if row["status"] != source:  # another device moved it first
                conn.execute("ROLLBACK")
                raise ApiError(409, "conflict", "order status changed on another device",
                               order=order_view(conn, row, staff=True))
            if abs(ORDER_STATUSES.index(target) - ORDER_STATUSES.index(source)) != 1:
                raise ApiError(422, "invalid-transition", "status moves one step at a time")
            rev = store.bump(conn, "order_rev")
            conn.execute("UPDATE orders SET status = ?, updated_at = ?, rev = ? WHERE id = ?", (target, now_iso(), rev, order_id))
            conn.execute("COMMIT")
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        return self.send_json(200, {"order": order_view(conn, row, staff=True)})

    def print_qr(self, conn):
        menu = read_menu(conn)
        cards = []
        for r in conn.execute("SELECT * FROM dining_tables WHERE active = 1 ORDER BY id"):
            url = self.app.table_url(r["token"])
            cards.append('<figure>%s<figcaption><strong>%s</strong><span>Սկանավորեք՝ մենյուն բացելու և պատվիրելու համար</span>'
                         '</figcaption></figure>' % (qr.to_svg(url), html_escape(r["name"])))
        page = ("<!DOCTYPE html><html lang='hy'><head><meta charset='utf-8'><title>QR — %s</title><style>"
                "body{font-family:'Noto Sans Armenian',system-ui,sans-serif;margin:24px;color:#111}"
                "h1{font-family:Georgia,serif;font-weight:500}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:18px}"
                "figure{margin:0;padding:16px;border:1px solid #C5A46D;border-radius:12px;text-align:center;break-inside:avoid}"
                "figure svg{width:180px;height:180px}figcaption{display:flex;flex-direction:column;gap:4px;font-size:13px}"
                "figcaption strong{font-size:18px}p{color:#6F675B;font-size:13px}@media print{p{display:none}}</style></head>"
                "<body><h1>%s · սեղանների QR կոդեր</h1><p>Տպեք այս էջը։ Կոդի թարմացումից (Կարգավորումներ → «Նոր կոդ») հետո "
                "հին քարտերն այլևս չեն աշխատի։</p><main>%s</main></body></html>") % (
            html_escape(menu["restaurant"]["name"]), html_escape(menu["restaurant"]["name"]), "".join(cards))
        return self.send_body(200, page, "text/html; charset=utf-8", {"Content-Security-Policy":
                              "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'"})


def user_view(row, me_id):
    return {"id": row["id"], "username": row["username"], "displayName": row["display_name"], "role": row["role"],
            "active": bool(row["active"]), "createdAt": row["created_at"], "updatedAt": row["updated_at"],
            "pwChangedAt": row["pw_changed_at"], "lastLoginAt": row["last_login_at"], "self": row["id"] == me_id}


def clean_display_name(value, username):
    if value is None:
        value = ""
    if not isinstance(value, str) or len(value.strip()) > 60 or any(ord(c) < 32 for c in value):
        raise ApiError(422, "invalid-name", "Անունը՝ առավելագույնը 60 նիշ։")
    return value.strip() or username


def html_escape(text):
    return (str(text).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;").replace("'", "&#39;"))


class LanHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128  # the default (5) drops connections when several devices load the page at once


def make_server(store, host, port, public_url, serve_tests=False, extra_hosts=(), http_guests=False):
    app = App(store, public_url, serve_tests, extra_hosts, http_guests)
    handler = type("BoundHandler", (Handler,), {"app": app})
    httpd = LanHTTPServer((host, port), handler)
    return httpd, app


# ---------------------------------------------------------------- CLI

def read_password(args, prompt="New password", store=None):
    if getattr(args, "generate", False):
        limit = RELAXED_MODES.get(store.mode if store else "internet")
        return generate_password(min(16, limit[1]) if limit else 16), True
    if getattr(args, "password_stdin", False):
        return sys.stdin.readline().rstrip("\r\n"), False
    first = getpass.getpass("%s (not shown while typing): " % prompt)
    if first != getpass.getpass("Repeat the password: "):
        raise SystemExit("Passwords do not match. Nothing was changed.")
    return first, False


def cli_username(value):
    name = (value or "").strip().lower()
    if not USERNAME_RE.match(name):
        raise SystemExit("User name: 3-32 characters - latin letters, digits, '.', '_' or '-'.")
    return name


def cmd_add_user(store, args, reset=False):
    store.init(args.mode)
    conn = store.connect()
    try:
        if reset:
            row = conn.execute("SELECT * FROM users WHERE username = ?", (args.username.strip(),)).fetchone()
            if not row:
                raise SystemExit("No such user: %s" % args.username)
            username = row["username"]
        else:
            username = cli_username(args.username)
            if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
                raise SystemExit("User already exists: %s" % username)
        password, generated = read_password(args, store=store)
        problem = password_problem(password, username, store.mode)
        if problem:
            raise SystemExit(problem + " Nothing was changed.")
        stamp = now_iso()
        if reset:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("UPDATE users SET pw_hash = ?, pw_changed_at = ?, updated_at = ? WHERE id = ?",
                         (hash_password(password), stamp, stamp, row["id"]))
            revoked = conn.execute("DELETE FROM sessions WHERE user_id = ?", (row["id"],)).rowcount
            conn.execute("COMMIT")
            print("Password reset for user '%s'. Signed out sessions: %d." % (username, revoked))
        else:
            try:
                conn.execute("INSERT INTO users(username, display_name, role, pw_hash, active, created_at, updated_at, "
                             "pw_changed_at) VALUES (?,?,?,?,1,?,?,?)",
                             (username, args.display_name or username, args.role, hash_password(password), stamp, stamp, stamp))
            except sqlite3.IntegrityError:
                raise SystemExit("User already exists: %s" % username)
            print("Created %s user '%s'." % (args.role, username))
    finally:
        conn.close()
    if generated:
        print("Generated password (shown once): %s" % password)


def cmd_setup_admin(store, args):
    """One-time owner setup: creates the first Admin. Refused once an active Admin exists."""
    store.init(args.mode)
    conn = store.connect()
    try:
        def admins():
            return conn.execute("SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = 1").fetchone()[0]
        if admins():
            raise SystemExit("An Admin account already exists - setup-admin runs only once.\n"
                             "Manage accounts on the «Օգտատերեր» page, or use: reset-password NAME")
        username = cli_username(args.username)
        if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
            raise SystemExit("User name '%s' is already taken (existing account). Choose another name." % username)
        if store.mode in RELAXED_MODES:
            rule = "%s MODE: any %d-%d characters." % ((MODE_NAMES[store.mode].split("-")[0],) + RELAXED_MODES[store.mode])
        else:
            rule = "Password: at least %d characters with 3 of: lowercase, UPPERCASE, digit, symbol." % STRONG_PASSWORD_MIN
        print("Owner Admin setup for '%s'. %s" % (username, rule))
        password, _ = read_password(args, "Admin password")
        problem = password_problem(password, username, store.mode)
        if problem:
            raise SystemExit(problem + " Nothing was changed.")
        stamp = now_iso()
        conn.execute("BEGIN IMMEDIATE")
        try:
            if admins():  # re-check inside the write lock (two setups at the same time)
                raise SystemExit("An Admin account already exists - setup-admin runs only once.")
            conn.execute("INSERT INTO users(username, display_name, role, pw_hash, active, created_at, updated_at, "
                         "pw_changed_at) VALUES (?,?, 'admin', ?,1,?,?,?)",
                         (username, args.display_name or username, hash_password(password), stamp, stamp, stamp))
            conn.execute("INSERT OR REPLACE INTO meta VALUES ('admin_setup_at', ?)", (stamp,))
            conn.execute("COMMIT")
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
    finally:
        conn.close()
    print("Owner Admin '%s' created. Sign in on the staff page and open «Օգտատերեր» to add the team." % username)


def cmd_serve(store, args):
    if args.allow_http_guests and args.mode != "test":
        raise SystemExit("--allow-http-guests is only for local tests with made-up data: add --test-mode and a separate "
                         "--data folder. Real guest accounts need HTTPS.")
    if args.mode in ISOLATED_MODES:
        if args.host == "0.0.0.0" and args.host_default:
            args.host = "127.0.0.1"  # test/demo default: this computer only
        if args.host not in ("127.0.0.1", "localhost", "::1"):
            raise SystemExit("%s mode is isolated: it serves only this computer (--host 127.0.0.1)." %
                             ("Demo" if args.mode == "demo" else "Test"))
        args.host = "127.0.0.1" if args.host == "localhost" else args.host
    store.init(args.mode)
    ips = lan_addresses()
    if args.public_url:
        public_url = args.public_url
    elif args.host in ("127.0.0.1", "localhost"):
        public_url = "http://127.0.0.1:%d" % args.port
    else:
        public_url = "http://%s:%d" % (ips[0] if ips else "127.0.0.1", args.port)
    httpd, app = make_server(store, args.host, args.port, public_url, args.serve_tests, args.allow_host or (),
                             args.allow_http_guests)
    port = httpd.server_address[1]
    if args.port == 0:  # tests: random port
        app.public_url = public_url.rsplit(":", 1)[0] + ":%d" % port
    print("TableBook LAN pilot - data: %s" % store.data_dir)
    print("  Staff / kitchen (this PC):  http://127.0.0.1:%d/index.html" % port)
    if args.host not in ("127.0.0.1", "localhost", "::1"):
        for ip in ips:
            print("  Staff on the LAN:           http://%s:%d/index.html" % (ip, port))
    print("  Guest phones: scan the table QR codes (Settings > QR codes, or http://127.0.0.1:%d/print-qr)" % port)
    if args.host in ("127.0.0.1", "localhost"):
        print("  NOTE: bound to localhost only - phones cannot connect. Use --host 0.0.0.0 for the LAN.")
    conn = store.connect()
    try:
        has_admin = conn.execute("SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = 1").fetchone()[0]
    finally:
        conn.close()
    if store.mode == "test":
        print("  TEST MODE (isolated): localhost only, separate data folder, short test passwords allowed.")
        if args.allow_http_guests:
            print("  GUEST ACCOUNTS WITHOUT HTTPS: made-up data only. An Admin still has to turn them on.")
    if store.mode == "demo":
        print("  DEMO MODE (local only): separate demo data, any 1-%d character passwords. Not for real use." %
              DEMO_PASSWORD_MAX)
    if store.mode == "real":
        print("  LAN MODE: any %d-%d character passwords; LAN clients only, proxied requests refused." %
              RELAXED_MODES["real"])
    if store.mode == "internet":
        print("  INTERNET MODE: strong password policy (%d+ characters, 3 kinds)." % STRONG_PASSWORD_MIN)
    if not has_admin:
        prefix = ""
        if store.mode != "real":
            prefix = "--%s-mode " % store.mode
            prefix = "--internet " if store.mode == "internet" else prefix
            if store.mode == "internet" or \
                    os.path.normcase(store.data_dir) != os.path.normcase(os.path.abspath(DEFAULT_DEMO_DATA)):
                prefix += "--data \"%s\" " % store.data_dir
        print("  No Admin account yet. Run once (in another window):")
        print("    python server\\tablebook_server.py %ssetup-admin <name>" % prefix)
    print("READY port=%d" % port, flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        httpd.server_close()


def cmd_tables(store, args, rotate=False):
    store.init(args.mode)
    conn = store.connect()
    try:
        if rotate:
            for r in conn.execute("SELECT id FROM dining_tables").fetchall():
                conn.execute("UPDATE dining_tables SET token = ?, token_created_at = ? WHERE id = ?",
                             (new_table_token(), now_iso(), r["id"]))
            print("All table QR tokens rotated. Old QR cards no longer work.")
        base = args.public_url or "http://%s:%d" % ((lan_addresses() or ["127.0.0.1"])[0], args.port)
        for r in conn.execute("SELECT * FROM dining_tables ORDER BY id"):
            print("%-10s %-8s %s/menu.html?t=%s" % (r["name"], "active" if r["active"] else "off", base.rstrip("/"), r["token"]))
    finally:
        conn.close()


def main(argv=None):
    # Windows consoles/redirects may use a legacy code page (e.g. cp1251): print UTF-8, never crash on output
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    try:  # --password-stdin: read UTF-8 (Armenian passwords), never the legacy code page
        sys.stdin.reconfigure(encoding="utf-8", errors="strict")
    except (AttributeError, ValueError):
        pass
    parser = argparse.ArgumentParser(description="TableBook LAN pilot server (stdlib + SQLite)")
    parser.add_argument("--data", default=None,
                        help="data folder for tablebook.db and uploaded images (default: server/data)")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--test-mode", action="store_true",
                       help="isolated test mode: needs its own new --data folder, serves localhost only, "
                            "allows 1-20 character test passwords")
    modes.add_argument("--demo-mode", action="store_true",
                       help="explicit local demo: separate demo data (default server/demo-data), serves localhost "
                            "only, any 1-12 character passwords for every role. Never use for real service")
    modes.add_argument("--internet", action="store_true",
                       help="internet deployment: its own new --data folder and the strong password policy "
                            "(12+ characters, 3 kinds). The main LAN mode allows 4-12 character passwords")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("serve", help="run the server")
    p.add_argument("--host", default=None, help="bind address (default 0.0.0.0 = this LAN; 127.0.0.1 in test/demo mode)")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--public-url", help="base URL printed in QR codes, e.g. http://192.168.1.20:8000")
    p.add_argument("--allow-host", action="append", help="extra Host header name to accept (e.g. a local DNS name)")
    p.add_argument("--allow-http-guests", action="store_true",
                   help="only with --test-mode: guest accounts over plain HTTP, for local tests with made-up data")
    p.add_argument("--serve-tests", action="store_true", help=argparse.SUPPRESS)

    p = sub.add_parser("setup-admin", help="one-time: create the owner's Admin account")
    p.add_argument("username")
    p.add_argument("--display-name")
    p.add_argument("--password-stdin", action="store_true", help="read the password from standard input")

    for name, help_text in (("add-user", "create a manager, waiter or kitchen account"),
                            ("reset-password", "set a new password (signs the user out everywhere)")):
        p = sub.add_parser(name, help=help_text)
        p.add_argument("username")
        if name == "add-user":
            p.add_argument("--role", choices=["manager", "waiter", "kitchen"], required=True,
                           help="Admin accounts: setup-admin (first) or the «Օգտատերեր» page")
            p.add_argument("--display-name")
        g = p.add_mutually_exclusive_group()
        g.add_argument("--password-stdin", action="store_true", help="read the password from standard input")
        g.add_argument("--generate", action="store_true", help="generate a random password and print it once")

    for name in ("tables", "rotate-tokens"):
        p = sub.add_parser(name, help="print table QR links" if name == "tables" else "issue new tokens for all tables")
        p.add_argument("--port", type=int, default=8000)
        p.add_argument("--public-url")

    args = parser.parse_args(argv)
    args.mode = "demo" if args.demo_mode else "test" if args.test_mode else "internet" if args.internet else "real"
    if args.command == "serve":
        args.host_default = args.host is None
        args.host = args.host or "0.0.0.0"
    if args.mode == "demo":
        data = args.data or DEFAULT_DEMO_DATA  # never the real data folder or TABLEBOOK_DATA
    else:
        data = args.data or os.environ.get("TABLEBOOK_DATA") or DEFAULT_DATA
    real_dirs = {os.path.normcase(os.path.abspath(p)) for p in (DEFAULT_DATA, os.environ.get("TABLEBOOK_DATA") or DEFAULT_DATA)}
    if args.mode == "test" and (not args.data or os.path.normcase(os.path.abspath(data)) in real_dirs):
        raise SystemExit("Test mode is isolated: give it its own new folder, e.g. --test-mode --data %TEMP%\\tablebook-test")
    if args.mode == "internet" and os.path.normcase(os.path.abspath(data)) == os.path.normcase(
            os.path.abspath(DEFAULT_DATA)):
        raise SystemExit("Internet mode keeps its own data (strong passwords): give it its own new --data folder.")
    if args.mode == "demo" and os.path.normcase(os.path.abspath(data)) in real_dirs:
        raise SystemExit("Demo mode keeps its own data: do not point it at the real data folder "
                         "(default demo folder: server\\demo-data).")
    store = Store(data)
    if args.command == "serve":
        cmd_serve(store, args)
    elif args.command == "setup-admin":
        cmd_setup_admin(store, args)
    elif args.command == "add-user":
        cmd_add_user(store, args)
    elif args.command == "reset-password":
        cmd_add_user(store, args, reset=True)
    elif args.command == "tables":
        cmd_tables(store, args)
    elif args.command == "rotate-tokens":
        cmd_tables(store, args, rotate=True)


if __name__ == "__main__":
    main()
