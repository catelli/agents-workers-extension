import type { PluginRuntime } from "openclaw/plugin-sdk";
import type { PluginLogger } from "openclaw/plugin-sdk";

let _runtime: PluginRuntime | null = null;
let _logger: PluginLogger | null = null;

export function setRuntime(r: PluginRuntime, logger: PluginLogger): void {
  _runtime = r;
  _logger = logger;
  log("info", "[agents-workers] runtime-ref: runtime set successfully");
}

export function getRuntime(): PluginRuntime | null {
  return _runtime;
}

/** Logs to the OpenClaw gateway log file (visible in journald / log file). */
export function log(level: "info" | "warn" | "error", msg: string, meta?: Record<string, unknown>): void {
  if (_logger) {
    _logger[level](msg);
  } else {
    // Fallback to console (also captured by OpenClaw)
    (level === "error" ? console.error : console.log)("[agents-workers-fallback]", msg, meta ?? "");
  }
}
