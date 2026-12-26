"""Guest accounts: validation, unique email, login, rate limits, isolation from staff, migration. Synthetic data only."""
import concurrent.futures
import glob
import os
import sqlite3
import sys
import unittest
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import LanServer  # noqa: E402

PASSWORD = "synthetic-pass-1"


def person(**over):
    return dict({"firstName": "Թեստ", "lastName": "Հյուրյան", "email": "guest@example.com", "phone": "+374 91 000-000",
                 "password": PASSWORD}, **over)


class Base(unittest.TestCase):
    def setUp(self):
        self.srv = LanServer()
        self.addCleanup(self.srv.cleanup)
        self.srv.add_user("mgr", "manager")
        self.srv.start()

    def register(self, client=None, **over):
        return (client or self.srv.client()).post("/api/customer/register", person(**over))

    def login(self, client=None, email="guest@example.com", password=PASSWORD):
        return (client or self.srv.client()).post("/api/customer/login", {"email": email, "password": password})

    def db(self):
        db = sqlite3.connect(os.path.join(self.srv.data_dir, "tablebook.db"))
        self.addCleanup(db.close)
        return db


class CustomerApiTest(Base):
    def test_register_login_logout(self):
        c = self.srv.client()
        res = self.register(c, email="  Guest@Example.COM ")
        self.assertEqual(res.status, 201, res.text)
        expected = {"firstName": "Թեստ", "lastName": "Հյուրյան", "email": "guest@example.com", "phone": "+37491000000"}
        self.assertEqual(res.json, {"customer": expected})  # no id, hash or token in the answer
        cookie = res.headers["set-cookie"]
        for part in ("tb_customer=", "HttpOnly", "SameSite=Strict", "Path=/", "Max-Age=43200"):  # 12 hours
            self.assertIn(part, cookie)
        self.assertEqual(c.get("/api/customer/me").json["customer"], expected)
        old = c.cookie
        self.assertEqual(c.post("/api/customer/logout").status, 200)
        c.cookie = old
        self.assertIsNone(c.get("/api/customer/me").json["customer"])  # the session is gone on the server too
        self.assertIsNone(self.srv.client().get("/api/customer/me").json["customer"])
        self.assertEqual(self.login(c, email="GUEST@example.com").status, 200)
        self.assertEqual(c.get("/api/customer/me").json["customer"], expected)
        row = self.db().execute("SELECT pw_hash, created_at FROM customers").fetchone()
        self.assertTrue(row[0].startswith("pbkdf2_sha256$310000$"))
        self.assertNotIn(PASSWORD, row[0])
        self.assertRegex(row[1], r"^\d{4}-\d\d-\d\dT.*Z$")
        token = c.cookie.split("=", 1)[1]
        self.assertNotIn(token, [r[0] for r in self.db().execute("SELECT token_hash FROM customer_sessions")])

    def test_profile_page_needs_a_live_guest_session(self):
        guest, other = self.srv.client(), self.srv.client()
        def redirected(client, **kw):
            res = client.get("/profile.html", **kw)
            return (res.status, res.headers.get("location"), res.headers["cache-control"]) == (302, "/login.html", "no-store")
        self.assertTrue(redirected(guest))
        staff = self.srv.client()
        staff.login("mgr")
        self.assertTrue(redirected(staff))  # a staff session is not a guest session
        self.assertTrue(redirected(guest, headers={"Cookie": staff.cookie.replace("tb_session", "tb_customer")}))
        self.register(guest)
        self.register(other, email="other@example.com")
        page = guest.get("/profile.html")
        self.assertEqual(page.status, 200)
        self.assertNotIn("guest@example.com", page.text)  # personal data comes only from the API
        for client, email in ((guest, "guest@example.com"), (other, "other@example.com")):
            res = client.get("/api/customer/me")
            self.assertEqual(res.json["customer"]["email"], email)
            self.assertEqual(set(res.json["customer"]), {"firstName", "lastName", "email", "phone"})
            self.assertEqual(res.headers["cache-control"], "no-store")
        copied = guest.cookie
        self.assertEqual(guest.post("/api/customer/logout").status, 200)
        self.assertTrue(redirected(guest, headers={"Cookie": copied}))  # an old copy of the cookie is useless
        self.assertEqual(self.db().execute("SELECT COUNT(*) FROM customer_sessions").fetchone()[0], 1)
        self.assertEqual(other.get("/profile.html").status, 200)  # only this session ended
        db = self.db()
        db.execute("UPDATE customer_sessions SET expires_at = 1")
        db.commit()
        self.assertTrue(redirected(other))

    def test_sessions_expire_after_12_hours(self):
        c = self.srv.client()
        self.register(c)
        db = self.db()
        created, expires = db.execute("SELECT created_at, expires_at FROM customer_sessions").fetchone()
        self.assertAlmostEqual(expires - created, 12 * 3600, delta=1)
        db.execute("UPDATE customer_sessions SET expires_at = 1")
        db.commit()
        self.assertIsNone(c.get("/api/customer/me").json["customer"])

    def test_validation(self):
        bad = [("firstName", v) for v in ("", "   ", None, 5, "x" * 51, "a\nb", "123", "a\ud83d")]
        bad += [("lastName", ""), ("lastName", "x" * 51)]
        bad += [("email", v) for v in ("", "a", "a@b", "a b@example.com", "a@@example.com", "a@example..com", ".a@example.com",
                                       "a..b@example.com", "a@-example.com", "a@example.com\n.x", "x" * 65 + "@example.com",
                                       "a@example.com, b@example.com", None, ["a@example.com"])]
        bad += [("phone", v) for v in ("", "1234567", "1" * 16, "+374abc91000000", "٠٩١٠٠٠٠٠٠", "0910+00000", None, 91000000)]
        bad += [("password", v) for v in ("", "1234567", "x" * 129, "abc\ndefgh", "abcdefg\ud83d", None, 12345678)]
        for field, value in bad:
            res = self.register(**{field: value})
            self.assertEqual(res.status, 422, (field, value, res.text))
            self.assertEqual(list(res.json["fields"]), [field], (field, value))
        res = self.srv.client().post("/api/customer/register", {})
        self.assertEqual(set(res.json["fields"]), {"firstName", "lastName", "email", "phone", "password"})
        self.assertEqual(self.srv.client().post("/api/customer/register", []).status, 422)
        self.assertEqual(self.db().execute("SELECT COUNT(*) FROM customers").fetchone()[0], 0)
        # limits are inclusive; spaces in a password are kept
        for i, (phone, password) in enumerate((("12345678", " 8 chars"), ("+" + "1" * 15, "գաղտնաբառ"), ("(091) 00.00-00", "x" * 128))):
            email = "edge%d@example.com" % i
            self.assertEqual(self.register(email=email, phone=phone, password=password).status, 201, phone)
            self.assertEqual(self.login(email=email, password=password).status, 200)

    def test_sql_text_is_plain_data(self):
        name = "Robert'); DROP TABLE customers;--"
        self.assertEqual(self.register(firstName=name).json["customer"]["firstName"], name)
        self.assertEqual(self.login(email="' OR 1=1 --", password=PASSWORD).status, 401)
        self.assertEqual(self.login().status, 200)

    def test_duplicate_email(self):
        self.assertEqual(self.register().status, 201)
        res = self.register(email="GUEST@EXAMPLE.com", password="another-pass-2")
        self.assertEqual((res.status, res.json["error"], list(res.json["fields"])), (409, "email-taken", ["email"]))
        self.assertNotIn("set-cookie", res.headers)
        self.assertEqual(self.login(password="another-pass-2").status, 401)  # the first account is unchanged
        with concurrent.futures.ThreadPoolExecutor(5) as pool:
            together = list(pool.map(lambda _: self.register(email="race@example.com").status, range(5)))
        self.assertEqual(sorted(together), [201, 409, 409, 409, 409])

    def test_login_failures_and_limits_do_not_touch_staff(self):
        self.register()
        wrong, unknown = self.login(password="wrong-pass"), self.login(email="nobody@example.com")
        self.assertEqual((wrong.status, wrong.json), (401, unknown.json))  # does not reveal which emails exist
        for _ in range(4):
            self.assertEqual(self.login(password="wrong-pass").status, 401)
        self.assertEqual(self.login().status, 429)  # locked even with the right password
        self.assertEqual(self.register(email="other@example.com").status, 201)
        self.assertEqual(self.login(email="other@example.com").status, 200)
        for i in range(30):
            last = self.login(email="n%d@example.com" % i)
        self.assertEqual(last.status, 429)
        self.assertEqual(self.login(email="other@example.com").status, 429)  # the device limit
        self.srv.client().login("mgr")  # staff on the same address still sign in
        for i in range(12):
            res = self.register(email="bulk%d@example.com" % i)
        self.assertEqual(res.status, 429)

    def test_csrf_and_unknown_routes(self):
        c = self.srv.client()
        self.assertEqual(c.post("/api/customer/register", person(), csrf=False).status, 403)
        self.assertEqual(c.post("/api/customer/login", {}, headers={"Origin": "http://evil.example"}).status, 403)
        self.assertEqual(c.get("/api/customer/list").status, 404)
        self.assertEqual(c.get("/api/customer/register").status, 404)


class CustomerIsolationTest(Base):
    STAFF_API = [("GET", "/api/me"), ("GET", "/api/users"), ("POST", "/api/users"), ("PUT", "/api/users/1"),
                 ("POST", "/api/users/1/password"), ("GET", "/api/menu"), ("PUT", "/api/menu"), ("POST", "/api/media"),
                 ("GET", "/api/orders"), ("POST", "/api/orders/1/status"), ("GET", "/api/tables"),
                 ("GET", "/api/tables/1/qr.svg"), ("POST", "/api/tables/1/rotate"), ("POST", "/api/tables/1/active"),
                 ("GET", "/api/reservations"), ("POST", "/api/reservations"), ("PUT", "/api/reservations/x"),
                 ("POST", "/api/reservations/x/status"), ("POST", "/api/reservations/import"),
                 ("PUT", "/api/booking-settings"), ("GET", "/print-qr")]

    def test_customer_never_reaches_staff_api(self):
        c = self.srv.client()
        self.assertEqual(self.register(c).status, 201)
        token = c.cookie.split("=", 1)[1]
        for cookie in (c.cookie, "tb_session=" + token, "tb_session=%s; tb_customer=%s" % (token, token)):
            for method, path in self.STAFF_API:
                res = c.request(method, path, body=None if method == "GET" else {}, headers={"Cookie": cookie})
                self.assertEqual(res.status, 401, (method, path, res.text[:120]))
        # customer credentials are not staff credentials, and the reverse
        self.assertEqual(c.post("/api/login", {"username": "guest@example.com", "password": PASSWORD}).status, 401)
        self.assertEqual(self.login(email="mgr", password=self.srv.passwords["mgr"]).status, 401)
        self.assertEqual(self.db().execute("SELECT COUNT(*) FROM users").fetchone()[0], 1)

    def test_staff_and_customer_sessions_are_independent(self):
        staff, guest = self.srv.client(), self.srv.client()
        staff.login("mgr")
        self.register(guest)
        self.assertIsNone(staff.get("/api/customer/me").json["customer"])
        both = "%s; %s" % (staff.cookie, guest.cookie)
        self.assertEqual(staff.get("/api/me", headers={"Cookie": both}).json["user"]["username"], "mgr")
        self.assertEqual(guest.get("/api/customer/me", headers={"Cookie": both}).json["customer"]["email"], "guest@example.com")
        self.assertEqual(self.srv.client().post("/api/customer/logout", headers={"Cookie": both}).status, 200)
        self.assertEqual(staff.get("/api/me").status, 200)  # guest sign-out leaves the staff session alone

    def test_qr_ordering_with_and_without_account(self):
        staff = self.srv.client()
        staff.login("mgr")
        token = staff.get("/api/tables").json["tables"][0]["url"].split("t=")[1]
        guest = self.srv.client()
        self.register(guest)
        for client in (self.srv.client(), guest):
            res = client.post("/api/guest/orders", {"items": [{"itemId": "caesar", "qty": 1}]},
                              headers={"X-Table-Token": token, "Idempotency-Key": uuid.uuid4().hex})
            self.assertEqual(res.status, 201, res.text)
        # an account is not a table: ordering still needs the QR code
        self.assertEqual(guest.post("/api/guest/orders", {"items": [{"itemId": "caesar", "qty": 1}]},
                                    headers={"Idempotency-Key": uuid.uuid4().hex}).status, 403)


class CustomerMigrationTest(unittest.TestCase):
    def test_v3_database_is_backed_up_and_upgraded(self):
        srv = LanServer()
        self.addCleanup(srv.cleanup)
        srv.add_user("mgr", "manager")
        path = os.path.join(srv.data_dir, "tablebook.db")
        db = sqlite3.connect(path)
        db.executescript("DROP TABLE customer_sessions; DROP TABLE customers; "
                         "UPDATE meta SET value = '3' WHERE key = 'schema_version';"
                         "INSERT INTO reservations(id, table_id, date, time, duration, start_abs, end_abs, guests, name, phone, "
                         "notes, status, created_at, source, rev) VALUES ('keep', 5, '2030-01-01', '13:00', 90, 1, 91, 2, "
                         "'Test', '', '', 'reserved', '2026-01-01T00:00:00Z', 'app', 1);")
        old = ("users", "dining_tables", "items", "categories", "restaurant", "orders", "reservations", "booking_settings")
        before = {t: db.execute("SELECT * FROM %s ORDER BY 1" % t).fetchall() for t in old}
        db.close()
        srv.start()
        self.assertIn("Database upgraded to v4", "".join(srv.output))
        backups = glob.glob(os.path.join(srv.data_dir, "tablebook.v3-backup-*.db"))
        self.assertEqual(len(backups), 1)
        saved, db = sqlite3.connect(backups[0]), sqlite3.connect(path)
        for t in old:
            self.assertEqual(db.execute("SELECT * FROM %s ORDER BY 1" % t).fetchall(), before[t], t)
            self.assertEqual(saved.execute("SELECT * FROM %s ORDER BY 1" % t).fetchall(), before[t], t)
        self.assertIsNone(saved.execute("SELECT 1 FROM sqlite_master WHERE name = 'customers'").fetchone())
        saved.close()
        db.close()
        c = srv.client()
        self.assertEqual(c.post("/api/customer/register", person()).status, 201)
        srv.stop()
        srv.start()  # the account and its session survive a restart; no second migration
        self.assertNotIn("upgraded", "".join(srv.output))
        self.assertEqual(c.get("/api/customer/me").json["customer"]["email"], "guest@example.com")
        self.assertEqual(len(glob.glob(os.path.join(srv.data_dir, "*backup*"))), 1)


if __name__ == "__main__":
    unittest.main()
