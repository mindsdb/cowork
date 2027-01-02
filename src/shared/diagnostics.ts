/** Diagnostic output contains stable events and safe metadata, never caller values. */
import { RELAUNCH_INTENTS, SESSION_ID_PATTERN } from "./factory-contract";
import {
  COORDINATOR_BRING_TRIGGERS,
  COORDINATOR_BRINGS,
  LAUNCH_REFUSAL_CODES,
  PROJECT_ID_PATTERN,
  RESUME_FAILURES,
} from "./factory-launch";

type Level = "DEBUG" | "INFO" | "WARNING" | "ERROR";
interface RuntimeSettings {
  process?: { env?: Record<string, string | undefined> };
  localStorage?: { getItem(name: string): string | null };
}
// V8 exposes stack as a native accessor; never call an error's custom getter.
const nativeStackGetter = Object.getOwnPropertyDescriptor(
  new Error(),
  "stack",
)?.get;
const levels: Record<Level, number> = {
  DEBUG: 10,
  INFO: 20,
  WARNING: 30,
  ERROR: 40,
};

/* Where desktop main also writes each line: its desktop.log
   (src/main/desktop-log.ts). The sink takes every line from INFO up, whatever
   LOG_LEVEL says, so a packaged run, whose console keeps WARNING and up, still
   keeps the steps before a failure. Null in the renderer and in tests, which
   write to the console alone. */
let sink: ((line: string) => void) | null = null;

export function setDiagnosticSink(next: ((line: string) => void) | null): void {
  sink = next;
}

/* The values a request's fields may hold: its method, the shape of its route
   (requestRoute in src/main/window-request-log.ts, which keeps API words and
   reads any other segment as `{}`), and Chromium's error name. */
const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const ROUTE_SHAPE = /^(?:\/(?:[a-z]+(?:[-_][a-z]+)*|v[0-9]+|\{\}|\*)?){1,16}$/;
const NET_ERROR = /^net::ERR_[A-Z0-9_]{1,64}$/;
/* The most step durations one line keeps. */
const MAX_STEP_DURATIONS = 16;

function configuredLevel(): number {
  const runtime = globalThis as RuntimeSettings;
  try {
    const value =
      runtime.process?.env?.LOG_LEVEL ||
      runtime.localStorage?.getItem("diagnostic_log_level") ||
      "WARNING";
    return levels[value.toUpperCase() as Level] ?? levels.WARNING;
  } catch {
    return levels.WARNING;
  }
}

export function diagnostic(
  logger: string,
  level: Level,
  event: string,
  ...values: unknown[]
): void {
  const configured = configuredLevel();
  const toConsole = levels[level] >= configured;
  const target = levels[level] >= Math.min(configured, levels.INFO) ? sink : null;
  if (!toConsole && !target) return;
  const payload: Record<
    string,
    string | number | number[] | { file: string; line: number; column: number }[]
  > = {
    logged_at: new Date().toISOString(),
    logger,
    log_level: level,
    event,
    message: event.replace(/_/g, " "),
  };
  for (const value of values) {
    try {
      if (value instanceof Error) {
        const constructor = Object.getOwnPropertyDescriptor(
          Object.getPrototypeOf(value),
          "constructor",
        )?.value;
        const name =
          typeof constructor === "function" ? constructor.name : "Error";
        payload.error_type = /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name)
          ? name
          : "Error";
        const stackProperty = Object.getOwnPropertyDescriptor(value, "stack");
        const stack =
          stackProperty && "value" in stackProperty
            ? stackProperty.value
            : nativeStackGetter?.call(value);
        if (typeof stack === "string") {
          payload.exception_frames = stack
            .split("\n")
            .slice(1, 33)
            .flatMap((frame) => {
              const location =
                /([A-Za-z0-9_.-]+\.(?:js|jsx|ts|tsx))(?:\?[^)\n]*)?:(\d+):(\d+)/.exec(
                  frame,
                );
              return location
                ? [
                    {
                      file: location[1],
                      line: Number(location[2]),
                      column: Number(location[3]),
                    },
                  ]
                : [];
            });
        }
      }
      if (value !== null && typeof value === "object") {
        // Read only own data properties: a diagnostic must not invoke a getter.
        for (const field of [
          "server_version",
          "agent_version",
          "target_version",
          "build_channel",
          "outcome",
          "device_key_id",
          "count",
          "duration_ms",
          "exit_code",
          "http_status",
          "exit_signal",
          "config_field",
          "config_source",
          "setting_key",
          "reason",
          "session_id",
          "intent",
          "relaunch_reason",
          "pid",
          "http_method",
          "route",
          "net_error",
          "step_index",
          "bring_trigger",
          "project_id",
          "bring",
          "refusal_code",
        ]) {
          const entry = Object.getOwnPropertyDescriptor(value, field)?.value;
          if (
            (field === "count" || field === "duration_ms" || field === "step_index") &&
            Number.isSafeInteger(entry) &&
            entry >= 0
          )
            payload[field] = entry;
          else if (field === "exit_code" && Number.isSafeInteger(entry))
            payload[field] = entry;
          else if (field === "pid" && Number.isSafeInteger(entry) && entry > 0)
            payload[field] = entry;
          else if (
            field === "http_status" &&
            Number.isSafeInteger(entry) &&
            entry >= 100 &&
            entry <= 599
          )
            payload[field] = entry;
          else if (
            typeof entry === "string" &&
            ((field.endsWith("_version") &&
              /^[0-9]+(?:\.[0-9]+)*(?:(?:rc|a|b|dev)[0-9]+)?$/.test(entry)) ||
              (field === "build_channel" &&
                ["prod", "dev", "staging", "unknown"].includes(entry)) ||
              (field === "outcome" &&
                [
                  "repair",
                  "not-prod",
                  "unknown-installed-version",
                  "on-stream",
                  "no-latest-version",
                  "latest-not-stable",
                ].includes(entry)) ||
              (field === "exit_signal" && /^SIG[A-Z0-9]{1,12}$/.test(entry)) ||
              (field === "config_source" && entry === "/brand/brand.js") ||
              (field === "config_field" &&
                [
                  "productName",
                  "skin",
                  "theme",
                  "logoUrl",
                  "iconUrl",
                  "appleTouchIconUrl",
                  "skinLocked",
                ].includes(entry)) ||
              (field === "setting_key" &&
                [
                  "planning_model",
                  "coding_model",
                  "image_model",
                  "conversation_model",
                  "intent_model",
                ].includes(entry)) ||
              (field === "device_key_id" &&
                /^hub:anton:[a-f0-9]{16,64}$/.test(entry)) ||
              // AgentListFailure in main/factory/agent-list.ts.
              (field === "reason" &&
                ["missing", "exit", "timeout", "not_json", "other"].includes(
                  entry,
                )) ||
              /* A Factory session id is a random UUID that desktop main or
                 the sidecar makes, never user data. */
              (field === "session_id" && SESSION_ID_PATTERN.test(entry)) ||
              (field === "intent" &&
                (RELAUNCH_INTENTS as readonly string[]).includes(entry)) ||
              (field === "relaunch_reason" &&
                (RESUME_FAILURES as readonly string[]).includes(entry)) ||
              // A coordinator's bring with no click (CoordinatorBringLog).
              (field === "bring_trigger" &&
                (COORDINATOR_BRING_TRIGGERS as readonly string[]).includes(
                  entry,
                )) ||
              (field === "project_id" && PROJECT_ID_PATTERN.test(entry)) ||
              (field === "bring" &&
                (COORDINATOR_BRINGS as readonly string[]).includes(entry)) ||
              // Why a launch started nothing (LaunchRefusal).
              (field === "refusal_code" &&
                LAUNCH_REFUSAL_CODES.includes(entry)) ||
              (field === "http_method" && HTTP_METHODS.includes(entry)) ||
              (field === "route" &&
                entry.length <= 200 &&
                ROUTE_SHAPE.test(entry)) ||
              (field === "net_error" && NET_ERROR.test(entry)))
          )
            payload[field] = entry;
        }
        const steps = Object.getOwnPropertyDescriptor(
          value,
          "step_durations_ms",
        )?.value;
        const stepCount = Array.isArray(steps)
          ? Object.getOwnPropertyDescriptor(steps, "length")?.value
          : undefined;
        const durations =
          Number.isSafeInteger(stepCount) && stepCount <= MAX_STEP_DURATIONS
            ? Array.from(
                { length: stepCount },
                (_, index) =>
                  Object.getOwnPropertyDescriptor(steps, index)?.value,
              )
            : [];
        if (
          durations.length > 0 &&
          durations.every((step) => Number.isSafeInteger(step) && step >= 0)
        )
          payload.step_durations_ms = durations;
        const status = Object.getOwnPropertyDescriptor(value, "status")?.value;
        if (Number.isInteger(status) && status >= 400 && status <= 599)
          payload.status_code = status;
        const requestId = Object.getOwnPropertyDescriptor(
          value,
          "request_id",
        )?.value;
        if (
          typeof requestId === "string" &&
          /^[a-f0-9-]{32,36}$/i.test(requestId)
        )
          payload.request_id = requestId;
      }
    } catch {
      // Hostile proxies and unavailable metadata must not break the caller.
    }
  }
  const line = JSON.stringify(payload);
  if (toConsole) {
    const write =
      level === "ERROR"
        ? console.error
        : level === "WARNING"
          ? console.warn
          : console.log;
    write(line);
  }
  try {
    target?.(line);
  } catch {
    // A sink that fails must not break the caller.
  }
}
