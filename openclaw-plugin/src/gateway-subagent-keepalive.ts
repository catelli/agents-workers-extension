/**
 * O OpenClaw guarda a implementação real de `subagent.run` / `waitForRun` em
 * `globalThis[Symbol.for("openclaw.plugin.gatewaySubagentRuntime")].subagent`
 * (ver runtime-DEyRbZX5.js). Após hot-reload do **módulo** do plugin, esse ponteiro
 * pode ficar `undefined`; variáveis em módulo também perdem o cache.
 *
 * Guardamos uma cópia de segurança em `globalThis` (sobrevive a reload do plugin)
 * e repomos quando o singleton oficial estiver vazio.
 */
import { log } from "./runtime-ref.js";
import { setGatewaySubagentRuntimeOpenClaw } from "./openclaw-runtime-bridge.js";

const SUBAGENT_STATE_KEY = Symbol.for("openclaw.plugin.gatewaySubagentRuntime");
/** Backup da implementação — não usar variável de módulo (perde-se no hot-reload). */
const IMPL_BACKUP_KEY = Symbol.for("openclaw.agentsWorkers.gatewaySubagentImplBackup");

type GatewaySubagentState = { subagent?: unknown };

function resolveSingleton<T extends object>(key: symbol, create: () => T): T {
  const g = globalThis as unknown as Record<symbol, T>;
  if (Object.prototype.hasOwnProperty.call(g, key)) {
    return g[key]!;
  }
  const v = create();
  g[key] = v;
  return v;
}

function getState(): GatewaySubagentState {
  return resolveSingleton(SUBAGENT_STATE_KEY, () => ({ subagent: undefined }));
}

function getBackup(): unknown {
  return (globalThis as unknown as Record<symbol, unknown>)[IMPL_BACKUP_KEY];
}

function setBackup(impl: unknown): void {
  (globalThis as unknown as Record<symbol, unknown>)[IMPL_BACKUP_KEY] = impl;
}

/** Actualiza o backup quando o singleton oficial tem implementação. */
export function touchGatewaySubagentCache(): void {
  const s = getState();
  if (s.subagent) {
    setBackup(s.subagent);
  }
}

/** Chamar após `subagent.run` ter sucesso — garante backup antes de reload do plugin. */
export function primeBackupAfterSuccessfulSubagentRun(): void {
  touchGatewaySubagentCache();
  const s = getState();
  log(
    "info",
    `[agents-workers] keepalive prime after run — hasSubagent=${Boolean(s.subagent)} hasBackup=${Boolean(getBackup())}`,
  );
}

/**
 * Se o global perdeu o ponteiro (reload do plugin ou limpeza), repõe a partir do
 * backup em `globalThis`.
 */
export function ensureGatewaySubagentBinding(): void {
  const s = getState();
  const backup = getBackup();
  if (!s.subagent) {
    log(
      "warn",
      `[agents-workers] keepalive ensure — subagent missing, backup=${Boolean(backup)}`,
    );
  }

  if (s.subagent) {
    setBackup(s.subagent);
    return;
  }
  if (backup !== undefined) {
    try {
      setGatewaySubagentRuntimeOpenClaw(backup);
    } catch (e) {
      log("error", `[agents-workers] keepalive setGatewaySubagentRuntimeOpenClaw failed: ${e}`);
      s.subagent = backup;
    }
    log(
      "warn",
      "[agents-workers] gateway subagent was empty — restored via OpenClaw setter + globalThis backup",
    );
    return;
  }
  log(
    "error",
    "[agents-workers] gateway subagent unset and no backup — subagent.run will fail until gateway restart",
  );
}
