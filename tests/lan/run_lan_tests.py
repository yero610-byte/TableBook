"""TableBook LAN pilot tests — Python standard library + a Chromium browser (Edge/Chrome).

    python tests/lan/run_lan_tests.py                 # API tests + browser E2E
    python tests/lan/run_lan_tests.py --api-only
    python tests/lan/run_lan_tests.py --shots DIR     # also save phone + kitchen screenshots

Every run uses a fresh temporary data folder, synthetic accounts with random
passwords and the real server process; nothing touches server/data.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from urllib.parse import quote

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from harness import LanServer, kill_browser  # noqa: E402

CANDIDATES = [
    os.environ.get("BROWSER", ""),
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    shutil.which("google-chrome") or "",
    shutil.which("chromium") or "",
    shutil.which("microsoft-edge") or "",
]
E2E_TIMEOUT = 120


def run_api_tests():
    suite = unittest.defaultTestLoader.discover(HERE, pattern="test_*.py")
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    return result.wasSuccessful(), result.testsRun


def browser_cmd(browser, profile, *extra):
    return [browser, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
            "--disable-extensions", "--user-data-dir=" + profile] + list(extra)




def screenshot(browser, profile, url, path, size):
    if os.path.exists(path):
        os.remove(path)
    proc = subprocess.Popen(browser_cmd(browser, profile, "--hide-scrollbars", "--window-size=%d,%d" % size,
                                        "--virtual-time-budget=25000", "--screenshot=" + path, url),
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    end = time.time() + 40
    while time.time() < end and not (os.path.exists(path) and os.path.getsize(path) > 0):
        time.sleep(0.3)
    time.sleep(0.5)
    kill_browser(proc, profile)
    return os.path.exists(path)


def staff_table(srv, index):
    staff = srv.client()
    staff.login("e2e-staff")
    table = staff.get("/api/tables").json["tables"][index]
    staff.post("/api/logout")
    return re.search(r"[?&]t=([A-Za-z0-9_-]+)", table["url"]).group(1), table["name"]


def run_page(browser, profile, srv, url, label):
    proc = subprocess.Popen(browser_cmd(browser, profile, "--window-size=1720,1000", url),
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    results = None
    end = time.time() + E2E_TIMEOUT
    try:
        while time.time() < end:
            results = srv.client().get("/__test/results").json["results"]
            if results:
                break
            time.sleep(0.5)
    finally:
        kill_browser(proc, profile)
    if not results:
        print("%s timed out after %ds" % (label, E2E_TIMEOUT))
        return None
    for r in results["results"]:
        print(("  ok    " if r["ok"] else "  FAIL  ") + r["name"] + ("" if r["ok"] else "  — " + r["detail"]))
    print("%s: passed=%d failed=%d" % (label, results["passed"], results["failed"]))
    return results


def run_demo_e2e():
    """Explicit local demo mode in the browser: 1-character Admin password, short passwords for new accounts."""
    browser = next((p for p in CANDIDATES if p and os.path.exists(p)), None)
    if not browser:
        return False
    srv = LanServer(demo_mode=True)
    profile = tempfile.mkdtemp(prefix="tablebook-lan-e2e-")
    try:
        srv.add_user("demo", "admin", password="1")
        srv.start()
        cfg = {"mode": "demo", "admin": {"user": "demo", "pass": "1"}}
        results = run_page(browser, profile, srv, srv.base + "/tests/lan/e2e.html#" + quote(json.dumps(cfg)), "Demo E2E")
        return bool(results) and results["failed"] == 0 and results["passed"] > 0
    finally:
        srv.cleanup()
        shutil.rmtree(profile, ignore_errors=True)


def run_e2e(shots_dir=None):
    browser = next((p for p in CANDIDATES if p and os.path.exists(p)), None)
    if not browser:
        print("No Chromium browser found (set BROWSER=...). E2E skipped.")
        return False, 0
    srv = LanServer()
    profile = tempfile.mkdtemp(prefix="tablebook-lan-e2e-")
    try:
        admin_pw = srv.add_user("e2e-admin", "admin", password="1234")  # LAN mode: any 4-12 characters, Admin too
        staff_pw = srv.add_user("e2e-staff", "manager")
        kitchen_pw = srv.add_user("e2e-kitchen", "kitchen")
        srv.start()
        token, table_name = staff_table(srv, 3)
        cfg = {"token": token, "tableName": table_name,
               "staff": {"user": "e2e-staff", "pass": staff_pw}, "admin": {"user": "e2e-admin", "pass": admin_pw}, "kitchen": {"user": "e2e-kitchen", "pass": kitchen_pw}}
        url = srv.base + "/tests/lan/e2e.html#" + quote(json.dumps(cfg, ensure_ascii=False))
        results = run_page(browser, profile, srv, url, "E2E")
        if not results:
            return False, 0

        if shots_dir:
            os.makedirs(shots_dir, exist_ok=True)
            shot_token, shot_table = staff_table(srv, 5)
            shot_cfg = dict(cfg, mode="shot", token=shot_token, tableName=shot_table)
            path = os.path.join(os.path.abspath(shots_dir), "lan-phone-kitchen.png")
            shot_profile = tempfile.mkdtemp(prefix="tablebook-lan-shot-")
            try:
                ok = screenshot(browser, shot_profile, srv.base + "/tests/lan/e2e.html#" +
                                quote(json.dumps(shot_cfg, ensure_ascii=False)), path, (1720, 880))
            finally:
                shutil.rmtree(shot_profile, ignore_errors=True)
            print("Screenshot: %s" % (path if ok else "(failed)"))
        return results["failed"] == 0 and results["passed"] > 0, results["passed"]
    finally:
        srv.cleanup()
        shutil.rmtree(profile, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--api-only", action="store_true")
    parser.add_argument("--e2e-only", action="store_true")
    parser.add_argument("--shots", help="folder for phone + kitchen screenshots")
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    ok = True
    if not args.e2e_only:
        api_ok, n = run_api_tests()
        print("API tests: %d run, %s" % (n, "OK" if api_ok else "FAILED"))
        ok = ok and api_ok
    if not args.api_only:
        e2e_ok, _ = run_e2e(args.shots)
        demo_ok = run_demo_e2e()  # always runs, even if an earlier stage failed
        ok = ok and e2e_ok and demo_ok
    print("ALL PASSED" if ok else "SOME TESTS FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
