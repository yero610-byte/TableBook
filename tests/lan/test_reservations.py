"""Shared reservations: migration, atomic overlap prevention, permissions, sync and the legacy import."""
import concurrent.futures
import copy
import glob
import json
import os
import sqlite3
import sys
import threading
import unittest
import uuid
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(HERE)), "server"))
from harness import LanServer  # noqa: E402
import reservations as rules  # noqa: E402


def day(offset):
    return (datetime.now() + timedelta(days=offset)).strftime("%Y-%m-%d")


def booking(**over):
    return dict({"name": "Թեստ Հյուր", "phone": "+374 91 000000", "date": day(3), "time": "13:00", "duration": 90,
                 "guests": 2, "tableId": 5, "notes": ""}, **over)


def legacy(rid, **over):
    return dict(dict(booking(), id=rid, status="reserved", createdAt="2026-01-02T10:00:00.000Z"), **over)


def around_the_clock(settings):
    """Open 23h59 a day, starting three hours ago, so tests that seat guests «now» work at any hour."""
    opening = (datetime.now().hour - 3) % 24
    doc = copy.deepcopy(settings)
    doc["hours"] = [{"closed": False, "open": "%02d:00" % opening, "close": "%02d:59" % ((opening + 23) % 24)} for _ in range(7)]
    return doc


class Base(unittest.TestCase):
    def setUp(self):
        self.srv = LanServer()
        self.addCleanup(self.srv.cleanup)
        for name, role in (("boss", "admin"), ("mgr", "manager"), ("wait1", "waiter"), ("cook", "kitchen")):
            self.srv.add_user(name, role)
        self.srv.start()
        self.c = {}
        for name in ("boss", "mgr", "wait1", "cook"):
            self.c[name] = self.srv.client()
            self.c[name].login(name)
        self.mgr = self.c["mgr"]

    def state(self, query=""):
        res = self.mgr.get("/api/reservations" + query)
        self.assertEqual(res.status, 200, res.text)
        return res.json

    def create(self, client=None, key=None, **over):
        return (client or self.mgr).post("/api/reservations", booking(**over),
                                         headers={"Idempotency-Key": key or uuid.uuid4().hex})

    def made(self, **over):
        res = self.create(**over)
        self.assertEqual(res.status, 201, res.text)
        return res.json["reservation"]

    def act(self, r, action, client=None):
        return (client or self.mgr).post("/api/reservations/%s/status" % r["id"], {"action": action, "version": r["version"]})

    def set_settings(self, change):
        s = self.state()
        return self.mgr.put("/api/booking-settings", {"settings": change(copy.deepcopy(s["settings"])), "revision": s["settingsRevision"]})

    def do_import(self, rows, client=None, **extra):
        return (client or self.mgr).post("/api/reservations/import", dict({"reservations": rows}, **extra))


class ReservationApiTest(Base):
    def test_lifecycle_and_history(self):
        self.assertEqual(self.set_settings(around_the_clock).status, 200)
        r = self.made()
        self.assertEqual((r["status"], r["version"]), ("reserved", 1))
        res = self.mgr.put("/api/reservations/" + r["id"], dict(booking(tableId=6, time="14:00", notes="պատուհան"), version=1))
        self.assertEqual((res.status, res.json["reservation"]["tableId"], res.json["reservation"]["version"]), (200, 6, 2), res.text)
        self.create(tableId=5)  # the old slot is free again
        # a stale edit or a second tap never overwrites the newer version
        self.assertEqual(self.mgr.put("/api/reservations/" + r["id"], dict(booking(), version=1)).json["error"], "conflict")
        r = res.json["reservation"]
        self.assertEqual(self.act(r, "noshow").json["error"], "invalid-transition")  # not started yet
        self.assertEqual(self.act(r, "arrive").json["error"], "invalid-transition")  # not today
        self.assertEqual(self.act(r, "cancel").json["reservation"]["status"], "cancelled")
        self.assertEqual(self.act(r, "cancel").status, 409)
        self.assertEqual(self.create(tableId=6, time="14:00").status, 201)  # cancelled bookings free the slot
        # walk-in: seated at once by the server's clock; one party per table
        walk = self.create(mode="walkin", tableId=1, phone="", date="2020-01-01", time="00:00")
        self.assertEqual((walk.status, walk.json["reservation"]["status"]), (201, "seated"), walk.text)
        self.assertNotEqual(walk.json["reservation"]["date"], "2020-01-01")
        self.assertEqual(self.create(mode="walkin", tableId=1, phone="").json["error"], "overlap")
        done = self.act(walk.json["reservation"], "release")
        self.assertEqual(done.json["reservation"]["status"], "completed")
        self.assertEqual(self.mgr.put("/api/reservations/" + done.json["reservation"]["id"],
                                      dict(booking(), version=2)).json["error"], "invalid-transition")

    def test_no_show_undo_and_arrival(self):
        self.assertEqual(self.set_settings(around_the_clock).status, 200)
        start = datetime.now() - timedelta(minutes=20)
        row = legacy("started1", date=start.strftime("%Y-%m-%d"), time=start.strftime("%H:%M"))
        self.assertEqual(self.do_import([row], dryRun=False, include=["started1"]).json["counts"], {"imported": 1})
        r = self.state()["reservations"][0]
        r = self.act(r, "noshow").json["reservation"]
        self.assertEqual(r["status"], "noshow")
        self.assertIn("noShowAt", r)
        walk = self.create(mode="walkin", tableId=5, phone="").json["reservation"]  # no-show frees the table
        self.assertEqual(self.act(r, "undo-noshow").json["error"], "overlap")
        self.act(walk, "release")
        r = self.act(r, "undo-noshow").json["reservation"]
        self.assertEqual(r["status"], "reserved")
        self.assertNotIn("noShowAt", r)
        self.assertEqual(self.act(r, "arrive").json["reservation"]["status"], "seated")

    def test_validation(self):
        for over in ({"name": "Ա"}, {"phone": "123"}, {"phone": ""}, {"guests": 5}, {"guests": 0}, {"tableId": 99},
                     {"time": "08:00"}, {"time": "22:30"}, {"date": day(-1)}, {"date": "2026-02-30"}, {"time": "25:00"},
                     {"duration": 0}, {"duration": "90"}, {"guests": True}, {"name": "x" * 61}, {"name": "ok \ud83d"}):
            self.assertEqual(self.create(**over).status, 422, over)
        self.assertEqual(self.create(key="short").status, 400)
        self.assertEqual(self.mgr.post("/api/reservations", [], headers={"Idempotency-Key": uuid.uuid4().hex}).status, 422)
        self.assertEqual(self.state()["reservations"], [])
        self.assertEqual(self.mgr.post("/api/reservations/nope/status", {"action": "cancel", "version": 1}).status, 404)

    def test_overnight_overlap_across_midnight(self):
        def night(s):
            s["hours"] = [{"closed": False, "open": "18:00", "close": "02:00"} for _ in range(7)]
            return s
        self.assertEqual(self.set_settings(night).status, 200)
        self.made(date=day(3), time="23:30", duration=120)
        self.assertEqual(self.create(date=day(4), time="00:30", duration=60).json["error"], "overlap")
        self.assertEqual(self.create(date=day(4), time="01:30", duration=60).status, 422)  # after closing
        self.assertEqual(self.create(date=day(4), time="00:30", duration=60, tableId=6).status, 201)
        self.assertEqual(self.create(date=day(4), time="01:30", duration=30).status, 201)  # touching is allowed

    def test_idempotent_create(self):
        key = uuid.uuid4().hex
        first, again = self.create(key=key), self.create(key=key)
        self.assertEqual((first.status, again.status), (201, 200))
        self.assertEqual(first.json["reservation"]["id"], again.json["reservation"]["id"])
        self.assertEqual(self.create(key=key, guests=3).json["error"], "idempotency-mismatch")
        self.assertEqual(len(self.state()["reservations"]), 1)

    def test_permissions(self):
        r = self.made()
        settings = self.state()
        anon = self.srv.client()
        other = {"boss": 15, "mgr": 16, "wait1": 17, "cook": 18}
        for name, client in list(self.c.items()) + [("anon", anon)]:
            front = {"cook": 403, "anon": 401}.get(name)
            manage = 403 if name == "wait1" else front
            self.assertEqual(client.get("/api/reservations").status, front or 200, name)
            self.assertEqual(self.create(client, tableId=7, time="%d:00" % other.get(name, 19), duration=60).status, front or 201, name)
            self.assertEqual(client.put("/api/reservations/" + r["id"], dict(booking(), version=99)).status, front or 409, name)
            self.assertEqual(self.act(dict(r, version=99), "cancel", client).status, front or 409, name)
            self.assertEqual(self.do_import([], client).status, manage or 200, name)
            self.assertEqual(client.put("/api/booking-settings", {"settings": settings["settings"], "revision": 99}).status,
                             manage or 409, name)
        self.assertEqual(self.mgr.request("POST", "/api/reservations", body=booking(), csrf=False,
                                          headers={"Idempotency-Key": uuid.uuid4().hex}).status, 403)

    def test_settings_guards(self):
        self.made(tableId=9, guests=6)

        def change(**fields):
            def apply(s):
                next(t for t in s["tables"] if t["id"] == 9).update(fields)
                return s
            return apply
        self.assertEqual(self.set_settings(change(active=False)).json["error"], "tables-in-use")
        self.assertEqual(self.set_settings(change(seats=4)).json["error"], "tables-in-use")
        self.assertEqual(self.set_settings(lambda s: dict(s, tables=[t for t in s["tables"] if t["id"] != 9])).status, 409)
        self.assertEqual(self.set_settings(lambda s: dict(s, nextTableId=1)).status, 422)
        self.assertEqual(self.set_settings(change(name="Պատշգամբ")).json["settingsRevision"], 2)
        stale = self.mgr.put("/api/booking-settings", {"settings": self.state()["settings"], "revision": 1})
        self.assertEqual((stale.status, stale.json["settingsRevision"]), (409, 2))

    def test_incremental_sync(self):
        a = self.made()
        s = self.state()
        self.assertTrue(s["full"])
        quiet = self.state("?since=%d&settings=%d" % (s["rev"], s["settingsRevision"]))
        self.assertEqual((quiet["reservations"], quiet["full"], "settings" in quiet), ([], False, False))
        self.made(tableId=6)
        self.act(a, "cancel", self.c["wait1"])
        delta = self.state("?since=%d&settings=%d" % (s["rev"], s["settingsRevision"]))
        self.assertEqual(sorted(r["status"] for r in delta["reservations"]), ["cancelled", "reserved"])
        self.assertTrue(self.state("?since=999999")["full"])  # restored backup


class ConcurrencyTest(Base):
    def race(self, jobs):
        barrier = threading.Barrier(len(jobs))

        def run(job):
            barrier.wait()
            return job()
        with concurrent.futures.ThreadPoolExecutor(len(jobs)) as pool:
            return list(pool.map(run, jobs))

    def test_same_slot_has_exactly_one_winner(self):
        """Repeated races, also between two server processes sharing one database."""
        second = LanServer(data_dir=self.srv.data_dir)
        self.addCleanup(second.cleanup)
        second.passwords = self.srv.passwords
        second.start()
        mirror = second.client()
        mirror.login("wait1")
        for i in range(10):
            clients = [self.mgr, mirror, self.c["wait1"], self.c["boss"]] if i % 2 else [self.mgr, mirror]
            # overlapping, not identical, times
            jobs = [lambda c=c, n=n: self.create(c, date=day(5 + i), time="13:%02d" % (15 * n)) for n, c in enumerate(clients)]
            results = self.race(jobs)
            self.assertEqual(sorted(r.status for r in results), [201] + [409] * (len(jobs) - 1), [r.text for r in results])
            self.assertEqual({r.json["error"] for r in results if r.status == 409}, {"overlap"})
        self.assertEqual(len(self.state()["reservations"]), 10)

    def test_many_devices_loading_at_once(self):
        for _ in range(3):
            pages = self.race([lambda: self.srv.client().get("/script.js").status] * 40)
            self.assertEqual(pages, [200] * 40)

    def test_racing_edits_and_status(self):
        a, b = self.made(tableId=5), self.made(tableId=6)
        # two bookings moved to the same free table at once
        results = self.race([lambda r=r: self.mgr.put("/api/reservations/" + r["id"], dict(booking(tableId=7), version=1))
                             for r in (a, b)])
        self.assertEqual(sorted(r.status for r in results), [200, 409])
        # the same booking cancelled on four devices at once
        c = self.made(tableId=8)
        self.assertEqual(sorted(r.status for r in self.race([lambda: self.act(c, "cancel")] * 4)), [200, 409, 409, 409])
        # double tap: one key, one booking
        key = uuid.uuid4().hex
        taps = self.race([lambda: self.create(key=key, tableId=10)] * 5)
        self.assertEqual(sorted(r.status for r in taps), [200, 200, 200, 200, 201])


class ImportTest(Base):
    def rows(self):
        return [legacy("old1", tableId="5"), legacy("old2", date=day(4), time="22:30", duration=180, tableId=6),
                legacy("old3", status="completed", date="2025-03-04", tableId=3, arrivedAt="2025-03-04T13:05:00.000Z"),
                legacy("gone", status="noshow", date="2025-03-05", tableId=11),
                legacy("demo", name="Գոհար Մարտիրոսյան", phone="+374 93 112233"),
                legacy("clash", time="13:30"), legacy("bad", date="nonsense"), "garbage", legacy("bad2", name="x \ud83d")]

    def test_preview_import_repeat(self):
        rows = self.rows()
        before = self.state()
        preview = self.do_import(rows).json
        got = {i["key"]: (i["result"], i["suggested"]) for i in preview["items"]}
        self.assertEqual(got["old1"], ("new", True))
        self.assertEqual(got["demo"][0:2], ("conflict", False))  # sample data never displaces a real booking
        self.assertEqual(got["clash"], ("conflict", False))
        self.assertEqual(got["bad"][0], "invalid")
        self.assertEqual(preview["counts"], {"new": 4, "conflict": 2, "invalid": 3})
        self.assertEqual(self.state(), before)  # the preview wrote nothing
        self.assertEqual(self.do_import(rows, dryRun=False).status, 422)  # no import without a selection
        self.assertEqual(self.state(), before)

        chosen = [i["key"] for i in preview["items"] if i["suggested"]]
        self.assertEqual(self.do_import(rows, dryRun=False, include=chosen).json["counts"],
                         {"imported": 4, "skipped": 2, "invalid": 3})
        after = self.state()
        saved = {r["id"]: r for r in after["reservations"]}
        self.assertEqual(set(saved), {"old1", "old2", "old3", "gone"})
        self.assertEqual((saved["old1"]["tableId"], saved["old1"]["createdAt"]), (5, "2026-01-02T10:00:00.000Z"))
        self.assertEqual(saved["old3"]["arrivedAt"], "2025-03-04T13:05:00.000Z")
        self.assertEqual((saved["old2"]["time"], saved["old2"]["duration"]), ("22:30", 180))
        restored = next(t for t in after["settings"]["tables"] if t["id"] == 11)
        self.assertEqual((restored["active"], after["settings"]["nextTableId"]), (False, 12))
        self.assertEqual(len(glob.glob(os.path.join(self.srv.data_dir, "tablebook.before-import-*.db"))), 1)

        # repeating the import never duplicates, overwrites or resurrects anything
        self.assertEqual(self.act(saved["old1"], "cancel").status, 200)
        current = self.state()
        again = self.do_import(rows, dryRun=False, include=chosen).json
        self.assertEqual(again["counts"].get("exists"), 4)
        self.assertNotIn("imported", again["counts"])
        self.assertEqual(self.state(), current)

    def test_concurrent_import_is_idempotent(self):
        rows = [legacy("r%d" % i, date=day(3 + i)) for i in range(50)] + [dict(legacy("x"), id=None, tableId=7)]
        keys = [i["key"] for i in self.do_import(rows).json["items"]]
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            done = list(pool.map(lambda _: self.do_import(rows, dryRun=False, include=keys), range(4)))
        self.assertEqual(sorted(r.json["counts"].get("imported", 0) for r in done), [0, 0, 0, 51])
        self.assertEqual(len(self.state()["reservations"]), 51)

    def test_settings_come_along_once(self):
        doc = around_the_clock(self.state()["settings"])
        doc["tables"].append({"id": 11, "name": "Բար", "seats": 8, "zoneId": "z1", "active": True, "deleted": False})
        doc["nextTableId"] = 12
        rows = [legacy("bar", tableId=11, guests=8)]
        self.assertEqual(self.do_import(rows, settings=doc).json["settingsStatus"], "import")
        res = self.do_import(rows, settings=doc, dryRun=False, include=["bar"])
        self.assertEqual((res.status, self.state()["settings"]), (200, doc))
        self.assertEqual(self.do_import(rows, settings=doc).json["settingsStatus"], "same")
        # another browser with a different table 11: shared settings stay, the booking is flagged, not preselected
        other = copy.deepcopy(doc)
        other["tables"][-1]["name"] = "Այգի"
        second = self.do_import([legacy("garden", tableId=11, date=day(9))], settings=other).json
        self.assertEqual((second["settingsStatus"], second["items"][0]["suggested"]), ("kept", False))
        self.assertIn("Այգի", second["items"][0]["warnings"][0])


class ReservationMigrationTest(unittest.TestCase):
    def test_v2_database_is_backed_up_and_upgraded(self):
        srv = LanServer()
        self.addCleanup(srv.cleanup)
        srv.add_user("mgr", "manager")
        path = os.path.join(srv.data_dir, "tablebook.db")
        db = sqlite3.connect(path)
        db.executescript("DROP TABLE reservation_idempotency; DROP TABLE reservations; DROP TABLE booking_settings; "
                         "DELETE FROM meta WHERE key = 'reservation_rev'; UPDATE meta SET value = '2' WHERE key = 'schema_version';")
        old = ("users", "dining_tables", "items", "categories", "restaurant", "orders")
        before = {t: db.execute("SELECT * FROM %s ORDER BY 1" % t).fetchall() for t in old}
        db.close()
        refused = LanServer(data_dir=srv.data_dir, demo_mode=True).cli("tables")
        self.assertNotEqual(refused.returncode, 0)  # the wrong mode leaves the old database untouched
        self.assertEqual(glob.glob(os.path.join(srv.data_dir, "*backup*")), [])

        srv.start()
        self.assertIn("Database upgraded to v3", "".join(srv.output))
        backups = glob.glob(os.path.join(srv.data_dir, "tablebook.v2-backup-*.db"))
        self.assertEqual(len(backups), 1)
        copy_db = sqlite3.connect(backups[0])
        self.assertEqual(copy_db.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0], "2")
        self.assertIsNone(copy_db.execute("SELECT 1 FROM sqlite_master WHERE name='reservations'").fetchone())
        db = sqlite3.connect(path)
        for table in old:
            rows = db.execute("SELECT * FROM %s ORDER BY 1" % table).fetchall()
            self.assertEqual(rows, before[table], table)
            self.assertEqual(copy_db.execute("SELECT * FROM %s ORDER BY 1" % table).fetchall(), before[table], table)
        copy_db.close()
        self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        db.close()
        c = srv.client()
        c.login("mgr")
        made = c.post("/api/reservations", booking(), headers={"Idempotency-Key": uuid.uuid4().hex})
        self.assertEqual(made.status, 201, made.text)
        self.assertEqual(c.get("/" + os.path.basename(backups[0])).status, 404)  # backups are never served
        srv.stop()
        srv.start()  # bookings survive a restart; no second migration
        self.assertNotIn("upgraded", "".join(srv.output))
        self.assertEqual(c.get("/api/reservations").json["reservations"], [made.json["reservation"]])
        self.assertEqual(len(glob.glob(os.path.join(srv.data_dir, "*backup*"))), 1)

    def test_default_tables_match_the_browser(self):
        doc = rules.default_settings()
        self.assertEqual([t["id"] for t in doc["tables"]], list(range(1, 11)))
        self.assertEqual([t["seats"] for t in doc["tables"]], [2, 2, 2, 2, 4, 4, 4, 4, 6, 6])
        self.assertEqual(rules.clean_settings(json.loads(json.dumps(doc))), doc)


if __name__ == "__main__":
    unittest.main()
