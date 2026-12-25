"""Test harness for the LAN pilot: runs the real server as a subprocess on a random
port with a throw-away data folder and synthetic accounts (random passwords)."""
import http.client
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SERVER = os.path.join(ROOT, "server", "tablebook_server.py")


def strong_password():
    """Random password that meets the internet policy (12+ chars, 3+ character kinds)."""
    return "Aa1!" + secrets.token_urlsafe(18)


def lan_password():
    """Random password for the main LAN mode (any 4-12 characters)."""
    return "Lp" + secrets.token_hex(4)  # 10 characters


class LanServer:
    def __init__(self, data_dir=None, extra_args=(), test_mode=False, demo_mode=False, internet_mode=False):
        self.test_mode = test_mode
        self.internet_mode = internet_mode
        self.mode_flags = (["--test-mode"] if test_mode else ["--demo-mode"] if demo_mode else
                           ["--internet"] if internet_mode else [])
        self.own_dir = data_dir is None
        self.data_dir = data_dir or tempfile.mkdtemp(prefix="tablebook-lan-")
        self.extra_args = list(extra_args)
        self.proc = None
        self.port = None
        self.output = []
        self.passwords = {}

    def cli(self, *args, stdin=None):
        return subprocess.run([sys.executable, SERVER, "--data", self.data_dir] + self.mode_flags
                              + list(args), input=stdin,
                              capture_output=True, text=True, encoding="utf-8", timeout=60)

    def add_user(self, name, role, password=None):
        password = password or (strong_password() if self.internet_mode else lan_password())
        if role == "admin":
            res = self.cli("setup-admin", name, "--password-stdin", stdin=password + "\n")
        else:
            res = self.cli("add-user", name, "--role", role, "--password-stdin", stdin=password + "\n")
        assert res.returncode == 0, res.stdout + res.stderr
        self.passwords[name] = password
        return password

    def start(self):
        args = [sys.executable, "-u", SERVER, "--data", self.data_dir] + self.mode_flags + [
            "serve", "--host", "127.0.0.1", "--port", "0", "--serve-tests"] + self.extra_args
        env = {k: v for k, v in os.environ.items() if k not in ("PYTHONIOENCODING", "PYTHONUTF8")}
        self.proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                     encoding="utf-8", env=env)
        self.output = []
        deadline = time.time() + 30
        while time.time() < deadline:
            line = self.proc.stdout.readline()
            if not line:
                break
            self.output.append(line)
            if line.startswith("READY port="):
                self.port = int(line.split("=")[1])
                break
        if not self.port:
            raise RuntimeError("server did not start:\n" + "".join(self.output) + self.proc.stderr.read())
        # keep draining the pipes so the server never blocks on a full buffer
        self.stderr_lines = []
        threading.Thread(target=self._drain, args=(self.proc.stdout, self.output), daemon=True).start()
        threading.Thread(target=self._drain, args=(self.proc.stderr, self.stderr_lines), daemon=True).start()
        return self

    @staticmethod
    def _drain(pipe, sink):
        for line in pipe:
            sink.append(line)

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(10)
        if self.proc:
            for pipe in (self.proc.stdout, self.proc.stderr):
                try:
                    pipe.close()
                except Exception:
                    pass
        self.proc = None
        self.port = None

    def cleanup(self):
        self.stop()
        if self.own_dir:
            shutil.rmtree(self.data_dir, ignore_errors=True)

    @property
    def base(self):
        return "http://127.0.0.1:%d" % self.port

    def client(self):
        return Client(self)


def kill_browser(proc, profile):
    """Stop a headless browser started with --user-data-dir=profile, including relaunched processes."""
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        needle = os.path.basename(profile.rstrip("\\/")).replace("'", "")
        script = ("Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe'\" | "
                  "Where-Object { $_.CommandLine -like '*%s*' } | "
                  "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" % needle)
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60)
    else:
        proc.kill()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        pass


class Response:
    def __init__(self, status, headers, body):
        self.status = status
        self.headers = headers
        self.body = body

    @property
    def json(self):
        return json.loads(self.body.decode("utf-8"))

    @property
    def text(self):
        return self.body.decode("utf-8", "replace")


class Client:
    """Minimal cookie-keeping HTTP client that behaves like a same-origin page."""

    def __init__(self, server):
        self.server = server
        self.cookie = None

    def request(self, method, path, body=None, headers=None, raw=None, csrf=True):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.port, timeout=30)
        h = {"Host": "127.0.0.1:%d" % self.server.port}
        data = raw
        if body is not None:
            data = json.dumps(body).encode("utf-8")
        if method != "GET" and csrf:
            h["Content-Type"] = "application/json"
            h["X-TableBook"] = "1"
        if self.cookie:
            h["Cookie"] = self.cookie
        h.update(headers or {})
        h = {k: v for k, v in h.items() if v is not None}
        if data is None and method != "GET":
            data = b""
        conn.request(method, path, body=data, headers=h)
        r = conn.getresponse()
        res = Response(r.status, {k.lower(): v for k, v in r.getheaders()}, r.read())
        conn.close()
        set_cookie = res.headers.get("set-cookie")
        if set_cookie:
            pair = set_cookie.split(";")[0]
            self.cookie = None if pair.endswith("=") else pair
        return res

    def get(self, path, **kw):
        return self.request("GET", path, **kw)

    def post(self, path, body=None, **kw):
        return self.request("POST", path, body=body if body is not None else {}, **kw)

    def put(self, path, body=None, **kw):
        return self.request("PUT", path, body=body, **kw)

    def login(self, name):
        res = self.post("/api/login", {"username": name, "password": self.server.passwords[name]})
        assert res.status == 200, res.text
        return res
