"""Read the environment of the server the packaged Electron app spawned.

Writes the full environment to argv[1] (kept on the runner) and prints only
the launch switches, so the uploaded evidence carries no other values.
"""
import json, sys
import psutil

SHOWN = ("COWORK_DESKTOP_SANDBOX", "COWORK_HOME", "COWORK_TENANCY_MODE", "COWORK_REQUIRE_AUTH",
         "COWORK_APP_SECRET_STDIN", "COWORK_CODE_SANDBOX", "COWORK_SERVER_PORT", "USERPROFILE", "APPDATA")
found = []
for p in psutil.process_iter(["pid", "name", "cmdline", "ppid"]):
    cmd = " ".join(p.info["cmdline"] or [])
    if "cowork-server" in cmd.lower() or "cowork.cli" in cmd.lower():
        try:
            env = p.environ()
        except Exception as e:
            found.append({"pid": p.pid, "cmdline": cmd[:300], "error": repr(e)}); continue
        found.append({"pid": p.pid, "ppid": p.info["ppid"], "name": p.info["name"], "cmdline": cmd[:300],
                      "switches": {k: env.get(k) for k in SHOWN}, "env_names": len(env)})
        if p.info["name"].lower().startswith("python"):
            with open(sys.argv[1], "w", encoding="utf-8") as fh:
                json.dump(env, fh)
print(json.dumps(found, indent=1))
