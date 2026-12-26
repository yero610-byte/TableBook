"""TableBook LAN pilot tests — Python standard library + a Chromium browser (Edge/Chrome).

    python tests/lan/run_lan_tests.py                 # API tests + browser E2E
    python tests/lan/run_lan_tests.py --api-only      # or --e2e-only, --demo-only, --sync-only, --account-only
    python tests/lan/run_lan_tests.py --shots DIR     # also save phone + kitchen screenshots

Every run uses a fresh temporary data folder, synthetic accounts with random
passwords and the real server process; nothing touches server/data.
"""
import argparse
import concurrent.futures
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
    """Every test class has its own server and data folder, so the classes run in parallel processes."""
    names = {}

    def collect(suite):
        for t in suite:
            if isinstance(t, unittest.TestCase):
                name = ".".join(t.id().split(".")[-3:-1])
                names[name] = names.get(name, 0) + 1
            else:
                collect(t)
    collect(unittest.defaultTestLoader.discover(HERE, pattern="test_*.py"))

    def run(name):
        res = subprocess.run([sys.executable, "-m", "unittest", "-v", name], cwd=HERE, capture_output=True, text=True,
                             encoding="utf-8", errors="replace", env=dict(os.environ, PYTHONIOENCODING="utf-8"))
        return name, res.returncode == 0, res.stdout + res.stderr
    ok = True
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        for name, passed, output in pool.map(run, names):
            print(output if not passed else "  ok    %s (%d tests)" % (name, names[name]), flush=True)
            ok = ok and passed
    return ok and bool(names), sum(names.values())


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


def run_sync_e2e():
    """Two separate browsers (own profile, own login) share reservations through the server."""
    browser = next((p for p in CANDIDATES if p and os.path.exists(p)), None)
    if not browser:
        print("No Chromium browser found (set BROWSER=...). Sync E2E skipped.")
        return False
    srv = LanServer()
    running, results = [], {}
    try:
        users = {"A": ("sync-manager", "manager"), "B": ("sync-waiter", "waiter")}
        for name, role in users.values():
            srv.add_user(name, role)
        srv.start()
        for role, (name, _) in users.items():
            cfg = {"role": role, "user": name, "pass": srv.passwords[name]}
            profile = tempfile.mkdtemp(prefix="tablebook-lan-sync-")
            url = srv.base + "/tests/lan/sync.html#" + quote(json.dumps(cfg))
            running.append((subprocess.Popen(browser_cmd(browser, profile, "--window-size=1300,900", url),
                                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL), profile))
        end = time.time() + E2E_TIMEOUT
        while time.time() < end and len(results) < 2:
            for role in users:
                got = srv.client().get("/__test/results?name=" + role).json["results"]
                if got:
                    results[role] = got
            time.sleep(0.5)
        checks = [r for role in sorted(results) for r in results[role]["results"]]
        manager = srv.client()
        manager.login("sync-manager")
        winners = [r for r in manager.get("/api/reservations").json["reservations"] if r["name"].startswith("Մրցավազք")]
        won = sum(1 for r in checks if r.get("won"))
        checks.append({"name": "simultaneous submit from two browsers: exactly one booking", "detail": "%d/%d" % (won, len(winners)),
                       "ok": won == 1 and len(winners) == 1})
        checks.append({"name": "both browsers finished", "ok": len(results) == 2, "detail": str(sorted(results))})
        for r in checks:
            print(("  ok    " if r["ok"] else "  FAIL  ") + r["name"] + ("" if r["ok"] else "  — " + r["detail"]))
        failed = sum(1 for r in checks if not r["ok"])
        print("Two-browser sync: passed=%d failed=%d" % (len(checks) - failed, failed))
        return failed == 0
    finally:
        for proc, profile in running:
            kill_browser(proc, profile)
        srv.cleanup()
        for _, profile in running:
            shutil.rmtree(profile, ignore_errors=True)


def run_account_e2e():
    """Guest registration, login and ordering on a 375px phone."""
    browser = next((p for p in CANDIDATES if p and os.path.exists(p)), None)
    if not browser:
        print("No Chromium browser found (set BROWSER=...). Account E2E skipped.")
        return False
    srv = LanServer(test_mode=True, extra_args=["--allow-http-guests"])
    profile = tempfile.mkdtemp(prefix="tablebook-lan-account-")
    try:
        admin_pw = srv.add_user("e2e-admin", "admin")
        srv.add_user("e2e-staff", "manager")
        srv.start()
        token, table_name = staff_table(srv, 3)
        cfg = quote(json.dumps({"token": token, "tableName": table_name, "admin": {"user": "e2e-admin", "pass": admin_pw}}))
        results = run_page(browser, profile, srv, srv.base + "/tests/lan/account.html#" + cfg, "Guest accounts")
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
    parser.add_argument("--demo-only", action="store_true")
    parser.add_argument("--sync-only", action="store_true")
    parser.add_argument("--account-only", action="store_true")
    parser.add_argument("--shots", help="folder for phone + kitchen screenshots")
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    ok = True
    everything = not (args.api_only or args.e2e_only or args.demo_only or args.sync_only or args.account_only)
    if everything or args.api_only:
        api_ok, n = run_api_tests()
        print("API tests: %d run, %s" % (n, "OK" if api_ok else "FAILED"))
        ok = ok and api_ok
    # every stage runs, even if an earlier one failed
    if everything or args.e2e_only:
        ok = run_e2e(args.shots)[0] and ok
    if everything or args.demo_only:
        ok = run_demo_e2e() and ok
    if everything or args.sync_only:
        ok = run_sync_e2e() and ok
    if everything or args.account_only:
        ok = run_account_e2e() and ok
    print("ALL PASSED" if ok else "SOME TESTS FAILED")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
