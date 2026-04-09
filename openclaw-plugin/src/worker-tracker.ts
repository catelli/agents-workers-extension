/**
 * Aguarda a conclusão de um run de worker e grava a resposta na store.
 *
 * IMPORTANTE: deve ser chamado com `await` ainda dentro do handler HTTP do plugin
 * (antes de `res.end`). OpenClaw só expõe `runtime.subagent.waitForRun` e
 * `getSessionMessages` enquanto o pedido ao gateway está activo; tarefas em
 * background após o handler terminam perdem esse scope e falham com:
 * "Plugin runtime subagent methods are only available during a gateway request."
 */
import { randomUUID } from "node:crypto";
import { getRuntime, log } from "./runtime-ref.js";
import { ensureGatewaySubagentBinding, touchGatewaySubagentCache } from "./gateway-subagent-keepalive.js";
import { loadStore, saveStore, withStoreLock } from "./store-persist.js";
import { broadcastSse } from "./sse-hub.js";
import type { MessageEntry } from "./store-types.js";

export type WorkerRunInfo = {
  runId: string;
  messageId: string;
  rosterId: string;
  sessionKey: string;
};

function logStoreTail(store: { messages: MessageEntry[] }, label: string, lookForId: string): void {
  const tail = store.messages.slice(-6);
  const summary = tail
    .map((m) => `${m.id.slice(0, 8)}:${m.direction}:${m.state ?? "?"}`)
    .join(" | ");
  log("info", `[agents-workers] collect ${label} — totalMsgs=${store.messages.length} lookFor=${lookForId.slice(0, 8)}… tail=[${summary}]`);
}

/**
 * Aguarda o run, lê a sessão e actualiza a store (mensagem saída + resposta entrada).
 * Chamar apenas a partir do handler HTTP, com a mensagem já persistida em `working`.
 */
export async function awaitWorkerRunAndCollectReply(info: WorkerRunInfo): Promise<void> {
  log(
    "info",
    `[agents-workers] collect START messageId=${info.messageId.slice(0, 8)}… runId=${info.runId} rosterId=${info.rosterId} sessionKey=${info.sessionKey}`,
  );

  touchGatewaySubagentCache();
  ensureGatewaySubagentBinding();

  const runtime = getRuntime();
  if (!runtime) {
    log("warn", `[agents-workers] awaitWorkerRunAndCollectReply — runtime null`);
    await withStoreLock(async () => {
      const store = await loadStore();
      let pendingIdx = -1;
      for (let i = store.messages.length - 1; i >= 0; i--) {
        if (store.messages[i].id === info.messageId && store.messages[i].state === "working") {
          pendingIdx = i;
          break;
        }
      }
      if (pendingIdx !== -1) {
        store.messages[pendingIdx].state = "failed";
        store.messages[pendingIdx].deliveryError = "runtime unavailable";
        await saveStore(store);
        broadcastSse("message", store.messages[pendingIdx]);
      }
    });
    return;
  }

  log("info", `[agents-workers] waiting for run ${info.runId} (sessionKey=${info.sessionKey})`);

  let outcome: "ok" | "error" | "timeout" = "ok";
  try {
    const result = await runtime.subagent.waitForRun({
      runId: info.runId,
      timeoutMs: 5 * 60_000, // 5 minutes
    });
    outcome = result.status;
    log("info", `[agents-workers] run ${info.runId} finished — status=${outcome}`);
  } catch (e) {
    log("error", `[agents-workers] waitForRun error for ${info.runId}: ${e}`);
    outcome = "error";
  }

  touchGatewaySubagentCache();
  ensureGatewaySubagentBinding();

  let replyText: string | null = null;
  if (outcome === "ok") {
    try {
      const sessionResult = await runtime.subagent.getSessionMessages({
        sessionKey: info.sessionKey,
        limit: 10,
      });
      const msgs = sessionResult.messages as Array<{ role?: string; content?: unknown }>;
      const roles = msgs.map((m) => m.role ?? "?").join(",");
      log("info", `[agents-workers] getSessionMessages — count=${msgs.length} roles=[${roles}]`);

      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        if (m.role !== "assistant") continue;
        if (typeof m.content === "string") {
          replyText = m.content.trim();
        } else if (Array.isArray(m.content)) {
          replyText = (m.content as Array<{ text?: string }>)
            .map((c) => c.text ?? "")
            .join("")
            .trim();
        }
        if (replyText) break;
      }
      if (replyText) {
        const preview = replyText.length > 120 ? `${replyText.slice(0, 120)}…` : replyText;
        log("info", `[agents-workers] collect — assistant reply preview: ${preview}`);
      }
    } catch (e) {
      log("error", `[agents-workers] getSessionMessages failed: ${e}`);
    }
  }

  try {
    await withStoreLock(async () => {
      const store = await loadStore();
      logStoreTail(store, "after loadStore (before patch)", info.messageId);

      let pendingIdx = -1;
      for (let i = store.messages.length - 1; i >= 0; i--) {
        if (store.messages[i].id === info.messageId && store.messages[i].state === "working") {
          pendingIdx = i;
          break;
        }
      }

      if (pendingIdx === -1) {
        log(
          "warn",
          `[agents-workers] collect — NO pending out-message with id=${info.messageId.slice(0, 8)}… and state=working (cannot mark delivered / attach reply). outcome=${outcome}`,
        );
      } else {
        log("info", `[agents-workers] collect — found pending at idx=${pendingIdx} state will update`);
      }

      if (outcome !== "ok") {
        if (pendingIdx !== -1) {
          store.messages[pendingIdx].state = "failed";
          store.messages[pendingIdx].deliveryError = `run ended with status: ${outcome}`;
          broadcastSse("message", store.messages[pendingIdx]);
        }
        await saveStore(store);
        return;
      }

      if (pendingIdx !== -1) {
        store.messages[pendingIdx].state = "delivered";
        store.messages[pendingIdx].deliveryRunId = info.runId;
        broadcastSse("message", store.messages[pendingIdx]);
      }

      if (replyText) {
        const rosterEntry = store.roster.find((r) => r.id === info.rosterId);
        const inbound: MessageEntry = {
          id: randomUUID(),
          targetAgentId: info.rosterId,
          agentName: rosterEntry?.name ?? info.rosterId,
          resolvedSessionKey: info.sessionKey,
          body: replyText,
          direction: "in",
          createdAt: Date.now(),
          state: "delivered",
        };
        store.messages.push(inbound);
        broadcastSse("message", inbound);
        log(
          "info",
          `[agents-workers] collect DONE — inbound id=${inbound.id.slice(0, 8)}… chars=${replyText.length} from ${rosterEntry?.name ?? info.rosterId}`,
        );
      } else {
        log("warn", `[agents-workers] no assistant reply text (outcome=${outcome}) sessionKey=${info.sessionKey}`);
      }

      await saveStore(store);
      log("info", `[agents-workers] collect — saveStore OK totalMsgs=${store.messages.length}`);
    });
  } catch (e) {
    log("error", `[agents-workers] persist after run failed: ${e}`);
    await withStoreLock(async () => {
      const store = await loadStore();
      let pendingIdx = -1;
      for (let i = store.messages.length - 1; i >= 0; i--) {
        if (store.messages[i].id === info.messageId && store.messages[i].state === "working") {
          pendingIdx = i;
          break;
        }
      }
      if (pendingIdx !== -1) {
        store.messages[pendingIdx].state = "failed";
        store.messages[pendingIdx].deliveryError =
          e instanceof Error ? e.message : String(e);
        await saveStore(store);
        broadcastSse("message", store.messages[pendingIdx]);
      }
    });
  }

  log("info", `[agents-workers] collect FINISH messageId=${info.messageId.slice(0, 8)}… runId=${info.runId}`);
}
