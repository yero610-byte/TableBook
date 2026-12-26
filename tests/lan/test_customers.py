"""Guest accounts: Admin ON/OFF switch, HTTPS rule, validation, unique email, login, rate limits, isolation from staff, migration. Synthetic data only."""
import concurrent.futures
import glob
import os
import sqlite3
import subprocess
import sys
import unittest
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import ROOT, SERVER, LanServer  # noqa: E402

sys.path.insert(0, os.path.join(ROOT, "server"))
import customers  # noqa: E402

PASSWORD = "synthetic-pass-1"
SWITCH = "/api/settings/guest-accounts"
HTTPS = {"X-Forwarded-Proto": "https"}
ENDPOINTS = [("GET", "/api/customer/me"), ("POST", "/api/customer/register"), ("POST", "/api/customer/login"),
             ("POST", "/api/customer/logout"), ("GET", "/api/customer/unknown")]


def guest_server():
    """Local test server with the explicit opt-in for guest accounts over HTTP."""
    return LanServer(test_mode=True, extra_args=["--allow-http-guests"])


def person(**over):
    return dict({"firstName": "Թեստ", "lastName": "Հյուրյան", "email": "guest@example.com", "phone": "+374 91 000-000",
                 "password": PASSWORD}, **over)


class Base(unittest.TestCase):
    SWITCH_ON = True

    def setUp(self):
        self.srv = guest_server()
        self.addCleanup(self.srv.cleanup)
        self.srv.add_user("owner", "admin")
        self.srv.add_user("mgr", "manager")
        self.srv.start()
        self.admin = self.srv.client()
        self.admin.login("owner")
        if self.SWITCH_ON:
            self.assertEqual(self.switch(True).status, 200)

    def switch(self, on, client=None, **kw):
        return (client or self.admin).put(SWITCH, {"enabled": on}, **kw)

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
                 ("PUT", "/api/booking-settings"), ("GET", SWITCH), ("PUT", SWITCH), ("GET", "/print-qr")]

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
        self.assertEqual(self.db().execute("SELECT COUNT(*) FROM users").fetchone()[0], 2)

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


class GuestSwitchTest(Base):
    SWITCH_ON = False

    def refused(self, client, error, **kw):
        for method, path in ENDPOINTS:
            res = client.request(method, path, body=None if method == "GET" else person(), **kw)
            self.assertEqual((res.status, res.json["error"]), (403, error), (method, path))
            self.assertNotIn("set-cookie", res.headers)
        for page in ("login", "register", "profile", "/login"):
            res = client.get("/%s.html" % page, **kw)
            self.assertEqual((res.status, res.headers.get("location")), (302, "/menu.html"), page)
        self.assertNotIn("account.js", client.get("/menu.html", **kw).text)

    def order(self, client):
        token = self.admin.get("/api/tables").json["tables"][0]["url"].split("t=")[1]
        return client.post("/api/guest/orders", {"items": [{"itemId": "caesar", "qty": 1}]},
                           headers={"X-Table-Token": token, "Idempotency-Key": uuid.uuid4().hex}).status

    def test_off_by_default_and_disabling_ends_every_session(self):
        self.assertEqual(self.admin.get(SWITCH).json, {"enabled": False, "connection": "http-test", "closedSessions": 0})
        guest, other = self.srv.client(), self.srv.client()
        self.refused(guest, "guest-accounts-off")
        self.assertEqual(self.order(guest), 201)
        self.assertEqual(self.db().execute("SELECT COUNT(*) FROM customers").fetchone()[0], 0)
        self.assertTrue(self.switch(True).json["enabled"])
        self.assertIn("account.js", guest.get("/menu.html").text)
        self.assertEqual(self.register(guest).status, 201)
        self.assertEqual(self.register(other, email="other@example.com").status, 201)
        self.assertEqual(self.switch(True).json["closedSessions"], 0)  # no change: nobody is signed out
        self.assertIsNotNone(guest.get("/api/customer/me").json["customer"])
        res = self.switch(False)
        self.assertEqual((res.json["enabled"], res.json["closedSessions"]), (False, 2))
        self.refused(guest, "guest-accounts-off")
        self.assertEqual(self.order(guest), 201)
        self.assertEqual(self.admin.get("/api/me").status, 200)  # staff sessions stay
        self.switch(True)
        self.assertIsNone(guest.get("/api/customer/me").json["customer"])  # the old cookie does not come back to life
        self.assertEqual(self.login(guest).status, 200)  # the account itself was kept

    def test_only_admin_can_see_or_change_the_switch(self):
        for i, role in enumerate(("manager", "waiter", "kitchen")):
            name = "role%d" % i
            self.srv.add_user(name, role)
            c = self.srv.client()
            c.login(name)
            self.assertEqual(c.get(SWITCH).status, 403, role)
            self.assertEqual(self.switch(True, c).status, 403, role)
        self.assertEqual(self.switch(True, self.srv.client()).status, 401)
        self.assertEqual(self.switch(True, csrf=False).status, 403)
        for value in (1, "true", None, [True]):
            self.assertEqual(self.switch(value).status, 422, value)
        self.assertEqual(self.admin.put(SWITCH, []).status, 422)
        self.assertFalse(self.admin.get(SWITCH).json["enabled"])

    def test_switching_off_during_a_login_leaves_no_session(self):
        self.switch(True)
        self.register()
        with concurrent.futures.ThreadPoolExecutor(5) as pool:
            logins = [pool.submit(self.register, None, email="r%d@example.com" % i) for i in range(4)]
            self.assertEqual(self.switch(False).status, 200)
            for f in logins:
                self.assertIn(f.result().status, (201, 403))
        self.assertEqual(self.db().execute("SELECT COUNT(*) FROM customer_sessions").fetchone()[0], 0)
        # the second check, inside the transaction, on its own
        db = self.db()
        db.row_factory = sqlite3.Row
        with self.assertRaises(customers.ApiError):
            customers.open_session(db, 1, "x")

    def test_lan_mode_has_no_guest_accounts_without_https(self):
        srv = LanServer()
        self.addCleanup(srv.cleanup)
        srv.add_user("lanowner", "admin")
        srv.start()
        admin = srv.client()
        admin.login("lanowner")
        for headers in ({}, HTTPS):  # a device on the network cannot claim HTTPS
            self.assertIsNone(admin.get(SWITCH, headers=headers).json["connection"])
            res = admin.put(SWITCH, {"enabled": True}, headers=headers)
            self.assertEqual((res.status, res.json["error"]), (409, "https-required"))
        db = sqlite3.connect(os.path.join(srv.data_dir, "tablebook.db"))
        db.execute("INSERT INTO meta VALUES ('guest_accounts', '1')")
        db.commit()
        db.close()
        self.refused(srv.client(), "https-required", headers=HTTPS)
        self.assertEqual(admin.put(SWITCH, {"enabled": False}).status, 200)  # OFF is always possible

    def test_http_opt_in_is_refused_outside_test_mode(self):
        srv = LanServer()
        self.addCleanup(srv.cleanup)
        for flags in ([], ["--demo-mode"], ["--internet"]):
            res = subprocess.run([sys.executable, SERVER, "--data", srv.data_dir] + flags +
                                 ["serve", "--port", "0", "--allow-http-guests"], capture_output=True, text=True, timeout=30)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("--test-mode", res.stderr)

    def test_https_proxy_in_internet_mode(self):
        srv = LanServer(internet_mode=True)
        self.addCleanup(srv.cleanup)
        srv.add_user("netowner", "admin")
        srv.start()
        admin, guest = srv.client(), srv.client()
        admin.login("netowner")
        self.assertEqual(admin.put(SWITCH, {"enabled": True}).status, 409)
        self.assertEqual(admin.put(SWITCH, {"enabled": True}, headers=HTTPS).json["connection"], "https")
        for proto in (None, "http", "https, http"):
            self.refused(guest, "https-required", headers={"X-Forwarded-Proto": proto})
        res = guest.post("/api/customer/register", person(), headers=HTTPS)
        self.assertEqual(res.status, 201)
        self.assertIn("; Secure", res.headers["set-cookie"])
        self.assertEqual(guest.get("/profile.html", headers=HTTPS).status, 200)

    def test_connection_rule(self):
        for args, expected in ((("internet", "127.0.0.1", "https", False), "https"),
                               (("internet", "192.168.1.5", "https", False), None),
                               (("real", "127.0.0.1", "https", False), None),
                               (("real", "127.0.0.1", None, True), None),
                               (("demo", "127.0.0.1", None, True), None),
                               (("test", "127.0.0.1", None, False), None),
                               (("test", "127.0.0.1", None, True), "http-test")):
            self.assertEqual(customers.connection(*args), expected, args)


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
        # an upgraded pilot never opens guest accounts by itself
        self.assertEqual(srv.client().post("/api/customer/register", person()).json["error"], "guest-accounts-off")
        srv.stop()
        srv.start()  # no second migration or backup
        self.assertNotIn("upgraded", "".join(srv.output))
        self.assertEqual(len(glob.glob(os.path.join(srv.data_dir, "*backup*"))), 1)

    def test_switch_accounts_and_sessions_survive_a_restart(self):
        srv = guest_server()
        self.addCleanup(srv.cleanup)
        srv.add_user("owner", "admin")
        srv.start()
        admin, c = srv.client(), srv.client()
        admin.login("owner")
        admin.put(SWITCH, {"enabled": True})
        self.assertEqual(c.post("/api/customer/register", person()).status, 201)
        srv.stop()
        srv.start()
        self.assertEqual(c.get("/api/customer/me").json["customer"]["email"], "guest@example.com")
        srv.stop()
        srv.extra_args = []  # without the opt-in the stored ON is not enough
        srv.start()
        for method, path in ENDPOINTS:
            res = c.request(method, path, body=None if method == "GET" else person())
            self.assertEqual((res.status, res.json["error"]), (403, "https-required"), path)


if __name__ == "__main__":
    unittest.main()
