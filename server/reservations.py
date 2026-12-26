"""Shared reservations for the TableBook LAN server: rules, storage and the legacy import.

The rules mirror core.js (opening hours with overnight shifts, capacity, overlaps, no-show); the server is the
authority. Every write runs inside BEGIN IMMEDIATE: SQLite allows one writer at a time, so the overlap check and
the insert/update are one atomic step and two requests for the same table and time can never both succeed.
"""
import hashlib
import json
import re
import secrets
import sqlite3
from datetime import date as Date, datetime, timezone

DAY = 24 * 60
EPOCH = Date(1970, 1, 1).toordinal()
STATUSES = ("reserved", "seated", "completed", "cancelled", "noshow")
ACTIVE = ("reserved", "seated")
WEEKDAYS = ["Կիրակի", "Երկուշաբթի", "Երեքշաբթի", "Չորեքշաբթի", "Հինգշաբթի", "Ուրբաթ", "Շաբաթ"]
TIME_RE = re.compile(r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
DATE_RE = re.compile(r"^20[0-9]{2}-[0-9]{2}-[0-9]{2}$")
STAMP_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{5,16}(Z|[+-][0-9]{2}:[0-9]{2})$")
PHONE_RE = re.compile(r"^(\+374|0)[0-9]{8}$")
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,60}$")
KEY_RE = re.compile(r"^[A-Za-z0-9_-]{16,80}$")
MAX_SEATS = 20
MAX_IMPORT = 20_000
# Sample bookings that script.js created on the first visit: never real guests, so not preselected for import
DEMO_GUESTS = {("Արամ Պետրոսյան", "+374 91 123456"), ("Լիլիթ Սարգսյան", "+374 77 654321"),
               ("Գոհար Մարտիրոսյան", "+374 93 112233"), ("Դավիթ Հովհաննիսյան", "+374 98 445566"),
               ("Մարիամ Ավետիսյան", "+374 55 778899"), ("Կարեն Գրիգորյան", "+374 94 001122")}
STAMPS = {"createdAt": "created_at", "updatedAt": "updated_at", "arrivedAt": "arrived_at",
          "completedAt": "completed_at", "cancelledAt": "cancelled_at", "noShowAt": "no_show_at",
          "noShowUndoneAt": "no_show_undone_at"}

SCHEMA = """
CREATE TABLE IF NOT EXISTS booking_settings(
  id INTEGER PRIMARY KEY CHECK(id = 1), doc TEXT NOT NULL, revision INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reservations(
  id TEXT PRIMARY KEY, table_id INTEGER NOT NULL, date TEXT NOT NULL, time TEXT NOT NULL,
  duration INTEGER NOT NULL CHECK(duration > 0), start_abs INTEGER NOT NULL, end_abs INTEGER NOT NULL,
  guests INTEGER NOT NULL CHECK(guests > 0), name TEXT NOT NULL, phone TEXT NOT NULL, notes TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('reserved','seated','completed','cancelled','noshow')),
  created_at TEXT NOT NULL, updated_at TEXT, arrived_at TEXT, completed_at TEXT, cancelled_at TEXT,
  no_show_at TEXT, no_show_undone_at TEXT, source TEXT NOT NULL CHECK(source IN ('app','import')),
  created_by INTEGER REFERENCES users(id), updated_by INTEGER REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1, rev INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS reservations_table ON reservations(table_id, status, start_abs);
CREATE INDEX IF NOT EXISTS reservations_rev ON reservations(rev);
CREATE TABLE IF NOT EXISTS reservation_idempotency(
  user_id INTEGER NOT NULL REFERENCES users(id), key TEXT NOT NULL, request_hash TEXT NOT NULL,
  reservation_id TEXT NOT NULL REFERENCES reservations(id), created_at TEXT NOT NULL, PRIMARY KEY(user_id, key));
"""


class ApiError(Exception):
    def __init__(self, status, error, message="", **extra):
        super().__init__(message or error)
        self.status = status
        self.payload = dict(error=error, message=message, **extra)


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Clock:
    """The restaurant computer's local date and time (the guests' devices may be set differently)."""
    def __init__(self, now=None):
        now = now or datetime.now()
        self.today = now.strftime("%Y-%m-%d")
        self.minutes = now.hour * 60 + now.minute
        self.time = now.strftime("%H:%M")
        self.abs = day_number(self.today) * DAY + self.minutes


# ---------------------------------------------------------------- time helpers

def day_number(value):
    return Date.fromisoformat(value).toordinal() - EPOCH


def minutes(value):
    return int(value[:2]) * 60 + int(value[3:])


def clock_text(value):
    return "%02d:%02d" % (value % DAY // 60, value % 60)


def is_date(value):
    if not isinstance(value, str) or not DATE_RE.match(value):
        return False
    try:
        Date.fromisoformat(value)
        return True
    except ValueError:
        return False


def is_time(value):
    return isinstance(value, str) and bool(TIME_RE.match(value))


def is_int(value, low, high):
    return isinstance(value, int) and not isinstance(value, bool) and low <= value <= high


def storable(text):
    """False for half of an emoji (a lone surrogate), which SQLite cannot store."""
    try:
        text.encode("utf-8")
        return True
    except UnicodeEncodeError:
        return False


def slot_text(row, with_date=False):
    end = minutes(row["time"]) + row["duration"]
    return "%s%s–%s%s" % (row["date"] + " " if with_date else "", row["time"], clock_text(end),
                          " (+1)" if end >= DAY else "")


# ---------------------------------------------------------------- settings (tables, zones, opening hours)

def default_settings():
    """The same ten tables, ids and zones as core.js defaultSettings()."""
    layout = [(2, 1), (2, 1), (2, 2), (2, 2), (4, 3), (4, 3), (4, 3), (4, 4), (6, 5), (6, 5)]
    names = ["Պատուհանի մոտ", "Տեռաս", "Գլխավոր սրահ", "Բուխարու մոտ", "VIP անկյուն"]
    return {"version": 1, "zones": [{"id": "z%d" % i, "name": n} for i, n in enumerate(names, 1)],
            "tables": [{"id": i, "name": "Սեղան %d" % i, "seats": seats, "zoneId": "z%d" % zone, "active": True,
                        "deleted": False} for i, (seats, zone) in enumerate(layout, 1)],
            "hours": [{"closed": False, "open": "09:00", "close": "23:00"} for _ in range(7)],
            "nextTableId": 11, "nextZoneId": 6}


def overnight(day):
    return minutes(day["close"]) <= minutes(day["open"])


def clean_settings(doc):
    """Strict validation of a settings document. Raises ApiError(422)."""
    def bad(message):
        raise ApiError(422, "invalid-settings", message)

    def name(value):
        if not isinstance(value, str) or not 1 <= len(value.strip()) <= 40:
            bad("Անունը՝ 1–40 նիշ։")
        return value.strip()

    if not isinstance(doc, dict) or not all(isinstance(doc.get(k), list) for k in ("zones", "tables", "hours")):
        bad("Կարգավորումները սխալ են։")
    if len(doc["zones"]) > 100 or len(doc["tables"]) > 500 or len(doc["hours"]) != 7:
        bad("Կարգավորումները սխալ են։")
    zones, tables, hours = [], [], []
    for z in doc["zones"]:
        if not isinstance(z, dict) or not isinstance(z.get("id"), str) or not ID_RE.match(z["id"]) \
                or z["id"] in [x["id"] for x in zones]:
            bad("Սրահի համարը սխալ է։")
        zones.append({"id": z["id"], "name": name(z.get("name"))})
    zone_ids, table_ids = {z["id"] for z in zones}, set()
    for t in doc["tables"]:
        if not isinstance(t, dict) or not is_int(t.get("id"), 1, 999_999) or t["id"] in table_ids:
            bad("Սեղանի համարը սխալ է։")
        if not is_int(t.get("seats"), 1, MAX_SEATS):
            bad("Տեղերի քանակը պետք է լինի 1-ից %d ամբողջ թիվ։" % MAX_SEATS)
        if t.get("zoneId") is not None and (not isinstance(t["zoneId"], str) or t["zoneId"] not in zone_ids):
            bad("Ընտրեք սրահը։")
        table_ids.add(t["id"])
        deleted = t.get("deleted") is True
        table = {"id": t["id"], "name": name(t.get("name")), "seats": t["seats"], "zoneId": t.get("zoneId"),
                 "active": t.get("active") is True and not deleted, "deleted": deleted}
        if t.get("restored") is True:
            table["restored"] = True
        tables.append(table)
    for d in doc["hours"]:
        if not isinstance(d, dict) or not is_time(d.get("open")) or not is_time(d.get("close")) or d["open"] == d["close"]:
            bad("Աշխատանքային ժամերը սխալ են։")
        hours.append({"closed": d.get("closed") is True, "open": d["open"], "close": d["close"]})
    if all(d["closed"] for d in hours):
        bad("Առնվազն մեկ օր սրճարանը պետք է բաց լինի։")
    for i, d in enumerate(hours):
        following = hours[(i + 1) % 7]
        if not d["closed"] and overnight(d) and not following["closed"] and minutes(d["close"]) > minutes(following["open"]):
            bad("%s․ փակումը հատվում է հաջորդ օրվա բացման հետ։" % WEEKDAYS[i])
    counters = {}
    for field in ("nextTableId", "nextZoneId"):
        if not is_int(doc.get(field), 1, 10_000_000):
            bad("Կարգավորումները սխալ են։")
        counters[field] = doc[field]
    if table_ids and counters["nextTableId"] <= max(table_ids):
        bad("Սեղանի համարը սխալ է։")
    return dict(version=1, zones=zones, tables=tables, hours=hours, **counters)


def read_settings(conn):
    row = conn.execute("SELECT doc, revision FROM booking_settings WHERE id = 1").fetchone()
    return json.loads(row["doc"]), row["revision"]


def write_settings(conn, doc):
    conn.execute("UPDATE booking_settings SET doc = ?, revision = revision + 1 WHERE id = 1",
                 (json.dumps(doc, ensure_ascii=False),))
    return read_settings(conn)


def table_of(settings, table_id):
    return next((t for t in settings["tables"] if t["id"] == table_id), None)


def settings_problems(conn, old, new):
    """Reasons why replacing old with new would orphan bookings or reuse a table id."""
    problems = []
    old_ids = {t["id"] for t in old["tables"]}
    if any(t["id"] not in old_ids and t["id"] < old["nextTableId"] for t in new["tables"]) \
            or new["nextTableId"] < old["nextTableId"]:
        problems.append("Սեղանի համարը կրկին օգտագործել չի կարելի։")
    for row in conn.execute("SELECT table_id, SUM(status IN ('reserved','seated')) AS active, "
                            "MAX(CASE WHEN status IN ('reserved','seated') THEN guests ELSE 0 END) AS guests "
                            "FROM reservations GROUP BY table_id"):
        before, after = table_of(old, row["table_id"]), table_of(new, row["table_id"])
        label = before["name"] if before else "Սեղան %d" % row["table_id"]
        if after is None:
            problems.append("%s-ը ունի ամրագրումների պատմություն և չի կարող ամբողջությամբ հեռացվել։" % label)
        elif row["active"]:
            if after["deleted"] or (not after["active"] and (before is None or before["active"])):
                problems.append("%s-ը չի կարելի ջնջել կամ անջատել․ ունի %d ակտիվ ամրագրում։" % (label, row["active"]))
            elif after["seats"] < row["guests"] and (before is None or after["seats"] < before["seats"]):
                problems.append("%s-ի տեղերը չեն բավարարում ակտիվ ամրագրման %d հյուրերին։" % (label, row["guests"]))
    return problems


def save_settings(conn, body):
    doc = clean_settings(body.get("settings"))
    with write(conn):
        current, revision = read_settings(conn)
        if body.get("revision") != revision:
            raise ApiError(409, "conflict", "Կարգավորումները փոխվել են այլ սարքից։ Ստուգեք և կրկնեք փոփոխությունը։",
                           settings=current, settingsRevision=revision)
        problems = settings_problems(conn, current, doc)
        if problems:
            raise ApiError(409, "tables-in-use", " ".join(problems), errors=problems)
        saved, revision = write_settings(conn, doc)
    return {"settings": saved, "settingsRevision": revision}


# ---------------------------------------------------------------- storage

class write:
    """with write(conn): one atomic write transaction (rolled back on any error)."""
    def __init__(self, conn):
        self.conn = conn

    def __enter__(self):
        self.conn.execute("BEGIN IMMEDIATE")

    def __exit__(self, exc_type, exc, tb):
        if exc_type is None:
            self.conn.execute("COMMIT")
        elif self.conn.in_transaction:
            self.conn.execute("ROLLBACK")
        return False


def init(conn):
    """Inside the server's init transaction: default settings and counters (only when missing)."""
    conn.execute("INSERT OR IGNORE INTO booking_settings(id, doc, revision) VALUES (1, ?, 1)",
                 (json.dumps(default_settings(), ensure_ascii=False),))
    conn.execute("INSERT OR IGNORE INTO meta VALUES ('reservation_rev', '0')")


def next_rev(conn):
    conn.execute("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'reservation_rev'")
    return current_rev(conn)


def current_rev(conn):
    return int(conn.execute("SELECT value FROM meta WHERE key = 'reservation_rev'").fetchone()[0])


def view(row):
    out = {"id": row["id"], "tableId": row["table_id"], "date": row["date"], "time": row["time"],
           "duration": row["duration"], "guests": row["guests"], "name": row["name"], "phone": row["phone"],
           "notes": row["notes"], "status": row["status"], "version": row["version"]}
    out.update({k: row[column] for k, column in STAMPS.items() if row[column]})
    return out


def get(conn, reservation_id):
    row = conn.execute("SELECT * FROM reservations WHERE id = ?", (reservation_id,)).fetchone()
    if not row:
        raise ApiError(404, "not-found", "Ամրագրումը չի գտնվել։")
    return row


def insert(conn, rid, data, status, stamps, source, user_id, rev):
    start = day_number(data["date"]) * DAY + minutes(data["time"])
    conn.execute("INSERT INTO reservations(id, table_id, date, time, duration, start_abs, end_abs, guests, name, phone, "
                 "notes, status, created_at, updated_at, arrived_at, completed_at, cancelled_at, no_show_at, "
                 "no_show_undone_at, source, created_by, version, rev) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)",
                 (rid, data["tableId"], data["date"], data["time"], data["duration"], start, start + data["duration"],
                  data["guests"], data["name"], data["phone"], data["notes"], status, stamps.get("createdAt") or now_iso(),
                  stamps.get("updatedAt"), stamps.get("arrivedAt"), stamps.get("completedAt"), stamps.get("cancelledAt"),
                  stamps.get("noShowAt"), stamps.get("noShowUndoneAt"), source, user_id, rev))


def changes(conn, since, settings_revision):
    """Everything newer than `since` (rows are never deleted, so a revision is enough to stay in sync)."""
    conn.execute("BEGIN")  # one consistent snapshot
    try:
        rev = current_rev(conn)
        full = since is None or since > rev  # first load, or the database was restored from a backup
        rows = conn.execute("SELECT * FROM reservations WHERE rev > ? ORDER BY start_abs, id",
                            (-1 if full else since,)).fetchall()
        settings, revision = read_settings(conn)
    finally:
        conn.execute("COMMIT")
    out = {"rev": rev, "full": full, "reservations": [view(r) for r in rows], "settingsRevision": revision}
    if full or settings_revision != revision:
        out["settings"] = settings
    return out


# ---------------------------------------------------------------- rules (mirror core.js)

def hours_error(settings, date, time, duration):
    weekday = Date.fromisoformat(date).isoweekday() % 7
    day, prev = settings["hours"][weekday], settings["hours"][(weekday + 6) % 7]
    start = minutes(time)
    end = start + duration
    close = minutes(day["close"]) + (DAY if overnight(day) else 0)
    spill = not prev["closed"] and overnight(prev)
    if not day["closed"] and start >= minutes(day["open"]) and end <= close:
        return None
    if spill and end <= minutes(prev["close"]):
        return None  # still the previous day's night shift
    windows = ["00:00–" + prev["close"]] if spill else []
    if not day["closed"]:
        windows.append("%s–%s%s" % (day["open"], day["close"], " (հաջորդ օրը)" if overnight(day) else ""))
    if not windows:
        return "%s օրը սրճարանը փակ է։ Ընտրեք այլ օր։" % WEEKDAYS[weekday]
    return "%s օրը սրճարանն աշխատում է %s։ Ամրագրումը պետք է սկսվի և ավարտվի այդ ընթացքում։" % (
        WEEKDAYS[weekday], " և ".join(windows))


def find_conflict(conn, data, exclude, clock):
    start = day_number(data["date"]) * DAY + minutes(data["time"])
    end = start + data["duration"]
    for row in conn.execute("SELECT * FROM reservations WHERE table_id = ? AND status IN ('reserved','seated') "
                            "AND id != ? ORDER BY start_abs", (data["tableId"], exclude or "")):
        other_end = row["end_abs"]
        if row["status"] == "seated" and row["start_abs"] <= clock.abs:
            other_end = max(other_end, clock.abs + 15)  # guests who stay longer keep the table
        if start < other_end and row["start_abs"] < end:
            return row
    return None


def seated_other(conn, table_id, exclude):
    return conn.execute("SELECT * FROM reservations WHERE table_id = ? AND status = 'seated' AND id != ?",
                        (table_id, exclude or "")).fetchone()


def overlap_error(table, row, date):
    return ApiError(409, "overlap", "%s-ն այդ ժամին արդեն զբաղված է (%s, %s)։" % (
        table["name"], slot_text(row, row["date"] != date), row["name"]), reservation=view(row))


def clean_fields(body):
    """Types only; the business rules are in check()."""
    data = {}
    for field in ("name", "phone", "notes"):
        value = body.get(field)
        value = "" if value is None else value
        if not isinstance(value, str) or len(value) > 2000:
            raise ApiError(422, "invalid-reservation", "Տվյալները սխալ են (%s)։" % field)
        if not storable(value):
            raise ApiError(422, "invalid-reservation", "Տեքստը պարունակում է վնասված նշան։")
        data[field] = value.strip()
    for field, high in (("tableId", 999_999), ("guests", 1000), ("duration", DAY)):
        if not is_int(body.get(field), 0, high):
            raise ApiError(422, "invalid-reservation", "Տվյալները սխալ են (%s)։" % field)
        data[field] = body[field]
    for field, ok in (("date", is_date), ("time", is_time)):
        if not ok(body.get(field)):
            raise ApiError(422, "invalid-reservation", "Ընտրեք ամսաթիվը և ժամը։")
        data[field] = body[field]
    return data


def check(conn, data, mode, original, clock):
    settings, _ = read_settings(conn)
    errors = []
    if len(data["name"]) < 2:
        errors.append("Մուտքագրեք հաճախորդի անունը (առնվազն 2 տառ)։")
    for field, limit in (("name", 60), ("notes", 300)):
        if len(data[field]) > limit and not (original and original[field] == data[field]):
            errors.append("Տեքստը չափազանց երկար է (առավելագույնը %d նիշ)։" % limit)
    digits = re.sub(r"[\s\-()]", "", data["phone"])
    if not digits and mode != "walkin":
        errors.append("Մուտքագրեք հեռախոսահամարը։")
    elif digits and not PHONE_RE.match(digits):
        errors.append("Հեռախոսահամարը սխալ է։ Օրինակ՝ +374 91 123456 կամ 091 123456։")
    if data["duration"] < 1:
        errors.append("Ընտրեք տևողությունը։")
    moved = not original or original["date"] != data["date"] or original["time"] != data["time"]
    if moved or original["duration"] != data["duration"]:
        problem = hours_error(settings, data["date"], data["time"], data["duration"])
        if problem:
            errors.append(problem)
    past = data["date"] < clock.today or (data["date"] == clock.today and minutes(data["time"]) < clock.minutes - 5)
    if mode != "walkin" and moved and past:
        errors.append("Չի կարելի ամրագրել անցած ամսաթվի կամ ժամի համար։")
    if data["guests"] < 1:
        errors.append("Հյուրերի քանակը պետք է լինի առնվազն 1։")
    table = table_of(settings, data["tableId"])
    if not table or table["deleted"]:
        errors.append("Ընտրեք սեղանը։")
    else:
        if not table["active"] and not (original and original["table_id"] == table["id"]):
            errors.append("%s-ը անջատված է և չի կարող ամրագրվել։" % table["name"])
        if data["guests"] > table["seats"]:
            errors.append("%s-ը նախատեսված է առավելագույնը %d հյուրի համար։ Ընտրեք ավելի մեծ սեղան։" %
                          (table["name"], table["seats"]))
    if errors:
        raise ApiError(422, "invalid-reservation", " ".join(errors), errors=errors)
    own_id = original["id"] if original else None
    conflict = find_conflict(conn, data, own_id, clock)
    if not conflict and (mode == "walkin" or (original and original["status"] == "seated")):
        conflict = seated_other(conn, table["id"], own_id)  # one seated party per table
    if conflict:
        raise overlap_error(table, conflict, data["date"])


# ---------------------------------------------------------------- operations

def create(conn, user_id, key, body, clock=None):
    if not KEY_RE.match(key or ""):
        raise ApiError(400, "idempotency-key-required", "Idempotency-Key header (16-80 url-safe chars) is required")
    mode = body.get("mode", "new")
    if mode not in ("new", "walkin"):
        raise ApiError(422, "invalid-reservation", "mode must be new or walkin")
    clock = clock or Clock()
    if mode == "walkin":  # seated now, by the server's clock
        body = dict(body, date=clock.today, time=clock.time)
    data = clean_fields(body)
    hashed = {k: v for k, v in data.items() if mode == "new" or k not in ("date", "time")}
    request_hash = hashlib.sha256(json.dumps([mode, hashed], sort_keys=True).encode("utf-8")).hexdigest()
    with write(conn):
        previous = conn.execute("SELECT * FROM reservation_idempotency WHERE user_id = ? AND key = ?",
                                (user_id, key)).fetchone()
        if previous:
            if previous["request_hash"] != request_hash:
                raise ApiError(409, "idempotency-mismatch", "this key was already used for a different reservation")
            return 200, {"reservation": view(get(conn, previous["reservation_id"])), "replayed": True}
        check(conn, data, mode, None, clock)
        rid, stamp = "s" + secrets.token_hex(10), now_iso()
        insert(conn, rid, data, "seated" if mode == "walkin" else "reserved",
               {"createdAt": stamp, "arrivedAt": stamp if mode == "walkin" else None}, "app", user_id, next_rev(conn))
        conn.execute("INSERT INTO reservation_idempotency VALUES (?,?,?,?,?)", (user_id, key, request_hash, rid, stamp))
        return 201, {"reservation": view(get(conn, rid)), "replayed": False}


def current_version(conn, reservation_id, body):
    row = get(conn, reservation_id)
    if body.get("version") != row["version"]:
        raise ApiError(409, "conflict", "Ամրագրումն արդեն փոխվել է այլ սարքից։ Ստուգեք թարմ տվյալները։",
                       reservation=view(row))
    return row


def update(conn, user_id, reservation_id, body, clock=None):
    data, clock = clean_fields(body), clock or Clock()
    with write(conn):
        row = current_version(conn, reservation_id, body)
        if row["status"] not in ACTIVE:
            raise ApiError(409, "invalid-transition", "Այս ամրագրումն այլևս չի խմբագրվում։", reservation=view(row))
        check(conn, data, "edit", row, clock)
        start = day_number(data["date"]) * DAY + minutes(data["time"])
        conn.execute("UPDATE reservations SET table_id = ?, date = ?, time = ?, duration = ?, start_abs = ?, end_abs = ?, "
                     "guests = ?, name = ?, phone = ?, notes = ?, updated_at = ?, updated_by = ?, version = version + 1, "
                     "rev = ? WHERE id = ?",
                     (data["tableId"], data["date"], data["time"], data["duration"], start, start + data["duration"],
                      data["guests"], data["name"], data["phone"], data["notes"], now_iso(), user_id, next_rev(conn),
                      reservation_id))
        return {"reservation": view(get(conn, reservation_id))}


# action: (required status, new status, timestamp column)
ACTIONS = {"arrive": ("reserved", "seated", "arrived_at"), "release": ("seated", "completed", "completed_at"),
           "cancel": ("reserved", "cancelled", "cancelled_at"), "noshow": ("reserved", "noshow", "no_show_at"),
           "undo-noshow": ("noshow", "reserved", "no_show_undone_at")}


def change_status(conn, user_id, reservation_id, body, clock=None):
    action, clock = body.get("action"), clock or Clock()
    if not isinstance(action, str) or action not in ACTIONS:
        raise ApiError(422, "invalid-action", "unknown action")
    source, target, column = ACTIONS[action]
    with write(conn):
        row = current_version(conn, reservation_id, body)

        def refuse(message):
            raise ApiError(409, "invalid-transition", message, reservation=view(row))

        if row["status"] != source:
            refuse("Ամրագրման կարգավիճակն արդեն փոխվել է։")
        table = table_of(read_settings(conn)[0], row["table_id"])
        name = table["name"] if table else "Սեղան %d" % row["table_id"]
        if action == "arrive":
            yesterday = day_number(row["date"]) == day_number(clock.today) - 1
            if not (row["date"] == clock.today or (yesterday and row["end_abs"] > clock.abs)):
                refuse("Ժամանումը կարելի է նշել միայն այսօրվա ամրագրումների համար։")
            other = seated_other(conn, row["table_id"], row["id"])
            if other:
                refuse("%s-ը դեռ զբաղված է (%s)։ Նախ ազատեք սեղանը։" % (name, other["name"]))
        elif action == "noshow" and row["start_abs"] > clock.abs:
            refuse("«Չեկավ» կարելի է նշել միայն սկսված ամրագրման համար։")
        elif action == "undo-noshow":
            if not table or table["deleted"] or not table["active"]:
                refuse("%s-ը անջատված է կամ ջնջված․ ամրագրումը հնարավոր չէ վերականգնել։" % name)
            if row["guests"] > table["seats"]:
                refuse("%s-ը այժմ %d տեղանոց է, իսկ ամրագրումը %d հյուրի համար է։" % (name, table["seats"], row["guests"]))
            other = find_conflict(conn, {"tableId": row["table_id"], "date": row["date"], "time": row["time"],
                                         "duration": row["duration"]}, row["id"], clock)
            if other:
                raise overlap_error(table, other, row["date"])
        conn.execute("UPDATE reservations SET status = ?, %s = ?, updated_by = ?, version = version + 1, rev = ? "
                     "WHERE id = ?" % column, (target, now_iso(), user_id, next_rev(conn), reservation_id))
        if action == "undo-noshow":
            conn.execute("UPDATE reservations SET no_show_at = NULL WHERE id = ?", (reservation_id,))
        return {"reservation": view(get(conn, reservation_id))}


# ---------------------------------------------------------------- import of legacy browser data

def _legacy_int(value):
    try:
        number = float(value)
        return int(number) if number == int(number) and not isinstance(value, bool) else None
    except (TypeError, ValueError, OverflowError):
        return None


def _printable(value):
    """Damaged legacy values are shown in the preview, never trusted."""
    if value is None or isinstance(value, int):
        return value
    return str(value)[:200].encode("utf-8", "replace").decode("utf-8")


def _legacy_row(raw):
    """-> (data, status, stamps, reason). Values are never silently shortened or corrected."""
    if not isinstance(raw, dict):
        return None, None, None, "Գրառումը վնասված է"
    text = {f: "" if raw.get(f) is None else str(raw[f]).strip() for f in ("name", "phone", "notes")}
    data = dict(text, date=raw.get("date"), time=raw.get("time"),
                **{f: _legacy_int(raw.get(f)) for f in ("tableId", "guests", "duration")})
    status = raw.get("status")
    reason = None
    if not is_date(data["date"]) or not is_time(data["time"]):
        reason = "Սխալ ամսաթիվ կամ ժամ"
    elif not is_int(data["duration"], 1, DAY):
        reason = "Սխալ տևողություն"
    elif not is_int(data["tableId"], 1, 999_999):
        reason = "Սխալ սեղան"
    elif not is_int(data["guests"], 1, 1000):
        reason = "Սխալ հյուրերի քանակ"
    elif not isinstance(status, str) or status not in STATUSES:
        reason = "Անհայտ կարգավիճակ"
    elif not data["name"] or max(len(v) for v in text.values()) > 2000:
        reason = "Սխալ անուն կամ չափազանց երկար տեքստ"
    elif not all(storable(v) for v in text.values()):
        reason = "Տեքստը պարունակում է վնասված նշան"
    stamps = {k: raw[k] for k in STAMPS if isinstance(raw.get(k), str) and STAMP_RE.match(raw[k])}
    return data, status, stamps, reason


def _legacy_settings(conn, body, server, revision):
    """-> (settings to use, status, reasons). Tables and hours are taken over only while the server still has the
    untouched defaults; afterwards the shared settings win and are never overwritten by an import."""
    if body.get("settings") is None:
        return server, "same", []
    try:
        legacy = clean_settings(body["settings"])
    except ApiError as e:
        return server, "invalid", [e.payload["message"]]
    if legacy == server:
        return server, "same", []
    if revision != 1:
        return server, "kept", []
    known = {t["id"] for t in legacy["tables"]}
    for (table_id,) in conn.execute("SELECT DISTINCT table_id FROM reservations").fetchall():
        if table_id not in known and table_of(server, table_id):  # keep tables that already have bookings
            legacy["tables"].append(dict(table_of(server, table_id), zoneId=None))
    # Numbers of default tables that were deleted in the browser stay retired
    legacy["nextTableId"] = max(legacy["nextTableId"], server["nextTableId"])
    problems = settings_problems(conn, server, legacy)
    return (server, "blocked", problems) if problems else (legacy, "import", [])


def import_legacy(conn, user_id, body, apply):
    """Preview (apply=False, writes nothing) or import (apply=True, caller holds the write transaction).

    Idempotent: a booking keeps its browser id, and an id that is already on the server is skipped, so repeating an
    import neither duplicates nor overwrites anything. The browser keeps its originals."""
    rows = body.get("reservations")
    if not isinstance(rows, list) or len(rows) > MAX_IMPORT:
        raise ApiError(422, "invalid-import", "reservations must be a list (at most %d)" % MAX_IMPORT)
    include = body.get("include")
    if include is not None and (not isinstance(include, list) or not all(isinstance(k, str) for k in include)):
        raise ApiError(422, "invalid-import", "include must be a list of keys")
    if apply and include is None:
        raise ApiError(422, "invalid-import", "include is required: preview the import first")
    chosen = set(include or ())
    server, revision = read_settings(conn)
    settings, settings_status, reasons = _legacy_settings(conn, body, server, revision)
    use_settings = settings_status == "import" and body.get("useSettings") is not False
    if not use_settings:
        settings = server
    legacy_doc = body.get("settings") if isinstance(body.get("settings"), dict) else {}
    legacy_names = {t["id"]: t.get("name") for t in legacy_doc.get("tables") or []
                    if isinstance(t, dict) and is_int(t.get("id"), 1, 999_999)}

    existing = {r[0] for r in conn.execute("SELECT id FROM reservations")}
    busy = {}
    for r in conn.execute("SELECT * FROM reservations WHERE status IN ('reserved','seated')"):
        busy.setdefault(r["table_id"], []).append((r["start_abs"], r["end_abs"], r["status"], r["name"], slot_text(r, True)))

    items, seen = [], {}
    for raw in rows:
        data, status, stamps, reason = _legacy_row(raw)
        content = hashlib.sha256(json.dumps(raw, sort_keys=True).encode("utf-8")).hexdigest()
        rid = raw.get("id") if isinstance(raw, dict) else None
        if not isinstance(rid, str) or not ID_RE.match(rid) or seen.get(rid, content) != content:
            rid = "h" + content[:32]  # no usable id: derived from the content, the same on every run
        item = {"key": rid, "data": data, "stamps": stamps, "bookingStatus": status, "reason": reason or "", "warnings": [],
                "result": "invalid" if reason else "exists" if rid in existing else "duplicate" if rid in seen else "new"}
        seen[rid] = content
        item["suggested"] = item["result"] == "new"
        if item["result"] == "new":
            if (data["name"], data["phone"]) in DEMO_GUESTS:
                item["warnings"].append("Օրինակային (դեմո) ամրագրում")
                item["suggested"] = False
            table, legacy_name = table_of(settings, data["tableId"]), legacy_names.get(data["tableId"])
            if not table:
                item["warnings"].append("Սեղանը սերվերում չկա․ կավելացվի որպես անջատված")
            elif isinstance(legacy_name, str) and legacy_name.strip() != table["name"]:
                item["warnings"].append("Սերվերում #%d սեղանը «%s» է, այս բրաուզերում՝ «%s»" %
                                        (table["id"], table["name"], legacy_name.strip()[:40]))
                item["suggested"] = False
            if table and status in ACTIVE and data["guests"] > table["seats"]:
                item["warnings"].append("Հյուրերն ավելի շատ են, քան սեղանի տեղերը (%d)" % table["seats"])
        items.append(item)

    # Real bookings first, so an unselected sample booking never blocks them
    order = sorted((i for i in items if i["result"] == "new"),
                   key=lambda i: (not i["suggested"], i["data"]["date"], i["data"]["time"], i["key"]))
    accepted = []
    for item in order:
        if apply and item["key"] not in chosen:
            item["result"] = "skipped"
            continue
        data, status = item["data"], item["bookingStatus"]
        if status in ACTIVE:
            table = table_of(settings, data["tableId"])
            if table and table["deleted"]:
                item.update(result="conflict", suggested=False, reason="Սեղանը ջնջված է սերվերում")
                continue
            start = day_number(data["date"]) * DAY + minutes(data["time"])
            end = start + data["duration"]
            other = next((b for b in busy.get(data["tableId"], [])
                          if (start < b[1] and b[0] < end) or (status == "seated" and b[2] == "seated")), None)
            if other:
                item.update(result="conflict", suggested=False, reason="Սեղանը զբաղված է՝ %s, %s" % (other[4], other[3]))
                continue
            if apply or item["suggested"]:
                busy.setdefault(data["tableId"], []).append((start, end, status, data["name"], slot_text(data, True)))
        accepted.append(item)

    if apply:
        settings = json.loads(json.dumps(settings))
        changed = use_settings
        for item in accepted:
            data = item["data"]
            table = table_of(settings, data["tableId"])
            if not table:
                table = {"id": data["tableId"], "name": "Սեղան %d" % data["tableId"], "seats": 1, "zoneId": None,
                         "active": False, "deleted": False, "restored": True}
                settings["tables"].append(table)
                settings["nextTableId"] = max(settings["nextTableId"], table["id"] + 1)
                changed = True
            if table.get("restored") and table["seats"] < min(MAX_SEATS, data["guests"]):
                table["seats"] = min(MAX_SEATS, data["guests"])
                changed = True
        if changed:
            write_settings(conn, settings)
        if accepted:
            rev = next_rev(conn)
            for item in accepted:
                insert(conn, item["key"], item["data"], item["bookingStatus"], item["stamps"], "import", user_id, rev)
                item["result"] = "imported"

    counts = {}
    for item in items:
        counts[item["result"]] = counts.get(item["result"], 0) + 1
    public = []
    for item in items:
        data = item["data"] or {}
        public.append({"key": item["key"], "result": item["result"], "suggested": item["suggested"],
                       "reason": item["reason"], "warnings": item["warnings"], "status": _printable(item["bookingStatus"]),
                       **{k: _printable(data.get(k)) for k in ("name", "date", "time", "duration", "guests", "tableId")}})
    return {"items": public, "counts": counts, "settingsStatus": settings_status, "settingsReasons": reasons,
            "useSettings": use_settings}


def backup_database(conn, target):
    """Full, verified copy of the database next to it (in the private, git-ignored data folder)."""
    copy = sqlite3.connect(target)
    try:
        conn.backup(copy)
        if copy.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise RuntimeError("backup check failed: %s" % target)
    finally:
        copy.close()
    return target
