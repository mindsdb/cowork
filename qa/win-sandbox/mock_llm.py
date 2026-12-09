"""Scripted OpenAI-compatible endpoint for driving Cowork turns without a real LLM.

A user message carrying QA_CELL_B64:<base64 json> makes the model call the
scratchpad tool with that cell; the tool result comes back as the final text,
wrapped in QA_RESULT markers. Every other call gets a short plain answer.
"""
import base64, json, re, sys, threading, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOG = sys.argv[2] if len(sys.argv) > 2 else None
lock = threading.Lock()

PROBE_CELL = """
import os, sqlite3, json
names = sorted(k for k in os.environ if k.startswith("DS_"))
path = os.environ.get("DS_DATABASE_PATH") or next((os.environ[k] for k in names if k.endswith("DATABASE_PATH") and os.environ[k]), "")
print("DS vars:", names)
try:
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")]
    print("PROBE_OK tables=", tables)
except Exception as e:
    print("PROBE_FAIL", type(e).__name__, e)
"""


def log(entry):
    if not LOG:
        return
    with lock, open(LOG, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry)[:4000] + "\n")


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(p.get("text", "") for p in content if isinstance(p, dict))
    return ""


def decide(body):
    messages = body.get("messages") or []
    tools = [t.get("function", {}).get("name") for t in body.get("tools") or []]
    last = messages[-1] if messages else {}
    role = last.get("role")
    system = text_of(messages[0].get("content")) if messages and messages[0].get("role") == "system" else ""
    if "report_success" in tools and "connection prober" in system:
        # The connector probe: one cell that opens the candidate connection, then a verdict.
        prior = [m for m in messages if m.get("role") == "assistant" and m.get("tool_calls")]
        last_call = prior[-1]["tool_calls"][-1]["function"]["name"] if prior else None
        if role != "tool":
            return {"tool": ("scratchpad", {"action": "exec", "name": "probe", "one_line_description": "probe",
                                            "estimated_execution_time_seconds": 60, "code": PROBE_CELL})}
        if last_call in ("report_success", "report_failure"):
            return {"text": "done"}
        result = text_of(last.get("content"))
        if "PROBE_OK" in result:
            return {"tool": ("report_success", {"summary": result[-300:]})}
        return {"tool": ("report_failure", {"error": result[-600:]})}
    if "scratchpad" in tools:
        if role == "tool":
            return {"text": "QA_RESULT_BEGIN\n" + text_of(last.get("content")) + "\nQA_RESULT_END"}
        if role == "user":
            m = re.search(r"QA_CELL_B64:([A-Za-z0-9+/=]+)", text_of(last.get("content")))
            if m:
                spec = json.loads(base64.b64decode(m.group(1)))
                args = {"action": spec.get("action", "exec"), "name": spec.get("name", "qa"),
                        "code": spec.get("code", ""), "one_line_description": "QA check",
                        "estimated_execution_time_seconds": spec.get("eta", 120)}
                if spec.get("packages"):
                    args["packages"] = spec["packages"]
                return {"tool": (spec.get("tool", "scratchpad"), spec.get("args") or args)}
        return {"text": "ok"}
    # A routing or helper call: name the first required function if one is forced.
    choice = body.get("tool_choice")
    if isinstance(choice, dict) and choice.get("type") == "function":
        return {"tool": (choice["function"]["name"], {})}
    return {"text": "ok"}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _json(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.rstrip("/").endswith("/models"):
            return self._json(200, {"object": "list", "data": [{"id": "qa-mock", "object": "model", "owned_by": "qa"}]})
        self._json(404, {"error": {"message": "not found"}})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length) or b"{}")
        if not self.path.rstrip("/").endswith("/chat/completions"):
            log({"path": self.path, "unhandled": True, "keys": list(body)})
            return self._json(404, {"error": {"message": f"unsupported {self.path}"}})
        out = decide(body)
        log({"path": self.path, "stream": body.get("stream"), "model": body.get("model"),
             "tools": [t.get("function", {}).get("name") for t in body.get("tools") or []],
             "tool_choice": body.get("tool_choice"), "last_role": (body.get("messages") or [{}])[-1].get("role"),
             "decision": {k: (v if k == "tool" else v[:200]) for k, v in out.items()}})
        cid = "chatcmpl-" + uuid.uuid4().hex[:12]
        usage = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
        if "tool" in out:
            name, args = out["tool"]
            call = {"id": "call_" + uuid.uuid4().hex[:12], "type": "function",
                    "function": {"name": name, "arguments": json.dumps(args)}}
            message, finish = {"role": "assistant", "content": None, "tool_calls": [call]}, "tool_calls"
        else:
            message, finish = {"role": "assistant", "content": out["text"]}, "stop"
        if not body.get("stream"):
            return self._json(200, {"id": cid, "object": "chat.completion", "created": int(time.time()),
                                    "model": body.get("model", "qa-mock"),
                                    "choices": [{"index": 0, "message": message, "finish_reason": finish}],
                                    "usage": usage})
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()

        def chunk(delta, finish_reason=None, extra=None):
            obj = {"id": cid, "object": "chat.completion.chunk", "created": int(time.time()),
                   "model": body.get("model", "qa-mock"),
                   "choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}]}
            if extra:
                obj.update(extra)
            self.wfile.write(b"data: " + json.dumps(obj).encode() + b"\n\n")

        chunk({"role": "assistant", "content": ""})
        if "tool" in out:
            call = message["tool_calls"][0]
            chunk({"tool_calls": [{"index": 0, "id": call["id"], "type": "function",
                                   "function": {"name": call["function"]["name"], "arguments": ""}}]})
            chunk({"tool_calls": [{"index": 0, "function": {"arguments": call["function"]["arguments"]}}]})
        else:
            chunk({"content": out["text"]})
        chunk({}, finish)
        if (body.get("stream_options") or {}).get("include_usage"):
            obj = {"id": cid, "object": "chat.completion.chunk", "created": int(time.time()),
                   "model": body.get("model", "qa-mock"), "choices": [], "usage": usage}
            self.wfile.write(b"data: " + json.dumps(obj).encode() + b"\n\n")
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()
        self.close_connection = True


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
