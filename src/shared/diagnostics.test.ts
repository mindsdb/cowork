import { afterEach, describe, expect, it, vi } from "vitest";
import { diagnostic } from "./diagnostics";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe("safe diagnostic events", () => {
  it("keeps an HTTP status, and nothing outside its range", () => {
    const output = vi.spyOn(console, "warn").mockImplementation(() => {});
    diagnostic("test", "WARNING", "status_seen", { http_status: 503 });
    diagnostic("test", "WARNING", "status_seen", { http_status: 7 });
    diagnostic("test", "WARNING", "status_seen", { http_status: "503" });
    const fields = output.mock.calls.map((call) => JSON.parse(String(call[0])).http_status);
    expect(fields).toEqual([503, undefined, undefined]);
  });
  it("defaults to warnings and accepts a temporary detail override", () => {
    vi.stubEnv("LOG_LEVEL", "");
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    diagnostic("test", "INFO", "ordinary_success");
    expect(output).not.toHaveBeenCalled();
    vi.stubGlobal("localStorage", { getItem: () => "DEBUG" });
    diagnostic("test", "DEBUG", "investigation");
    expect(JSON.parse(String(output.mock.calls[0][0])).event).toBe(
      "investigation",
    );
  });
  it("keeps types and stack locations but excludes values and getters", () => {
    const output = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new TypeError("private-message");
    error.stack =
      "TypeError: private-message\n at fail (https://example.com/app.js?token=private-query:12:4)";
    const hostile = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error("private-proxy");
        },
      },
    );
    const values = {
      status: 503,
      token: "private-token",
      get body() {
        throw new Error("must not inspect body");
      },
    };
    diagnostic(
      "test",
      "ERROR",
      "request_failed",
      "private-string",
      error,
      hostile,
      values,
    );
    const raw = String(output.mock.calls[0][0]);
    const event = JSON.parse(raw);
    expect(event.error_type).toBe("TypeError");
    expect(event.status_code).toBe(503);
    expect(event.exception_frames).toEqual([
      { file: "app.js", line: 12, column: 4 },
    ]);
    expect(raw).not.toContain("private-");
  });
  it("keeps a non-negative integer duration and drops any other", () => {
    vi.stubEnv("LOG_LEVEL", "INFO");
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    diagnostic("test", "INFO", "timed", { duration_ms: 42 });
    diagnostic("test", "INFO", "timed", { duration_ms: -1 });
    diagnostic("test", "INFO", "timed", { duration_ms: 1.5 });
    diagnostic("test", "INFO", "timed", { duration_ms: "42" });
    const durations = output.mock.calls.map(
      (call) => JSON.parse(String(call[0])).duration_ms,
    );
    expect(durations).toEqual([42, undefined, undefined, undefined]);
  });
  it("keeps a known agent-list failure reason and drops any other text", () => {
    const output = vi.spyOn(console, "warn").mockImplementation(() => {});
    diagnostic("test", "WARNING", "run_failed", { reason: "timeout" });
    diagnostic("test", "WARNING", "run_failed", { reason: "sk-ant-private" });
    const reasons = output.mock.calls.map(
      (call) => JSON.parse(String(call[0])).reason,
    );
    expect(reasons).toEqual(["timeout", undefined]);
  });
  it("keeps a relaunch's session id, intent, reason and pid, and drops anything else in those fields", () => {
    const output = vi.spyOn(console, "warn").mockImplementation(() => {});
    const session = "3b2f6a9e-1c44-4d5e-9e8a-000000000001";
    diagnostic("test", "WARNING", "factory_relaunch_failed", {
      session_id: session,
      intent: "restore",
      relaunch_reason: "restore_session_not_found",
      pid: 4242,
      status: 404,
    });
    diagnostic("test", "WARNING", "factory_relaunch_failed", {
      session_id: "../private-path",
      intent: "private-intent",
      relaunch_reason: "private-reason",
      pid: -1,
      status: 0,
    });
    const [kept, dropped] = output.mock.calls.map((call) =>
      JSON.parse(String(call[0])),
    );
    expect(kept).toMatchObject({
      session_id: session,
      intent: "restore",
      relaunch_reason: "restore_session_not_found",
      pid: 4242,
      status_code: 404,
    });
    for (const field of [
      "session_id",
      "intent",
      "relaunch_reason",
      "pid",
      "status_code",
    ])
      expect(dropped).not.toHaveProperty(field);
    expect(JSON.stringify(dropped)).not.toContain("private-");
  });
});
