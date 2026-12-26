"""«Օգտատերեր»: accounts, roles, server-side permissions, password policy, one-time Admin setup,
v1 -> v2 migration and isolated test mode. Real server process, synthetic data, temp folders."""
import glob
import os
import re
import sqlite3
import subprocess
import sys
import unittest
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import SERVER, LanServer, lan_password, strong_password  # noqa: E402

sys.path.insert(0, os.path.dirname(SERVER))
import tablebook_server  # noqa: E402


def key():
    return uuid.uuid4().hex


class UsersApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = LanServer()
        cls.srv.add_user("owner", "admin")
        cls.srv.add_user("mgr", "manager")
        cls.srv.add_user("wait1", "waiter")
        cls.srv.add_user("cook1", "kitchen")
        cls.srv.start()
        cls.admin = cls.login("owner")

    @classmethod
    def tearDownClass(cls):
        cls.srv.cleanup()

    @classmethod
    def login(cls, name, password=None):
        c = cls.srv.client()
        res = c.post("/api/login", {"username": name, "password": password or cls.srv.passwords[name]})
        assert res.status == 200, (name, res.status, res.text)
        return c

    def create(self, username, role="waiter", password=None, display=""):
        password = password or lan_password()
        res = self.admin.post("/api/users", {"username": username, "role": role, "password": password, "displayName": display})
        if res.status == 201:
            self.srv.passwords[res.json["user"]["username"]] = password
        return res

    def user_id(self, username):
        return [u for u in self.admin.get("/api/users").json["users"] if u["username"] == username][0]["id"]

    # ---------- permissions (server-side)
    def test_permission_matrix(self):
        clients = {r: self.login(n) for r, n in (("admin", "owner"), ("manager", "mgr"), ("waiter", "wait1"), ("kitchen", "cook1"))}
        anon = self.srv.client()
        menu = self.admin.get("/api/menu").json
        expected = {  # (method, path, body): {role: status}
            ("GET", "/api/users", None): {"admin": 200, "manager": 403, "waiter": 403, "kitchen": 403, "anon": 401},
            ("POST", "/api/users", "user"): {"admin": 201, "manager": 403, "waiter": 403, "kitchen": 403, "anon": 401},
            ("GET", "/api/tables", None): {"admin": 200, "manager": 200, "waiter": 403, "kitchen": 403, "anon": 401},
            ("GET", "/api/tables/1/qr.svg", None): {"admin": 200, "manager": 200, "waiter": 403, "kitchen": 403, "anon": 401},
            ("GET", "/api/menu", None): {"admin": 200, "manager": 200, "waiter": 200, "kitchen": 200, "anon": 401},
            ("GET", "/api/orders", None): {"admin": 200, "manager": 200, "waiter": 200, "kitchen": 200, "anon": 401},
            ("GET", "/api/me", None): {"admin": 200, "manager": 200, "waiter": 200, "kitchen": 200, "anon": 401},
        }
        for (method, path, body), statuses in expected.items():
            for role, c in list(clients.items()) + [("anon", anon)]:
                payload = None
                if body == "user":
                    payload = {"username": "perm-%s-%s" % (role, key()[:6]), "role": "waiter", "password": lan_password()}
                res = c.request(method, path, body=payload if method != "GET" else None)
                self.assertEqual(res.status, statuses[role], (method, path, role, res.text[:200]))
        # menu editing: Admin and Manager only
        for role, status in (("admin", 200), ("manager", 200), ("waiter", 403), ("kitchen", 403)):
            current = self.admin.get("/api/menu").json
            res = clients[role].put("/api/menu", {"menu": current["menu"], "revision": current["revision"]})
            self.assertEqual(res.status, status, role)
        self.assertGreater(self.admin.get("/api/menu").json["revision"], menu["revision"])
        # print page: Admin and Manager only
        for role, status in (("admin", 200), ("manager", 200), ("waiter", 401), ("kitchen", 401)):
            self.assertEqual(clients[role].get("/print-qr").status, status, role)
        # every role can move order status
        tables = self.admin.get("/api/tables").json["tables"]
        guest = self.srv.client()
        token = re.search(r"t=([\w-]+)", tables[0]["url"]).group(1)
        number = guest.post("/api/guest/orders", {"items": [{"itemId": "caesar", "qty": 1}]},
                            headers={"X-Table-Token": token, "Idempotency-Key": key()}).json["order"]["number"]
        oid = [o for o in self.admin.get("/api/orders").json["orders"] if o["number"] == number][0]["id"]
        for role, (a, b) in zip(("waiter", "kitchen", "manager"), (("new", "preparing"), ("preparing", "ready"), ("ready", "served"))):
            self.assertEqual(clients[role].post("/api/orders/%s/status" % oid, {"from": a, "to": b}).status, 200, role)
        # /api/me exposes the role's permissions for the UI
        perms = {r: set(c.get("/api/me").json["user"]["permissions"]) for r, c in clients.items()}
        self.assertEqual(perms["admin"], {"orders", "menu.read", "menu.write", "tables", "users", "reservations",
                                         "reservations.manage", "guest.accounts"})
        self.assertEqual(perms["manager"], {"orders", "menu.read", "menu.write", "tables", "reservations",
                                           "reservations.manage"})
        self.assertEqual(perms["waiter"], {"orders", "menu.read", "reservations"})
        self.assertEqual(perms["kitchen"], {"orders", "menu.read"})

    def test_non_admin_cannot_escalate(self):
        mgr = self.login("mgr")
        my_id = mgr.get("/api/me").json["user"]["id"]
        self.assertEqual(mgr.put("/api/users/%d" % my_id, {"role": "admin"}).status, 403)
        self.assertEqual(mgr.post("/api/users/%d/password" % my_id, {"password": lan_password()}).status, 403)
        self.assertEqual(self.login("wait1").put("/api/users/%d" % self.user_id("owner"), {"active": False}).status, 403)
        self.assertEqual(mgr.get("/api/me").json["user"]["role"], "manager")
        # CSRF protection also applies to the users API
        res = self.admin.post("/api/users", {"username": "csrf-x", "role": "waiter", "password": lan_password()},
                              headers={"Origin": "http://evil.example"})
        self.assertEqual(res.status, 403)
        res = self.admin.post("/api/users", {"username": "csrf-y", "role": "waiter", "password": lan_password()}, csrf=False)
        self.assertEqual(res.status, 403)

    # ---------- create / unique user names / validation
    def test_create_user_and_unique_usernames(self):
        res = self.create("Anna.H", "waiter", display="Աննա Հակոբյան")
        self.assertEqual(res.status, 201, res.text)
        u = res.json["user"]
        self.assertEqual(u["username"], "anna.h")  # stored lower-case
        self.assertEqual(u["displayName"], "Աննա Հակոբյան")
        self.assertEqual((u["role"], u["active"]), ("waiter", True))
        self.assertNotIn("pw_hash", res.text)
        self.assertEqual(self.create("ANNA.H").status, 409)
        self.assertEqual(self.create("anna.h").json["error"], "username-taken")
        for bad in ("ab", "with space", "աննա", "-lead", "x" * 33, "", None, 5):
            res = self.admin.post("/api/users", {"username": bad, "role": "waiter", "password": lan_password()})
            self.assertEqual(res.status, 422, bad)
        for bad_role in ("staff", "owner", "", None):
            res = self.admin.post("/api/users", {"username": "role-" + key()[:5], "role": bad_role, "password": lan_password()})
            self.assertEqual(res.status, 422, bad_role)
        self.assertEqual(self.admin.post("/api/users", ["not", "an", "object"]).status, 422)
        # new account can sign in with its role
        c = self.login("anna.h")
        self.assertEqual(c.get("/api/me").json["user"]["role"], "waiter")
        self.assertEqual(self.login("ANNA.H", self.srv.passwords["anna.h"]).get("/api/me").status, 200)  # sign-in is case-insensitive
        # rename to an existing name is refused
        other = self.create("rename-me").json["user"]["id"]
        self.assertEqual(self.admin.put("/api/users/%d" % other, {"username": "Anna.H"}).status, 409)
        self.assertEqual(self.admin.put("/api/users/%d" % other, {"username": "renamed.ok"}).json["user"]["username"], "renamed.ok")
        # passwords are stored as PBKDF2 hashes only
        db = sqlite3.connect(os.path.join(self.srv.data_dir, "tablebook.db"))
        rows = db.execute("SELECT username, pw_hash FROM users").fetchall()
        db.close()
        for name, h in rows:
            self.assertTrue(h.startswith("pbkdf2_sha256$310000$"), name)
            self.assertNotIn(self.srv.passwords.get(name, "\0"), h)

    def test_lan_password_policy_any_4_to_12_characters(self):
        # main LAN mode: no complexity rules, for every role including Admin
        self.assertEqual(self.admin.get("/api/users").json["policy"],
                         {"mode": "real", "testMode": False, "minLength": 4, "maxLength": 12, "kinds": 0})
        for role, pw in (("admin", "1234"), ("manager", "aaaa"), ("waiter", "password"), ("kitchen", "Ծիրան"),
                         ("admin", "x" * 12), ("waiter", "lan.user.pw")):
            res = self.create("lan." + key()[:8], role, password=pw)
            self.assertEqual(res.status, 201, (role, pw, res.text))
        name = "lan." + key()[:8]
        self.assertEqual(self.create(name, "kitchen", password=name[:12]).status, 201)  # may contain the user name
        for pw in ("", "abc", "x" * 13, "Ծ" * 13, "Tab\tle"):
            res = self.admin.post("/api/users", {"username": "policy.user", "role": "waiter", "password": pw})
            self.assertEqual(res.status, 422, pw)
            self.assertEqual(res.json["error"], "weak-password")
            self.assertTrue(re.search(r"[\u0530-\u058F]", res.json["message"]), "Armenian message")
        # UI password change (Admin reset) follows the same rule, and signs the user out
        uid = self.create("lan.reset", "admin", password="first").json["user"]["id"]
        c = self.login("lan.reset")
        self.assertEqual(self.admin.post("/api/users/%d/password" % uid, {"password": "abc"}).status, 422)
        self.assertEqual(self.admin.post("/api/users/%d/password" % uid, {"password": "y" * 13}).status, 422)
        res = self.admin.post("/api/users/%d/password" % uid, {"password": "9876"})
        self.assertEqual(res.status, 200)
        self.assertEqual(c.get("/api/me").status, 401)  # session revoked
        self.assertEqual(self.login("lan.reset", "9876").get("/api/users").status, 200)  # short-password Admin keeps rights

    def test_lan_server_refuses_proxied_requests(self):
        # short LAN passwords must not be reachable through a reverse proxy / tunnel
        for header in ("X-Forwarded-For", "Forwarded", "X-Real-IP", "X-Forwarded-Host"):
            res = self.srv.client().post("/api/login", {"username": "owner", "password": self.srv.passwords["owner"]},
                                         headers={header: "203.0.113.9"})
            self.assertEqual(res.status, 403, header)
            self.assertEqual(res.json["error"], "proxy-not-allowed")

    # ---------- edit / deactivate / reset: sessions are revoked
    def test_deactivate_and_reactivate(self):
        uid = self.create("temp.waiter").json["user"]["id"]
        c = self.login("temp.waiter")
        res = self.admin.put("/api/users/%d" % uid, {"active": False})
        self.assertEqual(res.status, 200)
        self.assertEqual(res.json["revokedSessions"], 1)
        self.assertEqual(c.get("/api/me").status, 401)
        res = self.srv.client().post("/api/login", {"username": "temp.waiter", "password": self.srv.passwords["temp.waiter"]})
        self.assertEqual(res.status, 401)
        self.assertEqual(res.json["error"], "bad-credentials")  # same answer as a wrong password
        self.assertEqual(self.admin.put("/api/users/%d" % uid, {"active": True}).status, 200)
        self.login("temp.waiter")

    def test_role_change_revokes_sessions(self):
        uid = self.create("role.change", "waiter").json["user"]["id"]
        c = self.login("role.change")
        self.assertEqual(c.get("/api/tables").status, 403)
        res = self.admin.put("/api/users/%d" % uid, {"role": "manager", "displayName": "Նոր մենեջեր"})
        self.assertEqual(res.json["revokedSessions"], 1)
        self.assertEqual(c.get("/api/me").status, 401)
        c = self.login("role.change")
        self.assertEqual(c.get("/api/tables").status, 200)
        # a display-name-only edit keeps sessions
        self.assertEqual(self.admin.put("/api/users/%d" % uid, {"displayName": "Մենեջեր"}).json["revokedSessions"], 0)
        self.assertEqual(c.get("/api/me").status, 200)

    def test_admin_password_reset_revokes_sessions(self):
        uid = self.create("reset.me", "kitchen").json["user"]["id"]
        old = self.srv.passwords["reset.me"]
        c1, c2 = self.login("reset.me"), self.login("reset.me")
        self.assertEqual(self.admin.post("/api/users/%d/password" % uid, {"password": "abc"}).status, 422)
        self.assertEqual(c1.get("/api/me").status, 200)  # a refused reset changes nothing
        new = lan_password()
        res = self.admin.post("/api/users/%d/password" % uid, {"password": new})
        self.assertEqual(res.status, 200)
        self.assertEqual(res.json["revokedSessions"], 2)
        self.assertEqual(c1.get("/api/me").status, 401)
        self.assertEqual(c2.get("/api/me").status, 401)
        self.assertEqual(self.srv.client().post("/api/login", {"username": "reset.me", "password": old}).status, 401)
        self.login("reset.me", new)

    def test_admin_own_password_keeps_current_session_only(self):
        self.create("admin.two", "admin")
        a1, a2 = self.login("admin.two"), self.login("admin.two")
        my_id = a1.get("/api/me").json["user"]["id"]
        new = lan_password()
        res = a1.post("/api/users/%d/password" % my_id, {"password": new})
        self.assertEqual(res.json["revokedSessions"], 1)
        self.assertEqual(a1.get("/api/me").status, 200)
        self.assertEqual(a2.get("/api/me").status, 401)
        self.srv.passwords["admin.two"] = new

    def test_self_lockout_and_last_admin_protection(self):
        owner_id = self.user_id("owner")
        self.assertEqual(self.admin.put("/api/users/%d" % owner_id, {"active": False}).json["error"], "self-lockout")
        self.assertEqual(self.admin.put("/api/users/%d" % owner_id, {"role": "manager"}).json["error"], "self-lockout")
        self.assertEqual(self.admin.put("/api/users/%d" % owner_id, {"displayName": "Սեփականատեր"}).status, 200)
        # with two Admins one may demote the other; the last active Admin can never be removed
        other = self.create("admin.three", "admin").json["user"]["id"]
        self.assertEqual(self.admin.put("/api/users/%d" % other, {"role": "manager"}).status, 200)
        db = sqlite3.connect(os.path.join(self.srv.data_dir, "tablebook.db"))
        admins = db.execute("SELECT COUNT(*) FROM users WHERE role='admin' AND active=1").fetchone()[0]
        db.close()
        self.assertGreaterEqual(admins, 1)
        self.assertEqual(self.admin.put("/api/users/999999", {"active": False}).status, 404)
        self.assertEqual(self.admin.post("/api/users/999999/password", {"password": lan_password()}).status, 404)


class SetupAdminTest(unittest.TestCase):
    def test_one_time_owner_setup(self):
        srv = LanServer()
        try:
            srv.add_user("boss", "manager")
            res = srv.cli("setup-admin", "owner", "--password-stdin", stdin="abc\n")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("Nothing was changed", res.stdout + res.stderr)
            res = srv.cli("setup-admin", "boss", "--password-stdin", stdin=lan_password() + "\n")
            self.assertNotEqual(res.returncode, 0)  # existing user name
            pw = lan_password()
            res = srv.cli("setup-admin", "Owner", "--display-name", "Սեփականատեր", "--password-stdin", stdin=pw + "\n")
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertNotIn(pw, res.stdout + res.stderr)  # never echoed
            res = srv.cli("setup-admin", "second", "--password-stdin", stdin=lan_password() + "\n")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("already exists", res.stdout + res.stderr)
            res = srv.cli("add-user", "x-admin", "--role", "admin", "--password-stdin", stdin=lan_password() + "\n")
            self.assertNotEqual(res.returncode, 0)  # add-user cannot create Admins
            srv.passwords["owner"] = pw
            srv.start()
            self.assertNotIn("No Admin account yet", "".join(srv.output))
            me = srv.client()
            me.login("owner")
            info = me.get("/api/me").json
            self.assertEqual((info["user"]["role"], info["user"]["displayName"], info["testMode"]), ("admin", "Սեփականատեր", False))
        finally:
            srv.cleanup()


class MigrationTest(unittest.TestCase):
    V1_USERS = ("CREATE TABLE users_v1(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, "
                "role TEXT NOT NULL CHECK(role IN ('staff','kitchen')), pw_hash TEXT NOT NULL, created_at TEXT NOT NULL)")

    def test_v1_database_is_upgraded_without_data_loss(self):
        srv = LanServer()
        try:
            srv.add_user("oldstaff", "manager")
            srv.add_user("oldcook", "kitchen")
            srv.start()
            staff = srv.client()
            staff.login("oldstaff")
            tables = staff.get("/api/tables").json["tables"]
            token = re.search(r"t=([\w-]+)", tables[2]["url"]).group(1)
            guest = srv.client()
            order = guest.post("/api/guest/orders", {"items": [{"itemId": "salmon", "qty": 2}], "note": "v1"},
                               headers={"X-Table-Token": token, "Idempotency-Key": key()}).json["order"]
            menu_rev = staff.get("/api/menu").json["revision"]
            srv.stop()
            # turn the database back into the Phase 4 v1 shape (staff|kitchen, no mode, schema_version 1)
            db = sqlite3.connect(os.path.join(srv.data_dir, "tablebook.db"))
            db.executescript("PRAGMA foreign_keys=OFF; BEGIN; " + self.V1_USERS + "; "
                             "INSERT INTO users_v1 SELECT id, CASE username WHEN 'oldstaff' THEN 'OldStaff' ELSE username END, "
                             "CASE role WHEN 'manager' THEN 'staff' ELSE role END, pw_hash, created_at FROM users; "
                             "DROP TABLE users; ALTER TABLE users_v1 RENAME TO users; "
                             "UPDATE meta SET value='1' WHERE key='schema_version'; DELETE FROM meta WHERE key='mode'; COMMIT;")
            before = {t: db.execute("SELECT COUNT(*) FROM %s" % t).fetchone()[0]
                      for t in ("orders", "order_items", "items", "categories", "dining_tables", "sessions", "idempotency")}
            tokens = db.execute("SELECT token FROM dining_tables ORDER BY id").fetchall()
            db.close()

            srv.start()
            self.assertIn("Database upgraded to v2", "".join(srv.output))
            backups = glob.glob(os.path.join(srv.data_dir, "tablebook.v1-backup-*.db"))
            self.assertEqual(len(backups), 1)
            b = sqlite3.connect(backups[0])
            self.assertEqual(sorted(r[0] for r in b.execute("SELECT role FROM users")), ["kitchen", "staff"])
            b.close()
            db = sqlite3.connect(os.path.join(srv.data_dir, "tablebook.db"))
            after = {t: db.execute("SELECT COUNT(*) FROM %s" % t).fetchone()[0] for t in before}
            self.assertEqual(after, before)
            self.assertEqual(db.execute("SELECT token FROM dining_tables ORDER BY id").fetchall(), tokens)
            rows = dict(db.execute("SELECT username, role FROM users").fetchall())
            self.assertEqual(rows, {"oldstaff": "manager", "oldcook": "kitchen"})
            meta = dict(db.execute("SELECT key, value FROM meta").fetchall())
            self.assertEqual((meta["schema_version"], meta["mode"]), ("4", "real"))
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
            db.close()
            # existing session and passwords keep working; staff -> manager keeps the same rights
            self.assertEqual(staff.get("/api/me").json["user"]["role"], "manager")
            self.assertEqual(staff.get("/api/tables").status, 200)
            srv.client().login("oldcook")
            self.assertEqual(srv.client().post("/api/login", {"username": "OLDSTAFF", "password": srv.passwords["oldstaff"]}).status, 200)
            self.assertIn(order["number"], [o["number"] for o in staff.get("/api/orders").json["orders"]])
            self.assertEqual(staff.get("/api/menu").json["revision"], menu_rev)
            srv.stop()
            srv.start()  # a second start does not migrate again
            self.assertNotIn("Database upgraded", "".join(srv.output))
            self.assertEqual(len(glob.glob(os.path.join(srv.data_dir, "tablebook.v1-backup-*.db"))), 1)
        finally:
            srv.cleanup()


class TestModeIsolationTest(unittest.TestCase):
    def run_cli(self, *args):
        return subprocess.run([sys.executable, SERVER] + list(args), capture_output=True, text=True, encoding="utf-8", timeout=30)

    def test_short_passwords_only_in_test_mode(self):
        srv = LanServer(test_mode=True)
        try:
            srv.add_user("tadmin", "admin", password="a")
            self.assertNotEqual(srv.cli("add-user", "toolong", "--role", "waiter", "--password-stdin",
                                        stdin="x" * 21 + "\n").returncode, 0)
            srv.add_user("t20", "waiter", password="y" * 20)
            srv.start()
            out = "".join(srv.output)
            self.assertIn("TEST MODE", out)
            admin = srv.client()
            admin.login("tadmin")
            self.assertTrue(admin.get("/api/me").json["testMode"])
            self.assertTrue(srv.client().get("/api/health").json["testMode"])
            self.assertEqual(admin.get("/api/users").json["policy"], {"mode": "test", "testMode": True, "minLength": 1, "maxLength": 20, "kinds": 0})
            for pw, status in (("1", 201), ("x" * 20, 201), ("x" * 21, 422), ("", 422)):
                res = admin.post("/api/users", {"username": "tm" + key()[:6], "role": "kitchen", "password": pw})
                self.assertEqual(res.status, status, len(pw))
            uid = admin.post("/api/users", {"username": "tm.reset", "role": "waiter", "password": "q"}).json["user"]["id"]
            self.assertEqual(admin.post("/api/users/%d/password" % uid, {"password": "z"}).status, 200)
            c = srv.client()
            self.assertEqual(c.post("/api/login", {"username": "tm.reset", "password": "z"}).status, 200)
        finally:
            srv.cleanup()

    def test_lan_mode_cli_lengths(self):
        srv = LanServer()
        try:
            for pw in ("a", "abc", "y" * 13, "y" * 20):
                res = srv.cli("add-user", "real.short", "--role", "waiter", "--password-stdin", stdin=pw + "\n")
                self.assertNotEqual(res.returncode, 0, pw)
                self.assertIn("4–12", res.stderr)
            res = srv.cli("setup-admin", "realowner", "--password-stdin", stdin="a\n")
            self.assertNotEqual(res.returncode, 0)
            res = srv.cli("setup-admin", "realowner", "--password-stdin", stdin="1234\n")
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertIn("LAN MODE: any 4-12 characters", res.stdout)
            for pw in ("aaaa", "realowner", "y" * 12, "Ծիրան"):
                self.assertEqual(srv.cli("add-user", "u" + key()[:6], "--role", "kitchen", "--password-stdin",
                                         stdin=pw + "\n").returncode, 0, pw)
            self.assertEqual(srv.cli("reset-password", "realowner", "--password-stdin", stdin="abcd\n").returncode, 0)
            self.assertNotEqual(srv.cli("reset-password", "realowner", "--password-stdin", stdin="abc\n").returncode, 0)
        finally:
            srv.cleanup()

    def test_test_mode_is_isolated(self):
        # needs its own --data folder (never server/data); checked before any database is opened
        res = self.run_cli("--test-mode", "tables")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("own new folder", res.stderr)
        real, test = LanServer(), LanServer(test_mode=True)
        try:
            real.add_user("realmgr", "manager")
            test.add_user("tadmin", "admin", password="a")
            # a real database cannot be opened in test mode, and a test database cannot be served for real
            res = self.run_cli("--data", real.data_dir, "--test-mode", "tables")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("LAN database", res.stderr)
            res = self.run_cli("--data", test.data_dir, "tables")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("TEST-MODE database", res.stderr)
            # test mode serves this computer only
            res = self.run_cli("--data", test.data_dir, "--test-mode", "serve", "--host", "0.0.0.0", "--port", "0")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("serves only this computer (--host 127.0.0.1)", res.stderr)
            # the real database was not touched by the refused attempts
            db = sqlite3.connect(os.path.join(real.data_dir, "tablebook.db"))
            self.assertEqual(dict(db.execute("SELECT key, value FROM meta").fetchall())["mode"], "real")
            self.assertEqual([r[0] for r in db.execute("SELECT username FROM users")], ["realmgr"])
            db.close()
        finally:
            real.cleanup()
            test.cleanup()


class DemoModeTest(unittest.TestCase):
    """Explicit local demo mode: any 1-12 character password for every role, with hashing, rate limits,
    permissions and separate data unchanged. Real deployments keep the strong policy."""

    def run_cli(self, *args, env=None):
        return subprocess.run([sys.executable, SERVER] + list(args), capture_output=True, text=True, encoding="utf-8",
                              timeout=30, env=env)

    def test_any_short_password_for_every_role(self):
        srv = LanServer(demo_mode=True)
        try:
            srv.add_user("demoadmin", "admin", password="1")                # Admin: one character
            srv.add_user("demomgr", "manager", password="password")         # a common word is fine here
            srv.add_user("demowait", "waiter", password="demowait")         # even the user name
            srv.add_user("democook", "kitchen", password="aaaaaaaaaaaa")    # 12 identical characters
            res = srv.cli("add-user", "toolong", "--role", "waiter", "--password-stdin", stdin="x" * 13 + "\n")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("1–12", res.stderr)
            res = srv.cli("add-user", "gen.demo", "--role", "kitchen", "--generate")
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertEqual(len(re.search(r"shown once\): (\S+)", res.stdout).group(1)), 12)
            self.assertEqual(srv.cli("reset-password", "demoadmin", "--password-stdin", stdin="Ա\n").returncode, 0)
            srv.passwords["demoadmin"] = "Ա"
            srv.start()
            self.assertIn("DEMO MODE", "".join(srv.output))
            admin = srv.client()
            admin.login("demoadmin")
            info = admin.get("/api/me").json
            self.assertEqual((info["dataMode"], info["testMode"], info["user"]["role"]), ("demo", False, "admin"))
            self.assertEqual(srv.client().get("/api/health").json["dataMode"], "demo")
            self.assertEqual(admin.get("/api/users").json["policy"],
                             {"mode": "demo", "testMode": False, "minLength": 1, "maxLength": 12, "kinds": 0})
            for name in ("demomgr", "demowait", "democook"):
                srv.client().login(name)
            # API: every role, including Admin, accepts 1-12 characters; 13 or empty are refused
            for role, pw, status in (("admin", "x", 201), ("manager", "12345", 201), ("waiter", "q w e", 201),
                                     ("kitchen", "Ծ" * 12, 201), ("waiter", "y" * 13, 422), ("kitchen", "", 422)):
                res = admin.post("/api/users", {"username": "d" + key()[:7], "role": role, "password": pw})
                self.assertEqual(res.status, status, (role, len(pw)))
            uid = admin.post("/api/users", {"username": "d.reset", "role": "waiter", "password": "a"}).json["user"]["id"]
            waiter = srv.client()
            self.assertEqual(waiter.post("/api/login", {"username": "d.reset", "password": "a"}).status, 200)
            self.assertEqual(admin.post("/api/users/%d/password" % uid, {"password": "b"}).json["revokedSessions"], 1)
            self.assertEqual(waiter.get("/api/me").status, 401)  # sessions still revoked on reset
            # passwords are still hashed with PBKDF2
            db = sqlite3.connect(os.path.join(srv.data_dir, "tablebook.db"))
            hashes = dict(db.execute("SELECT username, pw_hash FROM users").fetchall())
            mode = db.execute("SELECT value FROM meta WHERE key='mode'").fetchone()[0]
            db.close()
            self.assertEqual(mode, "demo")
            self.assertTrue(all(h.startswith("pbkdf2_sha256$310000$") for h in hashes.values()))
            self.assertNotIn("password", hashes["demomgr"])
            # role permissions are unchanged
            wait = srv.client()
            wait.login("demowait")
            self.assertEqual(wait.get("/api/users").status, 403)
            self.assertEqual(wait.get("/api/tables").status, 403)
            cook = srv.client()
            cook.login("democook")
            menu = cook.get("/api/menu").json
            self.assertEqual(cook.put("/api/menu", {"menu": menu["menu"], "revision": menu["revision"]}).status, 403)
            mgr = srv.client()
            mgr.login("demomgr")
            self.assertEqual(mgr.get("/api/tables").status, 200)
            self.assertEqual(mgr.get("/api/users").status, 403)
            # rate limiting is unchanged: 5 failures lock the account, even for the right password
            c = srv.client()
            codes = [c.post("/api/login", {"username": "demowait", "password": "w%d" % i}).status for i in range(5)]
            self.assertEqual(codes, [401] * 5)
            self.assertEqual(c.post("/api/login", {"username": "demowait", "password": "demowait"}).status, 429)
        finally:
            srv.cleanup()

    def test_demo_data_is_separate_and_local(self):
        real, test, demo = LanServer(), LanServer(test_mode=True), LanServer(demo_mode=True)
        try:
            real.add_user("realmgr", "manager")
            test.add_user("tadmin", "admin", password="t")
            demo.add_user("dadmin", "admin", password="d")
            refused = (
                ("--data", real.data_dir, "--demo-mode", "tables"),   # real database in demo mode
                ("--data", demo.data_dir, "tables"),                  # demo database served for real
                ("--data", demo.data_dir, "--test-mode", "tables"),   # demo and test data stay apart
                ("--data", test.data_dir, "--demo-mode", "tables"),
                ("--data", os.path.join(os.path.dirname(SERVER), "data"), "--demo-mode", "tables"),  # the real folder
            )
            for args in refused:
                res = self.run_cli(*args)
                self.assertNotEqual(res.returncode, 0, args)
            res = self.run_cli("--demo-mode", "--test-mode", "tables")
            self.assertNotEqual(res.returncode, 0)  # the modes cannot be combined
            # a real folder configured through TABLEBOOK_DATA can never be used as demo data
            env = dict(os.environ, TABLEBOOK_DATA=real.data_dir)
            res = self.run_cli("--data", real.data_dir, "--demo-mode", "tables", env=env)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("own data", res.stderr)
            # local only: --host 0.0.0.0 is refused, and the default host is 127.0.0.1
            res = self.run_cli("--data", demo.data_dir, "--demo-mode", "serve", "--host", "0.0.0.0", "--port", "0")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("serves only this computer", res.stderr)
            proc = subprocess.Popen([sys.executable, "-u", SERVER, "--data", demo.data_dir, "--demo-mode", "serve", "--port", "0"],
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8")
            try:
                out = []
                for _ in range(40):
                    line = proc.stdout.readline()
                    out.append(line)
                    if not line or line.startswith("READY"):
                        break
                text = "".join(out)
                self.assertIn("bound to localhost only", text)
                self.assertNotIn("Staff on the LAN", text)
            finally:
                proc.terminate()
                proc.wait(10)
                proc.stdout.close()
            # the LAN database stays LAN and keeps its own 4-12 rule (demo's 1-character passwords do not apply)
            db = sqlite3.connect(os.path.join(real.data_dir, "tablebook.db"))
            self.assertEqual(dict(db.execute("SELECT key, value FROM meta").fetchall())["mode"], "real")
            db.close()
            res = real.cli("reset-password", "realmgr", "--password-stdin", stdin="1\n")
            self.assertNotEqual(res.returncode, 0)
            res = real.cli("setup-admin", "realowner", "--password-stdin", stdin="abc\n")
            self.assertNotEqual(res.returncode, 0)
        finally:
            for s in (real, test, demo):
                s.cleanup()


class ExistingAccountsTest(unittest.TestCase):
    def test_existing_long_passwords_keep_working(self):
        """Accounts created under the earlier strong policy keep their passwords: the rule applies only when a
        password is set, never at login, and no stored hash is rewritten."""
        srv = LanServer()
        try:
            srv.add_user("owner", "admin", password="1234")
            old = {"veteran": strong_password(), "oldcook": "Aa1!" + "z" * 40}  # longer than 12
            db = sqlite3.connect(os.path.join(srv.data_dir, "tablebook.db"))
            stamp = "2026-01-01T00:00:00Z"
            for name, pw in old.items():
                db.execute("INSERT INTO users(username, display_name, role, pw_hash, active, created_at, updated_at, "
                           "pw_changed_at) VALUES (?,?,?,?,1,?,?,?)",
                           (name, name, "manager" if name == "veteran" else "kitchen",
                            tablebook_server.hash_password(pw), stamp, stamp, stamp))
            db.commit()
            hashes = dict(db.execute("SELECT username, pw_hash FROM users").fetchall())
            db.close()
            srv.start()
            for name, pw in old.items():
                srv.passwords[name] = pw
                c = srv.client()
                c.login(name)
                self.assertEqual(c.get("/api/me").json["user"]["username"], name)
            srv.stop()
            db = sqlite3.connect(os.path.join(srv.data_dir, "tablebook.db"))
            after = dict(db.execute("SELECT username, pw_hash FROM users").fetchall())
            db.close()
            self.assertEqual(after, hashes)
        finally:
            srv.cleanup()


class InternetModeTest(unittest.TestCase):
    """Internet deployments keep a separate, strong password policy and their own data."""

    def run_cli(self, *args):
        return subprocess.run([sys.executable, SERVER] + list(args), capture_output=True, text=True, encoding="utf-8",
                              timeout=30)

    def test_strong_policy_and_separate_data(self):
        res = self.run_cli("--internet", "tables")  # never the default LAN folder
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("own new --data folder", res.stderr)
        self.assertNotEqual(self.run_cli("--internet", "--demo-mode", "tables").returncode, 0)
        srv, lan = LanServer(internet_mode=True), LanServer()
        try:
            for pw in ("1234", "password", "x" * 12):
                res = srv.cli("setup-admin", "netowner", "--password-stdin", stdin=pw + "\n")
                self.assertNotEqual(res.returncode, 0, pw)
            srv.add_user("netowner", "admin")
            self.assertNotEqual(srv.cli("add-user", "netcook", "--role", "kitchen", "--password-stdin",
                                        stdin="abcd\n").returncode, 0)
            res = srv.cli("add-user", "netgen", "--role", "kitchen", "--generate")
            self.assertRegex(re.search(r"shown once\): (\S+)", res.stdout).group(1), r"^[A-Za-z2-9]{16}$")
            srv.start()
            self.assertIn("INTERNET MODE", "".join(srv.output))
            admin = srv.client()
            admin.login("netowner")
            self.assertEqual(admin.get("/api/users").json["policy"],
                             {"mode": "internet", "testMode": False, "minLength": 12, "maxLength": 128, "kinds": 3})
            weak = ["a", "1234", "short1A!", "alllowercaseletters", "ALLUPPER12345", "Aa1aaaaaaaaaaa", "Password123!",
                    "MyTableBook#2026", "Qwerty!23456", "policy.user!A9", "x" * 129, "Tab\tle12345A!"]
            for pw in weak:
                res = admin.post("/api/users", {"username": "policy.user", "role": "waiter", "password": pw})
                self.assertEqual(res.status, 422, pw)
            res = admin.post("/api/users", {"username": "policy.user", "role": "waiter", "password": "Ծիրան-Sun-2026!"})
            self.assertEqual(res.status, 201)
            uid = res.json["user"]["id"]
            self.assertEqual(admin.post("/api/users/%d/password" % uid, {"password": "abcd"}).status, 422)
            # behind a reverse proxy on this computer: forwarded requests are accepted in internet mode only
            res = srv.client().get("/api/health", headers={"X-Forwarded-For": "203.0.113.9"})
            self.assertEqual((res.status, res.json["dataMode"]), (200, "internet"))
            # internet and LAN databases never open under each other's policy
            lan.add_user("lanowner", "admin", password="1234")
            res = self.run_cli("--data", lan.data_dir, "--internet", "tables")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("LAN database", res.stderr)
            res = self.run_cli("--data", srv.data_dir, "tables")
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("INTERNET database", res.stderr)
            self.assertIn("--internet", res.stderr)
        finally:
            srv.cleanup()
            lan.cleanup()


if __name__ == "__main__":
    unittest.main(verbosity=2)
