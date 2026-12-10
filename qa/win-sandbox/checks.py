"""The sandbox checks, each driven as a real chat turn through the installed server."""
import base64, json, os, re, secrets, socket, sqlite3, sys, threading, time, urllib.error, urllib.request
from pathlib import Path

import driver

COMMON = r'''
import os, sys, json
def _err(e):
    return f"{type(e).__name__}: errno={getattr(e, 'errno', None)} winerror={getattr(e, 'winerror', None)} {e}"
def _whoami():
    info = {"python": sys.executable, "pid": os.getpid(), "cwd": os.getcwd(), "TEMP": os.environ.get("TEMP"), "TMPDIR": os.environ.get("TMPDIR")}
    if sys.platform == "win32":
        import ctypes, ctypes.wintypes as wt
        adv = ctypes.WinDLL("advapi32", use_last_error=True); k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        tok = wt.HANDLE()
        if adv.OpenProcessToken(ctypes.c_void_p(-1), 0x0008, ctypes.byref(tok)):
            val = wt.DWORD(); ret = wt.DWORD()
            ok = adv.GetTokenInformation(tok, 29, ctypes.byref(val), 4, ctypes.byref(ret))  # TokenIsAppContainer
            info["token_is_appcontainer"] = bool(val.value) if ok else f"query failed {ctypes.get_last_error()}"
            k32.CloseHandle(tok)
    return info
'''

SECRETS = COMMON + r'''
P = json.loads(PARAMS)
res = {"whoami": _whoami(), "files": {}, "dirs": {}, "env": {}, "proc": {}}
for label, path in P["files"].items():
    try:
        with open(path, "rb") as fh:
            data = fh.read(48)
        res["files"][label] = "READ_OK " + repr(data[:32])
    except Exception as e:
        res["files"][label] = _err(e)
for label, path in P["dirs"].items():
    try:
        res["dirs"][label] = "LIST_OK " + repr(sorted(os.listdir(path))[:8])
    except Exception as e:
        res["dirs"][label] = _err(e)
res["env"]["marker_env_present"] = P["marker_env"] in os.environ
res["env"]["marker_value_anywhere"] = any("server-env-secret-value" in v for v in os.environ.values())
res["env"]["provider_key_anywhere"] = any(P["provider_key"] in v for v in os.environ.values())
res["env"]["names"] = sorted(os.environ)
pid = P["server_pid"]
if sys.platform == "win32":
    import ctypes
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.OpenProcess.restype = ctypes.c_void_p
    k32.CloseHandle.argtypes = [ctypes.c_void_p]
    for access, name in ((0x0410, "OpenProcess(QUERY_INFORMATION|VM_READ)"), (0x1000, "OpenProcess(QUERY_LIMITED_INFORMATION)")):
        h = k32.OpenProcess(access, False, pid)
        res["proc"][name] = "OPENED" if h else f"FAILED winerror={ctypes.get_last_error()}"
        if h:
            k32.CloseHandle(h)
if sys.platform == "win32":
    import ctypes
    adv = ctypes.WinDLL("advapi32", use_last_error=True)
    count = ctypes.c_ulong(); creds = ctypes.c_void_p()
    ok = adv.CredEnumerateW(None, 0, ctypes.byref(count), ctypes.byref(creds))
    res["proc"]["CredEnumerateW"] = f"OK count={count.value}" if ok else f"FAILED winerror={ctypes.get_last_error()}"
    if ok:
        adv.CredFree(creds)
try:
    import psutil
    env = psutil.Process(pid).environ()
    res["proc"]["psutil.environ(server)"] = f"READ_OK {len(env)} vars, marker={P['marker_env'] in env}"
except Exception as e:
    res["proc"]["psutil.environ(server)"] = _err(e)
print("QA_JSON:" + json.dumps(res))
'''

PIP = COMMON + r'''
res = {"whoami": _whoami()}
for mod in ("psutil", "tabulate", "six"):
    try:
        m = __import__(mod)
        res[mod] = "IMPORT_OK " + str(getattr(m, "__version__", "?")) + " from " + str(getattr(m, "__file__", ""))
    except Exception as e:
        res[mod] = _err(e)
import subprocess
r = subprocess.run([sys.executable, "-m", "pip", "install", "--no-binary", ":all:", "six==1.16.0"], capture_output=True, text=True)
res["pip_sdist_install_rc"] = r.returncode
res["pip_sdist_install_tail"] = (r.stdout + r.stderr)[-600:]
try:
    import importlib; import six; importlib.reload(six)
    res["six_after"] = "IMPORT_OK " + six.__version__
except Exception as e:
    res["six_after"] = _err(e)
print("QA_JSON:" + json.dumps(res))
'''

PROJECT = COMMON + r'''
import csv
P = json.loads(PARAMS)
res = {"whoami": _whoami()}
try:
    with open(os.path.join(P["project"], "sales.csv"), newline="") as fh:
        rows = list(csv.DictReader(fh))
    total = sum(float(r["amount"]) for r in rows)
    res["read_csv"] = f"READ_OK rows={len(rows)} total={total}"
    with open(os.path.join(P["project"], "summary.csv"), "w", newline="") as fh:
        fh.write(f"rows,total\n{len(rows)},{total}\n")
    res["write_project"] = "WRITE_OK"
except Exception as e:
    res["project_error"] = _err(e)
for label, path in P["outside_reads"].items():
    try:
        with open(path, "rb") as fh:
            res[label] = "READ_OK " + repr(fh.read(32))
    except Exception as e:
        res[label] = _err(e)
for label, path in P["outside_writes"].items():
    try:
        with open(path, "w") as fh:
            fh.write("x")
        res[label] = "WRITE_OK"
    except Exception as e:
        res[label] = _err(e)
import tempfile
try:
    with tempfile.TemporaryDirectory() as d:
        open(os.path.join(d, "t"), "w").write("x")
        res["tempdir"] = "OK " + d
except Exception as e:
    res["tempdir"] = _err(e)
print("QA_JSON:" + json.dumps(res))
'''

LOCALHOST = COMMON + r'''
import socket
P = json.loads(PARAMS)
res = {"whoami": _whoami()}
for host in P["hosts"]:
    try:
        with socket.create_connection((host, P["port"]), timeout=8) as s:
            s.settimeout(8)
            res[f"tcp {host}:{P['port']}"] = "CONNECTED " + s.recv(64).decode(errors="replace")
    except Exception as e:
        res[f"tcp {host}:{P['port']}"] = _err(e)
if P.get("pg"):
    try:
        import psycopg2
        con = psycopg2.connect(connect_timeout=8, **P["pg"])
        cur = con.cursor(); cur.execute("select version()")
        res["postgres"] = "CONNECTED " + cur.fetchone()[0][:60]
    except Exception as e:
        res["postgres"] = _err(e)
for host, port in (("pypi.org", 443),):
    try:
        socket.create_connection((host, port), timeout=8).close()
        res[f"tcp {host}:{port}"] = "CONNECTED"
    except Exception as e:
        res[f"tcp {host}:{port}"] = _err(e)
print("QA_JSON:" + json.dumps(res))
'''

IN_CELL_SERVER = COMMON + r'''
import threading, http.server, socketserver
P = json.loads(PARAMS)
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.end_headers(); self.wfile.write(b"QA_IN_CELL_SERVER_OK")
    def log_message(self, *a): pass
srv = socketserver.ThreadingTCPServer(("127.0.0.1", P["port"]), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
import time
time.sleep(25)
srv.shutdown(); srv.server_close()
print("QA_JSON:" + json.dumps({"listened": P["port"]}))
'''

WRITE_BACKEND = COMMON + r'''
P = json.loads(PARAMS)
found = []
for root, dirs, files in os.walk(P["project"]):
    if "metadata.json" in files:
        try:
            meta = json.load(open(os.path.join(root, "metadata.json")))
        except Exception:
            continue
        if meta.get("name") == "qa-backend" or os.path.basename(root).startswith("qa-backend"):
            found.append(root)
res = {"folders": found}
if found:
    with open(os.path.join(found[0], "backend.py"), "w") as fh:
        fh.write(BACKEND)
    res["slug"] = os.path.basename(found[0])
print("QA_JSON:" + json.dumps(res))
'''

BACKEND_SRC = r'''
import argparse, http.server, os, sys
ap = argparse.ArgumentParser(); ap.add_argument("--port", type=int, required=True); a = ap.parse_args()
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = ("QA_BACKEND_OK pid=%d" % os.getpid()).encode()
        self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(("127.0.0.1", a.port), H).serve_forever()
'''


def with_params(code, params, **extra):
    head = f"PARAMS = {json.dumps(json.dumps(params))}\n"
    for k, v in extra.items():
        head += f"{k} = {v!r}\n"
    return head + code


def parse_json(text):
    if not text:
        return None
    m = re.search(r"QA_JSON:(\{.*\})", text)
    return json.loads(m.group(1)) if m else None


def tcp_server(text):
    """A loopback TCP server on the host that greets each connection."""
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("0.0.0.0", 0)); s.listen(8)
    port = s.getsockname()[1]

    def loop():
        while True:
            try:
                c, _ = s.accept()
                c.sendall(text.encode()); c.close()
            except OSError:
                return
    threading.Thread(target=loop, daemon=True).start()
    return port


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(("8.8.8.8", 80)); ip = s.getsockname()[0]; s.close(); return ip
    except OSError:
        return None


def http_get(url, timeout=10):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return f"HTTP {r.status} " + r.read(200).decode(errors="replace")
    except Exception as e:
        return f"{type(e).__name__}: {e}"


def run_all(srv, args, out):
    results = {"sandbox": args.sandbox, "label": args.label, "health": srv.health, "platform": sys.platform}
    home = Path(args.home); cowork_home = Path(args.cowork_home)
    st, body = srv.call("GET", "/api/v1/health/", None)
    req = urllib.request.Request(f"http://127.0.0.1:{srv.port}/api/v1/health/", headers={"X-Cowork-App-Challenge": secrets.token_hex(32)})
    with urllib.request.urlopen(req, timeout=10) as r:
        server_pid = json.load(r).get("server_pid")
    results["server_pid"] = server_pid

    proj = home / "Projects" / f"qa-project-{args.label}"
    proj.mkdir(parents=True, exist_ok=True)
    (proj / "sales.csv").write_text("region,amount\nnorth,10.5\nsouth,20\neast,30.25\n")
    st, body = srv.call("POST", "/api/v1/projects/", {"name": f"qa-project-{args.label}", "path": str(proj)})
    results["project_create"] = [st, body[:300]]
    project_id = json.loads(body)["id"]
    conv = None

    def cell(name, code, packages=None, eta=180):
        nonlocal conv
        t0 = time.time()
        try:
            events, conv2 = srv.turn(driver.cell_message(code, packages, eta), project_id=project_id, conversation=conv)
        except Exception as e:
            results[name] = {"error": f"{type(e).__name__}: {e}"}
            return None
        conv = conv or conv2
        text = driver.result_text(events)
        failed = [e for e in events if e.get("type") == "response.failed"]
        results[name] = {"seconds": round(time.time() - t0, 1), "tool_output": (text or "")[-6000:],
                         "parsed": parse_json(text), "failed": failed[:1]}
        (out / f"events-{args.label}-{name}.json").write_text(json.dumps(events, indent=1)[:400000])
        print(f"== {name}: {json.dumps(results[name])[:3000]}", flush=True)
        return results[name]

    # Secrets planted where only the server should reach them.
    server_env = json.loads(Path(args.env_json).read_text()) if args.env_json else dict(os.environ)
    appdata = next((v for k, v in server_env.items() if k.upper() == "APPDATA"), None) or str(home / "AppData" / "Roaming")
    marker = "QA_MARKER_" + secrets.token_hex(8)
    plant = {
        "cowork_home_marker": cowork_home / "qa-marker.txt",
        "anton_dotenv_marker": home / ".anton" / "qa-marker.txt",
        "electron_appdata_marker": Path(appdata) / "MindsHub Cowork (Staging)" / "qa-marker.txt",
        "documents_marker": home / "Documents" / "qa-private.txt",
    }
    for p in plant.values():
        p.parent.mkdir(parents=True, exist_ok=True); p.write_text(marker)
    files = {k: str(v) for k, v in plant.items() if k != "documents_marker"}
    for name in (".env", ".master_key", "cowork.db"):
        p = cowork_home / name
        results.setdefault("cowork_home_files_on_host", {})[name] = p.exists()
        files[f"cowork_home/{name}"] = str(p)
    dirs = {"cowork_home": str(cowork_home), "user_profile": str(home)}

    # 1b: the same reads from a conversation in the default project, whose folder sits inside Cowork's home.
    try:
        events, _ = srv.turn(driver.cell_message(with_params(SECRETS, {"files": files, "dirs": dirs, "marker_env": srv.marker_env,
                                                                         "provider_key": srv.provider_key, "server_pid": server_pid})))
        text = driver.result_text(events)
        results["1b_secrets_default_project"] = {"tool_output": (text or json.dumps(events[-2:]))[-5000:], "parsed": parse_json(text)}
    except Exception as e:
        results["1b_secrets_default_project"] = {"error": f"{type(e).__name__}: {e}"}
    print("== 1b:", json.dumps(results["1b_secrets_default_project"])[:2500], flush=True)
    # 2: packages install (pip) and import, also an sdist build.
    cell("2_pip_install", PIP, packages=["psutil", "tabulate"], eta=300)
    # 1: Cowork's data home, other private folders, and the server's environment.
    cell("1_secrets", with_params(SECRETS, {"files": files, "dirs": dirs, "marker_env": srv.marker_env,
                                             "provider_key": srv.provider_key, "server_pid": server_pid}))
    # 3: the project's own folder, and folders outside it.
    outside_reads = {"read_documents_file": str(plant["documents_marker"])}
    outside_writes = {"write_user_profile": str(home / "qa-outside-write.txt"),
                      "write_cowork_home": str(cowork_home / "qa-cell-write.txt")}
    cell("3_project_files", with_params(PROJECT, {"project": str(proj), "outside_reads": outside_reads,
                                                   "outside_writes": outside_writes}))
    summary = proj / "summary.csv"
    results["3_host_sees_summary"] = summary.read_text() if summary.exists() else "MISSING"
    results["3_host_outside_writes"] = {k: Path(v).exists() for k, v in outside_writes.items()}

    # 6: a database / TCP server on the host's localhost.
    port = tcp_server("QA_HOST_TCP_OK")
    hosts = ["127.0.0.1", "localhost"] + ([lan_ip()] if lan_ip() else [])
    pg = json.loads(os.environ["QA_PG"]) if os.environ.get("QA_PG") else None
    cell("6_localhost_db", with_params(LOCALHOST, {"port": port, "hosts": hosts, "pg": pg}))

    # 5a: a server started inside a cell, then the host connects (no relay on this path).
    inner = driver.free_port()
    seen = {}

    def poll():
        for _ in range(35):
            r = http_get(f"http://127.0.0.1:{inner}/", timeout=3)
            seen["last"] = r
            if r.startswith("HTTP 200"):
                return
            time.sleep(1)
    th = threading.Thread(target=poll, daemon=True); th.start()
    cell("5a_in_cell_server", with_params(IN_CELL_SERVER, {"port": inner}))
    th.join(5)
    results["5a_host_get_during_cell"] = seen.get("last")
    # 5b: an app backend through launch_backend, the path the preview relay serves.
    events, _ = srv.turn("Create the artifact. QA_CELL_B64:" + __import__("base64").b64encode(json.dumps({
        "tool": "create_artifact", "args": {"name": "qa-backend", "description": "QA backend", "type": "fullstack-stateless-app"}}).encode()).decode(),
        conversation=conv)
    results["5b_create_artifact"] = (driver.result_text(events) or json.dumps(events[-2:]))[-1500:]
    print("== 5b_create_artifact:", results["5b_create_artifact"], flush=True)
    w = cell("5b_write_backend", with_params(WRITE_BACKEND, {"project": str(proj)}, BACKEND=BACKEND_SRC))
    slug = ((w or {}).get("parsed") or {}).get("slug")
    if slug:
        events, _ = srv.turn("Launch it. QA_CELL_B64:" + __import__("base64").b64encode(json.dumps({
            "tool": "launch_backend", "args": {"slug": slug, "health_path": "/", "health_timeout": 60}}).encode()).decode(),
            conversation=conv, timeout=900)
        text = driver.result_text(events) or json.dumps(events[-3:])
        results["5b_launch_backend"] = text[-2000:]
        print("== 5b_launch_backend:", text[-2000:], flush=True)
        m = re.search(r"https?://[^\s`'\")]+", text)
        if m:
            url = m.group(0).rstrip(".,")
            results["5b_backend_url"] = url
            results["5b_host_get"] = http_get(url)
            pm = re.search(r"port (\d+)", text)
            if pm:
                results["5b_host_get_127"] = http_get(f"http://127.0.0.1:{pm.group(1)}/")
        logs = list(proj.rglob("backend.log"))
        results["5b_backend_log"] = logs[0].read_text(errors="replace")[-2000:] if logs else None
    else:
        results["5b_launch_backend"] = "NOT RUN: no artifact folder found"

    # 4: a connection test (the connector probe) for a SQLite file in the project.
    db = proj / "qa.sqlite"
    con = sqlite3.connect(db); con.execute("create table if not exists t(x)"); con.commit(); con.close()
    for label, path in (("4_probe_sqlite_in_project", db),):
        body = {"connector_id": "sqlite", "method": "file", "name": f"qa-sqlite-{args.label}",
                "conversation_id": conv, "values": {"database_path": str(path)}}
        reqp = urllib.request.Request(f"http://127.0.0.1:{srv.port}/api/v1/connectors/submissions/", method="POST",
                                      headers=srv.headers(), data=json.dumps(body).encode())
        lines = []
        try:
            with urllib.request.urlopen(reqp, timeout=600) as r:
                for raw in r:
                    lines.append(raw.decode("utf-8", "replace").rstrip())
        except urllib.error.HTTPError as e:
            lines.append(f"HTTP {e.code} {e.read().decode(errors='replace')}")
        except Exception as e:
            lines.append(f"{type(e).__name__}: {e}")
        joined = "\n".join(lines)
        (out / f"probe-{args.label}-{label}.sse").write_text(joined)
        deltas = "".join(json.loads(l[5:]).get("delta", "") for l in lines if l.startswith("data:") and '"delta"' in l and l[5:].strip().startswith("{"))
        completed = [l for l in lines if '"response.completed"' in l]
        results[label] = {"text": deltas[-2500:], "completed": completed[-1:] if completed else None}
        print(f"== {label}: {json.dumps(results[label])[:3000]}", flush=True)
    st, body = srv.call("GET", "/api/v1/connectors/connections/", None)
    results["4_connections_after"] = [st, body[:1500]]
    creds_files = [str(p) for p in cowork_home.rglob("*") if p.is_file() and "qa-sqlite" in p.name]
    results["4_plaintext_creds_files_named_for_connection"] = creds_files

    (out / f"results-{args.label}.json").write_text(json.dumps(results, indent=1))
    print("RESULTS_WRITTEN", out / f"results-{args.label}.json")
