"""Guest (customer) accounts for the TableBook LAN server.

Customers are not staff: they have their own tables, their own cookie and their own rate limits. Nothing here reads
or writes `users` / `sessions`, and no staff route reads the customer cookie, so a customer session can never open a
staff API. Passwords use the same PBKDF2 hashing as staff accounts; only hashes of session tokens are stored.

The whole feature is OFF until an Admin turns it on (meta.guest_accounts), and it needs HTTPS: see connection().
"""
import re
import secrets
import sqlite3
import time

from reservations import ApiError, now_iso, storable, write

COOKIE = "tb_customer"
SESSION_HOURS = 12
SETTING = "guest_accounts"  # meta key; missing = OFF
PASSWORD_MIN, PASSWORD_MAX = 8, 128
NAME_MAX = 50
EMAIL_RE = re.compile(r"[a-z0-9_%+-]+(\.[a-z0-9_%+-]+)*@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}")
PHONE_RE = re.compile(r"\+?[0-9 ().-]+")
FIELDS = ("firstName", "lastName", "email", "phone", "password")

SCHEMA = """
CREATE TABLE IF NOT EXISTS customers(
  id INTEGER PRIMARY KEY, first_name TEXT NOT NULL, last_name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL COLLATE NOCASE, phone TEXT NOT NULL, pw_hash TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS customer_sessions(
  token_hash TEXT PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  created_at REAL NOT NULL, expires_at REAL NOT NULL);
"""


def connection(mode, client_ip, forwarded_proto, http_test):
    """"https", "http-test" or None (guest accounts refused).

    The server itself speaks HTTP, so HTTPS means an --internet server behind an HTTPS proxy on the same computer.
    The header is believed only from there: any other device could simply write it itself."""
    if mode == "internet" and forwarded_proto == "https" and client_ip in ("127.0.0.1", "::1"):
        return "https"
    return "http-test" if http_test and mode == "test" else None


def enabled(conn):
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (SETTING,)).fetchone()
    return bool(row) and row["value"] == "1"


def require_enabled(conn):
    if not enabled(conn):
        raise ApiError(403, "guest-accounts-off", "Հյուրերի հաշիվներն անջատված են։")


def set_enabled(conn, on):
    """Returns how many guest sessions were closed. Accounts are kept; every change starts without old sessions."""
    with write(conn):
        if enabled(conn) == on:
            return 0
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)", (SETTING, "1" if on else "0"))
        return conn.execute("DELETE FROM customer_sessions").rowcount


def clean_registration(body):
    """Validated, normalized fields. Raises ApiError(422) with one Armenian message per wrong field."""
    values = {f: body.get(f) for f in FIELDS}
    errors, clean = {}, {}
    for field, label in (("firstName", "Անունը"), ("lastName", "Ազգանունը")):
        value = values[field].strip() if isinstance(values[field], str) else ""
        if not value:
            errors[field] = "%s պարտադիր է։" % label
        elif len(value) > NAME_MAX or not value.isprintable() or not any(c.isalpha() for c in value):
            errors[field] = "%s պետք է պարունակի տառ և լինի առավելագույնը %d նիշ։" % (label, NAME_MAX)
        clean[field] = value
    email = values["email"].strip().lower() if isinstance(values["email"], str) else ""
    if len(email) > 254 or len(email.split("@")[0]) > 64 or not EMAIL_RE.fullmatch(email):
        errors["email"] = "Մուտքագրեք ճիշտ էլ․ հասցե, օր.՝ name@example.com։"
    clean["email"] = email
    phone = values["phone"].strip() if isinstance(values["phone"], str) else ""
    digits = re.sub(r"[^0-9]", "", phone)
    if len(phone) > 40 or not PHONE_RE.fullmatch(phone) or not 8 <= len(digits) <= 15:
        errors["phone"] = "Հեռախոսահամարը պետք է ունենա 8–15 թվանշան։"
    clean["phone"] = ("+" if phone.startswith("+") else "") + digits
    password = values["password"]
    if not isinstance(password, str) or not PASSWORD_MIN <= len(password) <= PASSWORD_MAX:
        errors["password"] = "Գաղտնաբառը պետք է լինի %d–%d նիշ։" % (PASSWORD_MIN, PASSWORD_MAX)
    elif not storable(password) or any(ord(c) < 32 or ord(c) == 127 for c in password):
        errors["password"] = "Գաղտնաբառը պարունակում է անթույլատրելի նշան։"
    clean["password"] = password
    if errors:
        raise ApiError(422, "invalid-registration", "Ստուգեք նշված դաշտերը։", fields=errors)
    return clean


def view(row):
    return {"firstName": row["first_name"], "lastName": row["last_name"], "email": row["email"], "phone": row["phone"]}


def open_session(conn, customer_id, token_hash):
    """Inside a write transaction. The caller sends the token itself only in the HttpOnly cookie."""
    require_enabled(conn)  # again inside the transaction: an Admin may have switched it off during the password check
    now = time.time()
    conn.execute("DELETE FROM customer_sessions WHERE expires_at < ?", (now,))
    conn.execute("INSERT INTO customer_sessions(token_hash, customer_id, created_at, expires_at) VALUES (?,?,?,?)",
                 (token_hash, customer_id, now, now + SESSION_HOURS * 3600))


def register(conn, clean, pw_hash, token_hash):
    try:
        with write(conn):  # account and session together; the UNIQUE column decides between simultaneous requests
            cur = conn.execute("INSERT INTO customers(first_name, last_name, email, phone, pw_hash, created_at) "
                               "VALUES (?,?,?,?,?,?)", (clean["firstName"], clean["lastName"], clean["email"],
                                                        clean["phone"], pw_hash, now_iso()))
            open_session(conn, cur.lastrowid, token_hash)
    except sqlite3.IntegrityError:
        message = "Այս էլ․ հասցեով հաշիվ արդեն կա։ Մուտք գործեք։"
        raise ApiError(409, "email-taken", message, fields={"email": message})
    return conn.execute("SELECT * FROM customers WHERE id = ?", (cur.lastrowid,)).fetchone()


def by_email(conn, email):
    return conn.execute("SELECT * FROM customers WHERE email = ?", (email,)).fetchone()


def by_session(conn, token_hash):
    return conn.execute("SELECT c.* FROM customer_sessions s JOIN customers c ON c.id = s.customer_id "
                        "WHERE s.token_hash = ? AND s.expires_at > ?", (token_hash, time.time())).fetchone()


def close_session(conn, token_hash):
    conn.execute("DELETE FROM customer_sessions WHERE token_hash = ?", (token_hash,))


def new_token():
    return secrets.token_urlsafe(32)
