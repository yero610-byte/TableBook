"""LAN pilot API tests: python -m unittest tests/lan/test_api.py  (or tests/lan/run_lan_tests.py)

Every test talks HTTP to the real server process; data is synthetic and lives in a temp folder."""
import base64
import concurrent.futures
import os
import re
import sqlite3
import sys
import unittest
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import LanServer  # noqa: E402

PNG_1PX = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


def key():
    return uuid.uuid4().hex


def token_of(url):
    return re.search(r"[?&]t=([A-Za-z0-9_-]+)", url).group(1)


class LanApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = LanServer()
        cls.srv.add_user("staff1", "manager")
        cls.srv.add_user("cook1", "kitchen")
        cls.srv.start()
        cls.staff = cls.srv.client()
        cls.staff.login("staff1")
        cls.kitchen = cls.srv.client()
        cls.kitchen.login("cook1")
        cls.tables = cls.staff.get("/api/tables").json["tables"]

    @classmethod
    def tearDownClass(cls):
        cls.srv.cleanup()

    # ---------- helpers
    def guest(self, table_index=0):
        c = self.srv.client()
        c.table_token = token_of(self.tables_now()[table_index]["url"])
        return c

    def tables_now(self):
        return self.staff.get("/api/tables").json["tables"]

    def order(self, guest, items, idem=None, note=""):
        return guest.post("/api/guest/orders", {"items": items, "note": note},
                          headers={"X-Table-Token": guest.table_token, "Idempotency-Key": idem or key()})

    def set_available(self, item_id, available):
        data = self.staff.get("/api/menu").json
        for it in data["menu"]["items"]:
            if it["id"] == item_id:
                it["available"] = available
        res = self.staff.put("/api/menu", {"menu": data["menu"], "revision": data["revision"]})
        self.assertEqual(res.status, 200, res.text)

    # ---------- static files and headers
    def test_static_whitelist(self):
        anon = self.srv.client()
        for path in ("/", "/index.html", "/menu.html", "/style.css", "/lan.js", "/assets/menu/bruschetta.jpg"):
            self.assertEqual(anon.get(path).status, 200, path)
        for path in ("/server/tablebook_server.py", "/server/data/tablebook.db", "/.git/config", "/tablebook.db",
                     "/server/seed_menu.json", "/README.md", "/tests/run_tests.py", "/%2e%2e/README.md",
                     "/assets/../server/qr.py", "/..%5cserver%5cqr.py", "/media/../tablebook.db"):
            self.assertIn(anon.get(path).status, (400, 404), path)

    def test_lan_injection_and_security_headers(self):
        anon = self.srv.client()
        res = anon.get("/menu.html")
        self.assertIn('<meta name="tablebook-backend" content="lan">', res.text)
        self.assertIn('<script src="lan.js"></script>', res.text)
        csp = res.headers["content-security-policy"]
        self.assertIn("default-src 'self'", csp)
        self.assertIn("frame-ancestors 'self'", csp)
        self.assertNotIn("unsafe-eval", csp)
        self.assertEqual(res.headers["x-content-type-options"], "nosniff")
        self.assertEqual(res.headers["referrer-policy"], "no-referrer")
        # the file on disk (= GitHub Pages) is not changed
        with open(os.path.join(os.path.dirname(__file__), "..", "..", "menu.html"), encoding="utf-8") as f:
            self.assertNotIn("tablebook-backend", f.read())

    def test_host_header_rebinding_refused(self):
        anon = self.srv.client()
        self.assertEqual(anon.get("/api/health", headers={"Host": "evil.example:%d" % self.srv.port}).status, 421)
        self.assertEqual(anon.get("/api/health", headers={"Host": "8.8.8.8"}).status, 421)
        self.assertEqual(anon.get("/api/health", headers={"Host": "localhost:%d" % self.srv.port}).status, 200)
        self.assertEqual(anon.get("/api/health", headers={"Host": "192.168.1.20:8000"}).status, 200)

    def test_csrf_checks(self):
        g = self.guest()
        body = {"items": [{"itemId": "caesar", "qty": 1}]}
        hdr = {"X-Table-Token": g.table_token, "Idempotency-Key": key()}
        self.assertEqual(g.post("/api/guest/orders", body, headers=hdr, csrf=False).status, 403)
        self.assertEqual(g.post("/api/guest/orders", body, headers=dict(hdr, **{"Content-Type": "text/plain"})).status, 415)
        self.assertEqual(g.post("/api/guest/orders", body, headers=dict(hdr, Origin="http://evil.example")).status, 403)
        # staff cookie + cross-site origin is refused too
        res = self.staff.post("/api/tables/1/rotate", headers={"Origin": "http://evil.example"})
        self.assertEqual(res.status, 403)

    # ---------- authentication and roles
    def test_unauthorized_access(self):
        anon = self.srv.client()
        for method, path in (("GET", "/api/me"), ("GET", "/api/menu"), ("GET", "/api/orders"), ("GET", "/api/tables"),
                             ("GET", "/api/tables/1/qr.svg"), ("PUT", "/api/menu"), ("POST", "/api/media"),
                             ("POST", "/api/orders/1/status"), ("POST", "/api/tables/1/rotate")):
            res = anon.request(method, path, body={} if method != "GET" else None)
            self.assertEqual(res.status, 401, (method, path, res.text))
        self.assertEqual(anon.get("/print-qr").status, 401)
        # a guest table token is not a staff credential
        g = self.guest()
        self.assertEqual(g.get("/api/orders", headers={"X-Table-Token": g.table_token}).status, 401)

    def test_kitchen_role_limits(self):
        k = self.kitchen
        self.assertEqual(k.get("/api/me").json["user"]["role"], "kitchen")
        self.assertEqual(k.get("/api/orders").status, 200)
        self.assertEqual(k.get("/api/menu").status, 200)
        data = k.get("/api/menu").json
        self.assertEqual(k.put("/api/menu", {"menu": data["menu"], "revision": data["revision"]}).status, 403)
        self.assertEqual(k.get("/api/tables").status, 403)
        self.assertEqual(k.post("/api/tables/1/rotate").status, 403)
        self.assertEqual(k.post("/api/media", {"dataUrl": "data:image/png;base64," + base64.b64encode(PNG_1PX).decode()}).status, 403)
        self.assertEqual(k.get("/print-qr").status, 401)

    def test_session_cookie_flags_logout_and_tampering(self):
        c = self.srv.client()
        res = c.login("staff1")
        cookie = res.headers["set-cookie"]
        for flag in ("HttpOnly", "SameSite=Strict", "Path=/"):
            self.assertIn(flag, cookie)
        self.assertEqual(c.get("/api/me").status, 200)
        good = c.cookie
        c.cookie = good[:-4] + ("AAAA" if not good.endswith("AAAA") else "BBBB")
        self.assertEqual(c.get("/api/me").status, 401)
        c.cookie = 'tb_session="; bad'
        self.assertEqual(c.get("/api/me").status, 401)
        self.assertEqual(c.post("/api/logout").status, 200)  # malformed cookie must not crash logout
        c.cookie = good
        self.assertEqual(c.post("/api/logout").status, 200)
        c.cookie = good  # the old cookie is revoked server-side
        self.assertEqual(c.get("/api/me").status, 401)

    def test_bad_password(self):
        c = self.srv.client()
        res = c.post("/api/login", {"username": "staff1", "password": "wrong-password-123"})
        self.assertEqual(res.status, 401)
        res = c.post("/api/login", {"username": "nobody", "password": "wrong-password-123"})
        self.assertEqual(res.status, 401)

    # ---------- table tokens
    def test_table_tokens_unguessable(self):
        tokens = [token_of(t["url"]) for t in self.tables]
        self.assertEqual(len(tokens), len(set(tokens)))
        self.assertTrue(all(len(t) >= 32 for t in tokens))
        g = self.guest(2)
        res = g.get("/api/guest/session", headers={"X-Table-Token": g.table_token})
        self.assertEqual(res.status, 200)
        self.assertEqual(res.json["table"]["name"], self.tables[2]["name"])
        self.assertGreater(len(res.json["menu"]["items"]), 10)

    def test_invalid_inactive_and_rotated_tokens(self):
        anon = self.srv.client()
        for bad in ("", "x", "1", "A" * 32):
            res = anon.get("/api/guest/session", headers={"X-Table-Token": bad})
            self.assertEqual(res.status, 403, bad)
        # deactivate table 6
        g = self.guest(5)
        self.assertEqual(self.staff.post("/api/tables/6/active", {"active": False}).status, 200)
        self.assertEqual(g.get("/api/guest/session", headers={"X-Table-Token": g.table_token}).status, 403)
        self.assertEqual(self.order(g, [{"itemId": "caesar", "qty": 1}]).status, 403)
        self.assertEqual(self.staff.post("/api/tables/6/active", {"active": True}).status, 200)
        self.assertEqual(g.get("/api/guest/session", headers={"X-Table-Token": g.table_token}).status, 200)
        # rotate table 7: the old QR stops working, the new one works
        g7 = self.guest(6)
        res = self.staff.post("/api/tables/7/rotate")
        self.assertEqual(res.status, 200)
        self.assertEqual(g7.get("/api/guest/session", headers={"X-Table-Token": g7.table_token}).status, 403)
        new = token_of(res.json["url"])
        self.assertNotEqual(new, g7.table_token)
        self.assertEqual(g7.get("/api/guest/session", headers={"X-Table-Token": new}).status, 200)

    # ---------- order validation
    def test_client_prices_are_ignored(self):
        g = self.guest(1)
        res = self.order(g, [{"itemId": "ribeye", "qty": 2, "price": 1, "name": "free steak"}], note="  pls  ")
        self.assertEqual(res.status, 201, res.text)
        o = res.json["order"]
        self.assertEqual(o["total"], 2 * 18900)
        self.assertEqual(o["items"][0]["price"], 18900)
        self.assertNotEqual(o["items"][0]["name"], "free steak")
        self.assertEqual(o["note"], "pls")
        self.assertEqual(o["tableName"], self.tables[1]["name"])
        self.assertNotIn("id", o)  # guests get an opaque tracking id only
        self.assertGreaterEqual(len(o["tracking"]), 20)

    def test_order_validation_errors(self):
        g = self.guest(1)
        self.assertEqual(self.order(g, [{"itemId": "no-such-dish", "qty": 1}]).status, 422)
        self.assertEqual(self.order(g, [{"itemId": "caesar", "qty": 0}]).status, 422)
        self.assertEqual(self.order(g, [{"itemId": "caesar", "qty": 51}]).status, 422)
        self.assertEqual(self.order(g, [{"itemId": "caesar", "qty": 1.5}]).status, 422)
        self.assertEqual(self.order(g, [{"itemId": "caesar", "qty": True}]).status, 422)
        self.assertEqual(self.order(g, [{"itemId": "caesar", "qty": "2"}]).status, 422)
        self.assertEqual(self.order(g, []).status, 422)
        self.assertEqual(self.order(g, [{"itemId": "caesar", "qty": 1}] * 31).status, 422)
        self.assertEqual(self.order(g, [{"itemId": "caesar", "qty": 50}] * 5).status, 422)  # > 200 portions
        self.assertEqual(self.order(g, [{"itemId": "caesar", "qty": 1}], note="x" * 301).status, 422)
        res = g.post("/api/guest/orders", {"items": [{"itemId": "caesar", "qty": 1}]}, headers={"X-Table-Token": g.table_token})
        self.assertEqual(res.status, 400)
        self.assertEqual(res.json["error"], "idempotency-key-required")
        res = self.order(g, [{"itemId": "caesar", "qty": 1}], idem="short")
        self.assertEqual(res.status, 400)
        res = g.request("POST", "/api/guest/orders", raw=b"{not json",
                        headers={"X-Table-Token": g.table_token, "Idempotency-Key": key()})
        self.assertEqual(res.status, 400)

    def test_unavailable_item_rejected(self):
        g = self.guest(3)
        self.set_available("panna-cotta", False)
        try:
            before = len(self.staff.get("/api/orders").json["orders"])
            res = self.order(g, [{"itemId": "caesar", "qty": 1}, {"itemId": "panna-cotta", "qty": 1}])
            self.assertEqual(res.status, 409)
            self.assertEqual(res.json["error"], "unavailable")
            self.assertEqual(len(res.json["items"]), 1)
            self.assertEqual(len(self.staff.get("/api/orders").json["orders"]), before)  # nothing half-created
        finally:
            self.set_available("panna-cotta", True)
        self.assertEqual(self.order(g, [{"itemId": "panna-cotta", "qty": 1}]).status, 201)

    # ---------- idempotency / duplicate taps
    def test_idempotent_replay(self):
        g = self.guest(4)
        k = key()
        items = [{"itemId": "cappuccino", "qty": 2}]
        first = self.order(g, items, idem=k)
        second = self.order(g, items, idem=k)
        self.assertEqual(first.status, 201)
        self.assertEqual(second.status, 200)
        self.assertTrue(second.json["replayed"])
        self.assertEqual(first.json["order"]["number"], second.json["order"]["number"])
        self.assertEqual(first.json["order"]["tracking"], second.json["order"]["tracking"])
        mismatch = self.order(g, [{"itemId": "cappuccino", "qty": 3}], idem=k)
        self.assertEqual(mismatch.status, 409)
        self.assertEqual(mismatch.json["error"], "idempotency-mismatch")

    def test_concurrent_duplicate_taps_create_one_order(self):
        g = self.guest(8)
        k = key()
        items = [{"itemId": "lemonade", "qty": 1}]
        with concurrent.futures.ThreadPoolExecutor(20) as pool:
            results = list(pool.map(lambda _: self.order(g, items, idem=k), range(20)))
        statuses = sorted(r.status for r in results)
        self.assertEqual(statuses.count(201), 1, statuses)
        self.assertEqual(statuses.count(200), 19, statuses)
        self.assertEqual(len({r.json["order"]["number"] for r in results}), 1)
        orders = [o for o in self.staff.get("/api/orders").json["orders"]
                  if o["tableId"] == self.tables[8]["id"] and o["items"][0]["itemId"] == "lemonade"]
        self.assertEqual(len(orders), 1)

    def test_concurrent_different_orders_get_unique_numbers(self):
        guests = [self.guest(i % 10) for i in range(12)]
        with concurrent.futures.ThreadPoolExecutor(12) as pool:
            results = list(pool.map(lambda g: self.order(g, [{"itemId": "brandy", "qty": 1}]), guests))
        self.assertTrue(all(r.status == 201 for r in results), [r.status for r in results])
        numbers = sorted(r.json["order"]["number"] for r in results)
        self.assertEqual(len(set(numbers)), 12)
        self.assertEqual(numbers, list(range(numbers[0], numbers[0] + 12)))

    # ---------- status synchronisation
    def test_status_flow_and_guest_sync(self):
        g = self.guest(9)
        created = self.order(g, [{"itemId": "tataki", "qty": 1}]).json["order"]
        hdr = {"X-Table-Token": g.table_token}
        staff_view = [o for o in self.kitchen.get("/api/orders").json["orders"] if o["number"] == created["number"]][0]
        oid = staff_view["id"]
        self.assertEqual(staff_view["status"], "new")
        rev0 = self.kitchen.get("/api/orders").json["rev"]
        # skipping steps is refused
        self.assertEqual(self.kitchen.post("/api/orders/%s/status" % oid, {"from": "new", "to": "ready"}).status, 422)
        res = self.kitchen.post("/api/orders/%s/status" % oid, {"from": "new", "to": "preparing"})
        self.assertEqual(res.status, 200)
        self.assertGreater(self.kitchen.get("/api/orders").json["rev"], rev0)
        # a second device with a stale view gets 409 plus the current order
        stale = self.staff.post("/api/orders/%s/status" % oid, {"from": "new", "to": "preparing"})
        self.assertEqual(stale.status, 409)
        self.assertEqual(stale.json["order"]["status"], "preparing")
        self.assertEqual(g.get("/api/guest/orders/" + created["tracking"], headers=hdr).json["order"]["status"], "preparing")
        for a, b in (("preparing", "ready"), ("ready", "served")):
            self.assertEqual(self.staff.post("/api/orders/%s/status" % oid, {"from": a, "to": b}).status, 200)
        self.assertEqual(g.get("/api/guest/orders/" + created["tracking"], headers=hdr).json["order"]["status"], "served")
        self.assertEqual(self.staff.post("/api/orders/%s/status" % oid, {"from": "served", "to": "ready"}).status, 200)
        self.assertEqual(self.staff.post("/api/orders/%s/status" % oid, {"from": "ready", "to": "bogus"}).status, 422)
        self.assertEqual(self.staff.post("/api/orders/999999/status", {"from": "new", "to": "preparing"}).status, 404)

    def test_other_table_cannot_read_order(self):
        g1, g2 = self.guest(0), self.guest(1)
        created = self.order(g1, [{"itemId": "halloumi", "qty": 1}]).json["order"]
        self.assertEqual(g2.get("/api/guest/orders/" + created["tracking"], headers={"X-Table-Token": g2.table_token}).status, 404)
        self.assertEqual(g1.get("/api/guest/orders/" + created["tracking"], headers={"X-Table-Token": g1.table_token}).status, 200)
        self.assertEqual(g1.get("/api/guest/orders/" + created["tracking"]).status, 403)

    # ---------- menu editing
    def test_menu_update_validation_and_conflict(self):
        data = self.staff.get("/api/menu").json
        menu, rev = data["menu"], data["revision"]
        bad_cases = []
        for mutate in (lambda m: m["items"][0].update(price=-5), lambda m: m["items"][0].update(price=12.5),
                       lambda m: m["items"][0].update(image="data:image/png;base64,AAAA"),
                       lambda m: m["items"][0].update(image="../server/data/tablebook.db"),
                       lambda m: m["items"][0].update(categoryId="nope"),
                       lambda m: m["items"][0].update(name=""),
                       lambda m: m["items"].append(dict(m["items"][0]))):
            m = {**menu, "items": [dict(i) for i in menu["items"]]}
            mutate(m)
            bad_cases.append(self.staff.put("/api/menu", {"menu": m, "revision": rev}).status)
        self.assertEqual(bad_cases, [422] * len(bad_cases))
        menu["items"][1]["price"] = 4999
        ok = self.staff.put("/api/menu", {"menu": menu, "revision": rev})
        self.assertEqual(ok.status, 200, ok.text)
        self.assertEqual(ok.json["revision"], rev + 1)
        stale = self.staff.put("/api/menu", {"menu": menu, "revision": rev})
        self.assertEqual(stale.status, 409)
        self.assertEqual(stale.json["revision"], rev + 1)
        # new price is used by the server for guest orders
        g = self.guest(2)
        o = self.order(g, [{"itemId": menu["items"][1]["id"], "qty": 1}]).json["order"]
        self.assertEqual(o["total"], 4999)
        self.assertEqual(self.srv.client().get("/api/public/menu").json["revision"], rev + 1)

    def test_media_upload(self):
        good = "data:image/png;base64," + base64.b64encode(PNG_1PX).decode()
        res = self.staff.post("/api/media", {"dataUrl": good})
        self.assertEqual(res.status, 201, res.text)
        path = res.json["path"]
        self.assertRegex(path, r"^media/[0-9a-f]{64}\.png$")
        img = self.srv.client().get("/" + path)
        self.assertEqual(img.status, 200)
        self.assertEqual(img.body, PNG_1PX)
        fake = "data:image/png;base64," + base64.b64encode(b"<script>alert(1)</script>").decode()
        self.assertEqual(self.staff.post("/api/media", {"dataUrl": fake}).status, 422)
        self.assertEqual(self.staff.post("/api/media", {"dataUrl": "data:image/svg+xml;base64,PHN2Zz4="}).status, 422)
        # the uploaded image can be used in the menu
        data = self.staff.get("/api/menu").json
        data["menu"]["items"][2]["image"] = path
        self.assertEqual(self.staff.put("/api/menu", {"menu": data["menu"], "revision": data["revision"]}).status, 200)

    def test_qr_svg_and_print_page(self):
        res = self.staff.get("/api/tables/3/qr.svg")
        self.assertEqual(res.status, 200)
        self.assertTrue(res.headers["content-type"].startswith("image/svg+xml"))
        self.assertIn("<svg", res.text)
        page = self.staff.get("/print-qr")
        self.assertEqual(page.status, 200)
        self.assertGreaterEqual(page.text.count("<svg"), 9)
        try:
            import cv2
            import numpy as np
        except ImportError:
            self.skipTest("opencv not installed: QR decode check skipped")
        url = [t for t in self.tables_now() if t["id"] == 3][0]["url"]
        self.assertEqual(qr_decode(cv2, svg_to_image(res.text, np)), url)

    def test_qr_codes_for_random_table_links_decode(self):
        """Tokens are random, so every table gets a different symbol: check many of them."""
        try:
            import cv2
            import numpy as np
        except ImportError:
            self.skipTest("opencv not installed: QR decode check skipped")
        sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "server"))
        import qr
        import secrets
        for i in range(60):
            url = "http://192.168.%d.%d:%d/menu.html?t=%s" % (i % 256, 1 + i % 250, 8000 + i, secrets.token_urlsafe(24))
            self.assertEqual(qr_decode(cv2, svg_to_image(qr.to_svg(url), np)), url)


def qr_decode(cv2, img):
    """Decode with OpenCV's more robust detector when available (the classic one misses ~3-5% of
    valid symbols, including ones from reference encoders), falling back to the classic detector."""
    detectors = [cv2.QRCodeDetectorAruco()] if hasattr(cv2, "QRCodeDetectorAruco") else []
    detectors.append(cv2.QRCodeDetector())
    for detector in detectors:
        text = detector.detectAndDecode(img)[0]
        if text:
            return text
    return ""


def svg_to_image(svg, np, scale=8):
    size = int(re.search(r'viewBox="0 0 (\d+) (\d+)"', svg).group(1))
    img = np.full((size * scale, size * scale), 255, np.uint8)
    for x, y in re.findall(r"M(\d+),(\d+)h1v1h-1z", svg):
        x, y = int(x), int(y)
        img[y * scale:(y + 1) * scale, x * scale:(x + 1) * scale] = 0
    return img


class LanLifecycleTest(unittest.TestCase):
    """Separate server instances: restart persistence, first start accounts, rate limits."""

    def test_restart_persistence(self):
        srv = LanServer()
        try:
            srv.add_user("staff1", "manager")
            srv.start()
            staff = srv.client()
            staff.login("staff1")
            table = staff.get("/api/tables").json["tables"][0]
            guest = srv.client()
            hdr = {"X-Table-Token": token_of(table["url"])}
            created = guest.post("/api/guest/orders", {"items": [{"itemId": "salmon", "qty": 1}]},
                                 headers=dict(hdr, **{"Idempotency-Key": key()})).json["order"]
            srv.stop()
            srv.start()
            self.assertEqual(staff.get("/api/me").status, 200)  # session survives a restart
            numbers = [o["number"] for o in staff.get("/api/orders").json["orders"]]
            self.assertIn(created["number"], numbers)
            self.assertEqual(guest.get("/api/guest/orders/" + created["tracking"], headers=hdr).status, 200)
            self.assertEqual(token_of(staff.get("/api/tables").json["tables"][0]["url"]), token_of(table["url"]))
        finally:
            srv.cleanup()

    def test_first_start_has_no_default_accounts(self):
        srv = LanServer()
        try:
            srv.start()
            out = "".join(srv.output)
            self.assertIn("No Admin account yet", out)
            self.assertIn("setup-admin", out)
            self.assertNotIn("password:", out)  # no passwords are generated or printed any more
            db = sqlite3.connect(os.path.join(srv.data_dir, "tablebook.db"))
            self.assertEqual(db.execute("SELECT COUNT(*) FROM users").fetchone()[0], 0)
            db.close()
            self.assertEqual(srv.client().post("/api/login", {"username": "staff", "password": "x" * 12}).status, 401)
        finally:
            srv.cleanup()

    def test_cli_password_rules_and_reset(self):
        srv = LanServer()
        try:
            for weak in ("abc", "x" * 13):  # main LAN mode: any 4-12 characters
                res = srv.cli("add-user", "weak", "--role", "waiter", "--password-stdin", stdin=weak + "\n")
                self.assertNotEqual(res.returncode, 0, weak)
            srv.add_user("staff1", "manager")
            srv.start()
            c = srv.client()
            c.login("staff1")
            new = "N3w-" + uuid.uuid4().hex[:8]
            self.assertEqual(srv.cli("reset-password", "staff1", "--password-stdin", stdin=new + "\n").returncode, 0)
            self.assertEqual(c.get("/api/me").status, 401)  # sessions revoked
            srv.passwords["staff1"] = new
            c.login("staff1")
        finally:
            srv.cleanup()

    def test_password_reset_lifts_lockout_without_restart(self):
        srv = LanServer()
        try:
            srv.add_user("staff1", "manager")
            srv.add_user("staff2", "manager")
            srv.start()
            c = srv.client()
            for i in range(5):
                self.assertEqual(c.post("/api/login", {"username": "staff1", "password": "wrong-%d-password" % i}).status, 401)
            self.assertEqual(c.post("/api/login", {"username": "staff1", "password": srv.passwords["staff1"]}).status, 429)
            # another account on the same device is not locked by staff1's failures
            c2 = srv.client()
            c2.login("staff2")
            new = "Rs" + uuid.uuid4().hex[:8]
            self.assertEqual(srv.cli("reset-password", "staff1", "--password-stdin", stdin=new + "\n").returncode, 0)
            srv.passwords["staff1"] = new
            c.login("staff1")  # same running server, no restart
            self.assertEqual(c.get("/api/me").json["user"]["username"], "staff1")
        finally:
            srv.cleanup()

    def test_generated_passwords_are_easy_to_copy(self):
        srv = LanServer()
        try:
            res = srv.cli("add-user", "gen1", "--role", "kitchen", "--generate")
            self.assertEqual(res.returncode, 0, res.stderr)
            pw = re.search(r"shown once\): (\S+)", res.stdout).group(1)
            self.assertRegex(pw, r"^[A-Za-z2-9]{12}$")  # LAN mode: at most 12 characters
            self.assertFalse(set(pw) & set("0O1lI-_"))
            srv.passwords["gen1"] = pw
            srv.start()
            srv.client().login("gen1")
        finally:
            srv.cleanup()

    def test_login_and_token_rate_limits(self):
        srv = LanServer()
        try:
            srv.add_user("staff1", "manager")
            srv.start()
            c = srv.client()
            codes = [c.post("/api/login", {"username": "staff1", "password": "wrong-%d-password" % i}).status for i in range(6)]
            self.assertEqual(codes[:5], [401] * 5)
            self.assertEqual(codes[5], 429)
            # even the right password is refused while locked out
            res = c.post("/api/login", {"username": "staff1", "password": srv.passwords["staff1"]})
            self.assertEqual(res.status, 429)
            codes = [c.get("/api/guest/session", headers={"X-Table-Token": "B" * 32}).status for _ in range(32)]
            self.assertEqual(codes[:30], [403] * 30)
            self.assertEqual(codes[-1], 429)
        finally:
            srv.cleanup()


if __name__ == "__main__":
    unittest.main(verbosity=2)
