"""Why a sandboxed cell dies: the server's own sandbox, run directly with stderr kept.

Run with the installed server's Python. argv: env-json profile-dir out-file
"""
import asyncio, json, os, subprocess, sys, traceback
from pathlib import Path

env_json, profile, out = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])
if Path(env_json).exists():
    for k, v in json.loads(Path(env_json).read_text()).items():
        os.environ[k] = v
os.environ.update({"COWORK_DESKTOP_SANDBOX": "on", "COWORK_TENANCY_MODE": "local",
                   "USERPROFILE": str(profile), "HOME": str(profile),
                   "COWORK_HOME": str(profile / ".cowork-stable")})
lines = []


def log(*a):
    s = " ".join(str(x) for x in a)
    print(s, flush=True); lines.append(s)


try:
    from cowork.desktop_sandbox import build_seatbelt_sandbox, desktop_sandbox_on
    log("desktop_sandbox_on:", desktop_sandbox_on())
    proj = profile / "Projects" / "qa-diag"
    proj.mkdir(parents=True, exist_ok=True)
    sb = build_seatbelt_sandbox(project_dir=proj)
    log("sandbox:", type(sb).__name__, "container:", sb.container_name, "private:", sb.private_dir)
    log("read_only_dirs:", [str(p) for p in sb.read_only_dirs])
    sb.prepare()
    env = sb.child_env(dict(os.environ))
    progs = [
        ("whoami.exe", [r"C:\Windows\System32\whoami.exe"]),
        ("cmd echo", [r"C:\Windows\System32\cmd.exe", "/c", "echo", "hi-from-container"]),
        ("server python -c", [sys.executable, "-c", "import sys, os; print('ok', sys.version.split()[0], os.environ.get('TEMP'))"]),
        ("server python -I -c", [sys.executable, "-I", "-c", "print('ok-I')"]),
        ("base python -c", [str(Path(sys.base_prefix) / "python.exe"), "-c", "print('ok-base')"]),
    ]
    for label, argv in progs:
        try:
            wrapped = sb.wrap(argv)
            r = subprocess.run(wrapped, env=env, capture_output=True, text=True, timeout=120, cwd=str(proj))
            log(f"[{label}] rc={r.returncode} (hex {r.returncode & 0xFFFFFFFF:#010x}) stdout={r.stdout.strip()[:400]!r} stderr={r.stderr.strip()[-1500:]!r}")
        except Exception as e:
            log(f"[{label}] EXC {type(e).__name__}: {e}")
    log("icacls project:", subprocess.run(["icacls", str(proj)], capture_output=True, text=True).stdout[-800:])
    log("icacls base_prefix:", subprocess.run(["icacls", sys.base_prefix], capture_output=True, text=True).stdout[-800:])

    async def pad():
        from anton.core.backends.local import LocalScratchpadRuntime
        p = LocalScratchpadRuntime("diag", coding_provider="", coding_model="", coding_api_key="", coding_base_url="",
                                   workspace_path=proj, seatbelt_sandbox=sb)
        try:
            await p.start()
            log("pad venv python:", p._venv_python)
            res = await p.execute("print('pad-ok')")
            log("pad execute:", repr(res)[:1500])
        except Exception as e:
            log("pad EXC:", type(e).__name__, e, traceback.format_exc()[-1500:])
        proc = getattr(p, "_proc", None)
        if proc is not None:
            try:
                err = await asyncio.wait_for(proc.stderr.read(), 10)
                log("pad stderr:", err.decode(errors="replace")[-3000:], "rc:", proc.returncode)
            except Exception as e:
                log("pad stderr read failed:", e)
        if getattr(p, "_venv_python", None):
            r = subprocess.run(sb.wrap([p._venv_python, "-c", "print('venv-ok')"]), env=env, capture_output=True, text=True, timeout=120, cwd=str(proj))
            log(f"[pad venv python -c] rc={r.returncode} (hex {r.returncode & 0xFFFFFFFF:#010x}) stdout={r.stdout.strip()!r} stderr={r.stderr.strip()[-1500:]!r}")
            from anton.core.backends import local as _local
            boot = [p._venv_python, "-P", str(_local._BOOT_SCRIPT_PATH)]
            penv = p._seatbelt_sandbox.child_env(dict(os.environ))
            r = subprocess.run(sb.wrap(boot), env=penv, input="", capture_output=True, text=True, timeout=120, cwd=str(proj))
            log(f"[boot script, empty stdin] rc={r.returncode} (hex {r.returncode & 0xFFFFFFFF:#010x}) stdout={r.stdout.strip()[-1500:]!r} stderr={r.stderr.strip()[-3000:]!r}")
            cfg = Path(p._venv_python).parent.parent / "pyvenv.cfg"
            log("pyvenv.cfg:", cfg.read_text() if cfg.exists() else "missing")
        try:
            await p.close()
        except Exception:
            pass
    asyncio.run(pad())
except Exception:
    log("DIAG EXC", traceback.format_exc())
out.write_text("\n".join(lines))
