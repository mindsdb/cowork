import { afterEach, describe, expect, it, vi } from "vitest";
import { diagnostic, setDiagnosticSink } from "./diagnostics";

afterEach(() => {
  setDiagnosticSink(null);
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
  it("keeps a refused launch's code, and drops any other text there", () => {
    const output = vi.spyOn(console, "warn").mockImplementation(() => {});
    diagnostic("test", "WARNING", "factory_auto_start_refused", {
      refusal_code: "branch_refused",
    });
    diagnostic("test", "WARNING", "factory_auto_start_refused", {
      refusal_code: "fatal: private-remote",
    });
    const [kept, dropped] = output.mock.calls.map((call) =>
      JSON.parse(String(call[0])),
    );
    expect(kept).toMatchObject({ refusal_code: "branch_refused" });
    expect(dropped).not.toHaveProperty("refusal_code");
  });
  it("keeps a coordinator bring's trigger, project id and step, and drops anything else in those fields", () => {
    const output = vi.spyOn(console, "warn").mockImplementation(() => {});
    const project = "3b2f6a9e-1c44-4d5e-9e8a-000000000002";
    diagnostic("test", "WARNING", "factory_coordinator_bring", {
      bring_trigger: "pick",
      project_id: project,
      bring: "own_sign_in",
    });
    diagnostic("test", "WARNING", "factory_coordinator_bring", {
      bring_trigger: "private-trigger",
      project_id: "private project",
      bring: "private-step",
    });
    const [kept, dropped] = output.mock.calls.map((call) =>
      JSON.parse(String(call[0])),
    );
    expect(kept).toMatchObject({
      bring_trigger: "pick",
      project_id: project,
      bring: "own_sign_in",
    });
    for (const field of ["bring_trigger", "project_id", "bring"])
      expect(dropped).not.toHaveProperty(field);
    expect(JSON.stringify(dropped)).not.toContain("private");
  });
});

describe("a request's and a start's fields", () => {
  it("keeps a request's method, route shape and Chromium error, and drops any other text in them", () => {
    const output = vi.spyOn(console, "warn").mockImplementation(() => {});
    diagnostic("test", "WARNING", "window_request_failed", {
      http_method: "PUT",
      route: "/api/v1/factory/work-items/{}/gate",
      net_error: "net::ERR_CONNECTION_REFUSED",
    });
    diagnostic("test", "WARNING", "window_request_failed", {
      http_method: "private-method",
      route: "/api/v1/projects/private-project.md",
      net_error: "private error",
    });
    const [kept, dropped] = output.mock.calls.map((call) =>
      JSON.parse(String(call[0])),
    );
    expect(kept).toMatchObject({
      http_method: "PUT",
      route: "/api/v1/factory/work-items/{}/gate",
      net_error: "net::ERR_CONNECTION_REFUSED",
    });
    for (const field of ["http_method", "route", "net_error"])
      expect(dropped).not.toHaveProperty(field);
    expect(JSON.stringify(dropped)).not.toContain("private");
  });

  it("keeps a step's index and a list of step durations, and drops a list with anything else in it", () => {
    const output = vi.spyOn(console, "warn").mockImplementation(() => {});
    diagnostic("test", "WARNING", "timed_steps", {
      step_index: 3,
      step_durations_ms: [0, 12, 4000],
    });
    diagnostic("test", "WARNING", "timed_steps", {
      step_index: -1,
      step_durations_ms: [1, "private"],
    });
    diagnostic("test", "WARNING", "timed_steps", {
      step_durations_ms: Array.from({ length: 17 }, () => 1),
    });
    const lines = output.mock.calls.map((call) => JSON.parse(String(call[0])));
    expect(lines[0]).toMatchObject({
      step_index: 3,
      step_durations_ms: [0, 12, 4000],
    });
    expect(lines[1]).not.toHaveProperty("step_index");
    expect(lines[1]).not.toHaveProperty("step_durations_ms");
    expect(lines[2]).not.toHaveProperty("step_durations_ms");
  });
});

describe("the diagnostic sink", () => {
  it("takes every line from INFO up, whatever the console's level, and nothing below INFO by default", () => {
    vi.stubEnv("LOG_LEVEL", "");
    const consoleInfo = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const lines: string[] = [];
    setDiagnosticSink((line) => lines.push(line));
    diagnostic("test", "DEBUG", "detail");
    diagnostic("test", "INFO", "ordinary_step", { duration_ms: 5 });
    diagnostic("test", "WARNING", "warned");
    expect(lines.map((line) => JSON.parse(line).event)).toEqual([
      "ordinary_step",
      "warned",
    ]);
    expect(JSON.parse(lines[0]).duration_ms).toBe(5);
    expect(consoleInfo).not.toHaveBeenCalled();
  });

  it("takes DEBUG lines too when LOG_LEVEL asks for them", () => {
    vi.stubEnv("LOG_LEVEL", "DEBUG");
    vi.spyOn(console, "log").mockImplementation(() => {});
    const lines: string[] = [];
    setDiagnosticSink((line) => lines.push(line));
    diagnostic("test", "DEBUG", "detail");
    expect(lines).toHaveLength(1);
  });

  it("never lets a failing sink reach the caller, and still writes the console", () => {
    const output = vi.spyOn(console, "warn").mockImplementation(() => {});
    setDiagnosticSink(() => {
      throw new Error("disk full");
    });
    expect(() => diagnostic("test", "WARNING", "still_logged")).not.toThrow();
    expect(output).toHaveBeenCalledOnce();
  });
});
