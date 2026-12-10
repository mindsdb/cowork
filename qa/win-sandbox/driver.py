"""Drive the installed cowork-server through real chat turns with a scripted model.

Usage: python driver.py --server-exe PATH --home DIR --cowork-home DIR --out DIR --sandbox on|off [--env-json FILE]
"""
import argparse, base64, json, os, secrets, socket, subprocess, sys, threading, time, urllib.request, urllib.error
from pathlib import Path

HERE = Path(__file__).resolve().parent


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


class Server:
    def __init__(self, args, out: Path):
        self.args, self.out = args, out
        self.mock_port, self.port = free_port(), free_port()
        self.handoff = {k: secrets.token_hex(32) for k in ("app_secret", "auth_token", "window_proof")}
        self.marker_env = "QA_SERVER_ENV_MARKER_" + secrets.token_hex(6)

    def start(self):
        self.mock = subprocess.Popen([sys.executable, str(HERE / "mock_llm.py"), str(self.mock_port), str(self.out / "mock-llm.jsonl")])
        # The Electron-spawned server's own environment when given, else this process's.
        env = json.loads(Path(self.args.env_json).read_text()) if self.args.env_json else dict(os.environ)
        for name in ("QA_PG",):
            env.pop(name, None)
        home = self.args.home
        env.update({
            "HOME": home, "USERPROFILE": home,
            "COWORK_HOME": self.args.cowork_home,
            "COWORK_SERVER_PORT": str(self.port), "COWORK_LISTEN_PORT": str(self.port), "COWORK_SERVER_HOST": "127.0.0.1",
            "COWORK_SERVER_ORIGIN": f"http://127.0.0.1:{self.port}",
            "COWORK_TENANCY_MODE": "local", "COWORK_REQUIRE_AUTH": "true", "COWORK_TRUST_IDENTITY_HEADERS": "false",
            "COWORK_APP_SECRET_STDIN": "2", "OWNER": "",
            "COWORK_DESKTOP_SANDBOX": self.args.sandbox,
            "ANTON_PLANNING_PROVIDER": "openai-compatible", "ANTON_CODING_PROVIDER": "openai-compatible",
            "ANTON_ROUTER_PROVIDER": "openai-compatible",
            "ANTON_OPENAI_BASE_URL": f"http://127.0.0.1:{self.mock_port}/v1",
            "ANTON_OPENAI_API_KEY_CUSTOM": "sk-qa-provider-key-" + secrets.token_hex(4),
            "PLANNING_PROVIDER": "openai_compatible", "CODING_PROVIDER": "openai_compatible", "ROUTER_PROVIDER": "openai_compatible",
            "OPENAI_BASE_URL": f"http://127.0.0.1:{self.mock_port}/v1",
            "PLANNING_MODEL": "qa-mock", "CODING_MODEL": "qa-mock", "ROUTER_MODEL": "qa-mock",
            self.marker_env: "server-env-secret-value",
        })
        env["OPENAI_COMPATIBLE_API_KEY"] = env["ANTON_OPENAI_API_KEY_CUSTOM"]
        self.provider_key = env["ANTON_OPENAI_API_KEY_CUSTOM"]
        self.log = open(self.out / f"server-{self.args.label}.log", "wb")
        self.proc = subprocess.Popen([self.args.server_exe], env=env, stdin=subprocess.PIPE, stdout=self.log, stderr=subprocess.STDOUT)
        line = json.dumps({**self.handoff, "stdin_held_open": True}) + "\n"
        self.proc.stdin.write(line.encode()); self.proc.stdin.flush()
        deadline = time.time() + 240
        while time.time() < deadline:
            if self.proc.poll() is not None:
                raise SystemExit(f"server exited {self.proc.returncode}; see server log")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/api/v1/health/", timeout=3) as r:
                    self.health = json.load(r)
                    return self.health
            except Exception:
                time.sleep(1)
        raise SystemExit("server did not come up")

    def stop(self):
        for p in (getattr(self, "proc", None), getattr(self, "mock", None)):
            if p and p.poll() is None:
                try:
                    if p is self.proc:
                        p.stdin.close()
                        p.wait(15)
                except Exception:
                    pass
                if p.poll() is None:
                    p.kill()

    def headers(self):
        return {"Authorization": f"Bearer {self.handoff['auth_token']}", "X-Cowork-Window-Proof": self.handoff["window_proof"],
                "X-Cowork-App-Secret": self.handoff["app_secret"], "Content-Type": "application/json"}

    def call(self, method, path, body=None, timeout=60):
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", method=method, headers=self.headers(),
                                     data=None if body is None else json.dumps(body).encode())
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode("utf-8", "replace")

    def turn(self, text, *, project_id=None, conversation=None, timeout=600):
        body = {"input": text, "stream": True}
        if conversation:
            body["conversation"] = conversation
        elif project_id:
            body["project_id"] = project_id
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}/api/v1/responses/", method="POST",
                                     headers=self.headers(), data=json.dumps(body).encode())
        events, conv = [], conversation
        with urllib.request.urlopen(req, timeout=timeout) as r:
            for raw in r:
                line = raw.decode("utf-8", "replace").rstrip("\r\n")
                if line.startswith("data:"):
                    try:
                        ev = json.loads(line[5:].strip())
                    except ValueError:
                        continue
                    events.append(ev)
                    c = ev.get("conversation_id") or ev.get("conversation") or (ev.get("response") or {}).get("conversation")
                    if isinstance(c, dict):
                        c = c.get("id")
                    if c and not conv:
                        conv = c
        return events, conv


def cell_message(code, packages=None, eta=180):
    spec = {"code": code, "eta": eta, **({"packages": packages} if packages else {})}
    return "Run this QA cell. QA_CELL_B64:" + base64.b64encode(json.dumps(spec).encode()).decode()


def result_text(events):
    texts = []
    for ev in events:
        if ev.get("type") == "response.output_text.delta":
            texts.append(ev.get("delta", ""))
    full = "".join(texts)
    if "QA_RESULT_BEGIN" in full:
        return full.split("QA_RESULT_BEGIN", 1)[1].split("QA_RESULT_END", 1)[0]
    return None


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--server-exe", required=True)
    ap.add_argument("--home", required=True)
    ap.add_argument("--cowork-home", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--sandbox", default="on")
    ap.add_argument("--label", default=None)
    ap.add_argument("--env-json")
    ap.add_argument("--checks", default=str(HERE / "checks.py"))
    args = ap.parse_args()
    args.label = args.label or args.sandbox
    out = Path(args.out); out.mkdir(parents=True, exist_ok=True)
    sys.path.insert(0, str(HERE))
    import checks
    srv = Server(args, out)
    try:
        print("health:", json.dumps(srv.start()))
        checks.run_all(srv, args, out)
    finally:
        srv.stop()
