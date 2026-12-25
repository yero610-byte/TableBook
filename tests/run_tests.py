"""TableBook test runner — only the Python standard library and a Chromium browser.

Serves the project over http://127.0.0.1, opens tests/index.html in headless
Edge or Chrome, waits for the page to POST its results, prints them and exits
with code 0 (all passed) or 1 (failure / timeout).

    python tests/run_tests.py            # auto-detects Edge or Chrome
    BROWSER="C:/path/to/chrome.exe" python tests/run_tests.py
"""
import functools
import http.server
import os
import shutil
import subprocess
import sys
import tempfile
import threading

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TIMEOUT = 60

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

results = {}
done = threading.Event()


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/__results":
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length", 0))
        results["text"] = self.rfile.read(length).decode("utf-8")
        self.send_response(204)
        self.end_headers()
        done.set()

    def log_message(self, *args):
        pass


def main():
    browser = next((p for p in CANDIDATES if p and os.path.exists(p)), None)
    if not browser:
        print("No Chromium browser found. Set BROWSER=/path/to/chrome.")
        return 1

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=ROOT))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = "http://127.0.0.1:%d/tests/index.html" % server.server_address[1]

    profile = tempfile.mkdtemp(prefix="tablebook-tests-")
    proc = subprocess.Popen([
        browser, "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
        "--disable-extensions", "--user-data-dir=" + profile, url,
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    try:
        finished = done.wait(TIMEOUT)
    finally:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            proc.kill()
        proc.wait(timeout=10)
        server.shutdown()
        shutil.rmtree(profile, ignore_errors=True)

    if not finished:
        print("Timed out after %ds waiting for test results (%s)" % (TIMEOUT, url))
        return 1

    text = results["text"]
    sys.stdout.reconfigure(encoding="utf-8")
    print(text)
    return 0 if "failed=0" in text.splitlines()[-1] else 1


if __name__ == "__main__":
    sys.exit(main())
