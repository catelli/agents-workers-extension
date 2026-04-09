import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { AgentsWorkersDiskStore, MessageEntry, RosterEntry, RosterStatus } from "./store-types.js";
import { loadStore, saveStore, withStoreLock } from "./store-persist.js";
import { runSerialized } from "./session-run-queue.js";
import type { AgentRecord } from "./state.js";
import { getRuntime, log } from "./runtime-ref.js";
import { provisionAgent, deprovisionAgent, readAgentMemory, writeAgentMemory, buildAgentsMd } from "./agent-provisioner.js";
import { addSseClient, broadcastSse } from "./sse-hub.js";
import { awaitWorkerRunAndCollectReply } from "./worker-tracker.js";
import {
  ensureGatewaySubagentBinding,
  primeBackupAfterSuccessfulSubagentRun,
  touchGatewaySubagentCache,
} from "./gateway-subagent-keepalive.js";
import { getOpenClawPluginGatewayScope, runWithGatewayScope } from "./gateway-scope.js";
import { extractOpenClawMessageText, mapRoleToDirection } from "./session-transcript.js";

const ROUTE_PREFIX = "/agents-workers/v1";

function searchParamsFromReq(req: IncomingMessage): URLSearchParams {
  const url = req.url ?? "/";
  const q = url.indexOf("?");
  return q === -1 ? new URLSearchParams() : new URLSearchParams(url.slice(q + 1));
}

/** Serialização por sessão + reentrada no ALS do pedido HTTP (subagent + collect). */
async function runSerializedInGatewayScope(
  sessionKey: string,
  gatewayScope: ReturnType<typeof getOpenClawPluginGatewayScope>,
  fn: () => Promise<void>,
): Promise<void> {
  await runSerialized(sessionKey, async () => {
    touchGatewaySubagentCache();
    if (gatewayScope) {
      await runWithGatewayScope(gatewayScope, fn);
    } else {
      log("warn", "[agents-workers] gatewayScope missing — subagent may fail outside ALS");
      await fn();
    }
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(payload));
  res.end(payload);
}

function pathnameFromReq(req: IncomingMessage): string {
  const url = req.url ?? "/";
  const q = url.indexOf("?");
  return q === -1 ? url : url.slice(0, q);
}

/** Barras finais ou proxies faziam falhar rotas exactas (ex.: ingest caía no POST /messages genérico). */
function normalizeGatewayPathname(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.replace(/\/+$/, "");
  }
  return pathname;
}

function isPostIngestChatTurnPath(pathname: string): boolean {
  const suffix = "/messages/ingest-chat-turn";
  return pathname === `${ROUTE_PREFIX}${suffix}` || pathname.endsWith(suffix);
}

function isPostSyncFromOpenclawPath(pathname: string): boolean {
  const suffix = "/messages/sync-from-openclaw";
  return pathname === `${ROUTE_PREFIX}${suffix}` || pathname.endsWith(suffix);
}

/** POST que envia texto ao agente (subagent) — só este path, não sub-rotas. */
function isExactPostMessagesCollectionPath(pathname: string): boolean {
  return pathname === `${ROUTE_PREFIX}/messages`;
}

export function readJsonBody(req: IncomingMessage, maxBytes = 65536): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("payload_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("invalid_json"));
      }
    });
    req.on("error", reject);
  });
}

function rosterPathSegments(pathname: string): { id: string | null } {
  const base = `${ROUTE_PREFIX}/roster`;
  if (pathname === base || pathname === `${base}/`) {
    return { id: null };
  }
  if (pathname.startsWith(`${base}/`)) {
    const rest = pathname.slice(base.length + 1).replace(/\/$/, "");
    const id = rest.split("/")[0];
    return id ? { id } : { id: null };
  }
  return { id: null };
}

export async function handleGatewayRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  snapshot: { agents: AgentRecord[]; updatedAt: string },
): Promise<boolean> {
  const pathname = normalizeGatewayPathname(pathnameFromReq(req));
  if (!pathname.startsWith(ROUTE_PREFIX)) {
    return false;
  }

  try {
    /** Síncrono antes de qualquer await: repõe binding global do subagent + ALS do pedido. */
    ensureGatewaySubagentBinding();
    touchGatewaySubagentCache();
    const gatewayHttpScope = getOpenClawPluginGatewayScope();

    // --- snapshot (GET) ---
    if (
      req.method === "GET" &&
      (pathname === ROUTE_PREFIX ||
        pathname === `${ROUTE_PREFIX}/` ||
        pathname === `${ROUTE_PREFIX}/snapshot`)
    ) {
      sendJson(res, 200, snapshot);
      return true;
    }

    // --- roster ---
    if (pathname.startsWith(`${ROUTE_PREFIX}/roster`)) {
      const { id } = rosterPathSegments(pathname);

      // ── Memory sub-resource: GET /roster/:id/memory  PUT /roster/:id/memory ──
      const memMatch = pathname.match(
        new RegExp(`^${ROUTE_PREFIX}/roster/([^/]+)/memory/?$`),
      );
      if (memMatch) {
        const rid = decodeURIComponent(memMatch[1]);
        const store = await loadStore();
        const entry = store.roster.find((r) => r.id === rid);
        if (!entry) {
          sendJson(res, 404, { error: "not_found" });
          return true;
        }
        if (!entry.agentId) {
          sendJson(res, 404, { error: "no_agent_provisioned" });
          return true;
        }

        if (req.method === "GET") {
          const content = await readAgentMemory(entry.agentId);
          sendJson(res, 200, { content: content ?? buildAgentsMd(entry) });
          return true;
        }
        if (req.method === "PUT") {
          const body = (await readJsonBody(req)) as Record<string, unknown> | undefined;
          const content = typeof body?.content === "string" ? body.content : "";
          await writeAgentMemory(entry.agentId, content);
          sendJson(res, 200, { ok: true });
          return true;
        }
        sendJson(res, 405, { error: "method_not_allowed" });
        return true;
      }

      if (req.method === "GET" && (pathname === `${ROUTE_PREFIX}/roster` || pathname === `${ROUTE_PREFIX}/roster/`)) {
        const store = await loadStore();
        sendJson(res, 200, {
          roster: store.roster,
          liveAgents: snapshot.agents,
          updatedAt: snapshot.updatedAt,
        });
        return true;
      }

      if (req.method === "POST" && id === null) {
        const body = (await readJsonBody(req)) as Record<string, unknown> | undefined;
        const name = typeof body?.name === "string" ? body.name.trim() : "";
        const role = typeof body?.role === "string" ? body.role.trim() : "";
        if (!name || !role) {
          sendJson(res, 400, { error: "name_and_role_required" });
          return true;
        }
        const skillsRaw = body?.skills;
        const skills: string[] = Array.isArray(skillsRaw)
          ? skillsRaw.filter((x): x is string => typeof x === "string").map((s) => s.trim()).filter(Boolean)
          : typeof skillsRaw === "string"
            ? skillsRaw.split(/[,;]+/).map((s) => s.trim()).filter(Boolean)
            : [];

        const store = await loadStore();
        const entry: RosterEntry = {
          id: randomUUID(),
          name,
          role,
          skills,
          status: "active",
          createdAt: Date.now(),
        };

        // Provision the agent in OpenClaw (async, non-blocking for response)
        const agentId = await provisionAgent({ name, role, skills });
        if (agentId) {
          entry.agentId = agentId;
          log("info", `[agents-workers] hired '${name}' → agentId='${agentId}'`);
        } else {
          log("warn", `[agents-workers] hired '${name}' but OpenClaw agent provisioning failed (runtime may not be ready)`);
        }

        store.roster.push(entry);
        await saveStore(store);
        sendJson(res, 201, { roster: entry });
        return true;
      }

      if (req.method === "PATCH" && id) {
        const body = (await readJsonBody(req)) as Record<string, unknown> | undefined;
        const store = await loadStore();
        const idx = store.roster.findIndex((r) => r.id === id);
        if (idx === -1) {
          sendJson(res, 404, { error: "not_found" });
          return true;
        }

        // Status / vacation
        const st = body?.status;
        if (st === "active" || st === "vacation" || st === "fired") {
          store.roster[idx].status = st as RosterStatus;
        }
        if (typeof body?.vacationUntil === "number") {
          store.roster[idx].vacationUntil = body.vacationUntil;
        } else if (body?.vacationUntil === null) {
          delete store.roster[idx].vacationUntil;
        }

        // Metadata (name / role / skills) — save to store only;
        // the memory file is managed separately via PUT /roster/:id/memory
        if (typeof body?.name === "string" && body.name.trim()) {
          store.roster[idx].name = (body.name as string).trim();
        }
        if (typeof body?.role === "string" && body.role.trim()) {
          store.roster[idx].role = (body.role as string).trim();
        }
        if (Array.isArray(body?.skills)) {
          store.roster[idx].skills = (body.skills as unknown[])
            .filter((x): x is string => typeof x === "string")
            .map((s) => s.trim())
            .filter(Boolean);
        } else if (typeof body?.skills === "string") {
          store.roster[idx].skills = (body.skills as string)
            .split(/[,;]+/)
            .map((s) => s.trim())
            .filter(Boolean);
        }

        await saveStore(store);
        sendJson(res, 200, { roster: store.roster[idx] });
        return true;
      }

      if (req.method === "DELETE" && id) {
        const store = await loadStore();
        const idx = store.roster.findIndex((r) => r.id === id);
        if (idx === -1) {
          sendJson(res, 404, { error: "not_found" });
          return true;
        }
        const entry = store.roster[idx];
        entry.status = "fired";
        // Remove from OpenClaw config
        if (entry.agentId) {
          await deprovisionAgent(entry.agentId);
        }
        await saveStore(store);
        sendJson(res, 200, { ok: true, roster: entry });
        return true;
      }

      sendJson(res, 405, { error: "method_not_allowed" });
      return true;
    }

    // --- SSE stream ---
    if (req.method === "GET" && pathname === `${ROUTE_PREFIX}/events`) {
      addSseClient(req, res);
      return true; // connection stays open — do NOT call res.end()
    }

    // --- messages ---
    if (pathname.startsWith(`${ROUTE_PREFIX}/messages`)) {
      // Extrai o ID da mensagem de /messages/:id
      const msgBase = `${ROUTE_PREFIX}/messages`;
      const msgIdMatch = pathname.startsWith(`${msgBase}/`)
        ? pathname.slice(msgBase.length + 1).split("/")[0]
        : null;
      const reservedMsgSegments = new Set([
        "debug",
        "openclaw-session",
        "sync-from-openclaw",
        "ingest-chat-turn",
      ]);
      const msgId =
        msgIdMatch && !reservedMsgSegments.has(msgIdMatch) ? msgIdMatch : null;

      // DELETE /messages/:id — apaga da lista
      if (req.method === "DELETE" && msgId) {
        const store = await loadStore();
        const idx = store.messages.findIndex((m) => m.id === msgId);
        if (idx === -1) {
          sendJson(res, 404, { error: "message_not_found" });
          return true;
        }
        store.messages.splice(idx, 1);
        await saveStore(store);
        sendJson(res, 200, { ok: true });
        return true;
      }

      // PATCH /messages/:id — retry
      if (req.method === "PATCH" && msgId) {
        const store = await loadStore();
        const idx = store.messages.findIndex((m) => m.id === msgId);
        if (idx === -1) {
          sendJson(res, 404, { error: "message_not_found" });
          return true;
        }
        const msg = store.messages[idx];
        const runtime = getRuntime();
        log("info", `[agents-workers] retry ${msgId} — target=${msg.targetAgentId} runtimeReady=${runtime !== null}`);

        if (!runtime) {
          sendJson(res, 503, { error: "runtime_not_ready" });
          return true;
        }

        // Re-dispatch via the same logic as POST
        const rosterEntry = store.roster.find((r) => r.id === msg.targetAgentId && r.status === "active");

        if (rosterEntry) {
          const workerSessionKey = `worker:${rosterEntry.id}`;
          const systemPrompt = [
            `Chamas-te ${rosterEntry.name} e és ${rosterEntry.role}.`,
            rosterEntry.skills.length > 0 ? `As tuas especialidades: ${rosterEntry.skills.join(", ")}.` : "",
            "Responde sempre em português do brasil.",
          ].filter(Boolean).join(" ");

          msg.state = "working";
          msg.deliveryError = undefined;
          msg.resolvedSessionKey = workerSessionKey;
          log("info", `[agents-workers] retry worker — sessionKey=${workerSessionKey}`);

          const runWorkerRetryFlow = async () => {
            try {
              const result = await runtime.subagent.run({
                sessionKey: workerSessionKey,
                message: msg.body,
                extraSystemPrompt: systemPrompt,
                deliver: false,
                idempotencyKey: `retry:${msg.id}:${Date.now()}`,
              });
              msg.deliveryRunId = result.runId;
              primeBackupAfterSuccessfulSubagentRun();
              log("info", `[agents-workers] retry worker OK — runId=${result.runId}`);
              await withStoreLock(async () => {
                const fresh = await loadStore();
                const i = fresh.messages.findIndex((m) => m.id === msg.id);
                if (i !== -1) {
                  fresh.messages[i] = { ...msg };
                  await saveStore(fresh);
                }
              });
              await awaitWorkerRunAndCollectReply({
                runId: result.runId,
                messageId: msg.id,
                rosterId: rosterEntry.id,
                sessionKey: workerSessionKey,
              });
            } catch (runErr) {
              msg.state = "failed";
              msg.deliveryError = runErr instanceof Error ? runErr.message : String(runErr);
              log("error", `[agents-workers] retry worker FAILED — ${msg.deliveryError}`);
              await withStoreLock(async () => {
                const fresh = await loadStore();
                const i = fresh.messages.findIndex((m) => m.id === msg.id);
                if (i !== -1) {
                  fresh.messages[i] = { ...msg };
                  await saveStore(fresh);
                }
              });
            }
          };

          await runSerializedInGatewayScope(workerSessionKey, gatewayHttpScope, runWorkerRetryFlow);
          const storeAfterRetry = await loadStore();
          const msgOut =
            storeAfterRetry.messages.find((m) => m.id === msg.id) ?? msg;
          sendJson(res, 200, { message: msgOut });
          return true;
        }

        const runningAgents = snapshot.agents.filter((a) => a.status === "running");
        const liveRecord = runningAgents.find(
          (a) =>
            a.agentId === msg.targetAgentId ||
            a.sessionKey === msg.targetAgentId ||
            a.key === msg.targetAgentId,
        );

        if (!liveRecord?.sessionKey) {
          const available = runningAgents.map((a) => a.agentId ?? a.key).filter(Boolean).join(", ") || "nenhum";
          msg.state = "failed";
          msg.deliveryError = `Não encontrado. Disponíveis: [${available}]`;
          await withStoreLock(async () => {
            const fresh = await loadStore();
            const i = fresh.messages.findIndex((m) => m.id === msg.id);
            if (i !== -1) {
              fresh.messages[i] = { ...msg };
              await saveStore(fresh);
            }
          });
          sendJson(res, 200, { message: msg });
          return true;
        }

        msg.state = "working";
        msg.deliveryError = undefined;
        msg.resolvedSessionKey = liveRecord.sessionKey;
        const liveSessionKey = liveRecord.sessionKey;
        log("info", `[agents-workers] retry live subagent.run — sessionKey=${liveSessionKey}`);

        const runLiveRetryFlow = async () => {
          try {
            const result = await runtime.subagent.run({
              sessionKey: liveSessionKey,
              message: msg.body,
              deliver: true,
              idempotencyKey: `retry:${msg.id}:${Date.now()}`,
            });
            msg.deliveryRunId = result.runId;
            primeBackupAfterSuccessfulSubagentRun();
            log("info", `[agents-workers] retry OK — runId=${result.runId}`);
          } catch (runErr) {
            msg.state = "failed";
            msg.deliveryError = runErr instanceof Error ? runErr.message : String(runErr);
            log("error", `[agents-workers] retry FAILED — ${msg.deliveryError}`);
          }
          await withStoreLock(async () => {
            const fresh = await loadStore();
            const i = fresh.messages.findIndex((m) => m.id === msg.id);
            if (i !== -1) {
              fresh.messages[i] = { ...msg };
              await saveStore(fresh);
            }
          });
        };

        await runSerializedInGatewayScope(liveSessionKey, gatewayHttpScope, runLiveRetryFlow);

        sendJson(res, 200, { message: msg });
        return true;
      }

      // GET /messages/debug — diagnóstico sem autenticação extra
      if (req.method === "GET" && pathname === `${ROUTE_PREFIX}/messages/debug`) {
        const runtime = getRuntime();
        sendJson(res, 200, {
          runtimeReady: runtime !== null,
          snapshotAgents: snapshot.agents.map((a) => ({
            key: a.key,
            agentId: a.agentId,
            sessionKey: a.sessionKey,
            status: a.status,
            kind: a.kind,
          })),
          snapshotUpdatedAt: snapshot.updatedAt,
        });
        return true;
      }

      // GET /messages/openclaw-session?targetAgentId= — transcrição bruta da sessão worker:… no OpenClaw
      if (req.method === "GET" && pathname === `${ROUTE_PREFIX}/messages/openclaw-session`) {
        const targetAgentId = (searchParamsFromReq(req).get("targetAgentId") ?? "").trim();
        if (!targetAgentId) {
          sendJson(res, 400, { error: "targetAgentId_required" });
          return true;
        }
        const storePre = await loadStore();
        const rosterEntry = storePre.roster.find((r) => r.id === targetAgentId && r.status === "active");
        if (!rosterEntry) {
          sendJson(res, 404, { error: "roster_not_found_or_inactive" });
          return true;
        }
        const runtime = getRuntime();
        if (!runtime) {
          sendJson(res, 503, { error: "runtime_not_ready" });
          return true;
        }
        const workerSessionKey = `worker:${rosterEntry.id}`;
        let raw: unknown[] = [];
        let err: string | undefined;
        const fetchFlow = async () => {
          touchGatewaySubagentCache();
          ensureGatewaySubagentBinding();
          try {
            const sessionResult = await runtime.subagent.getSessionMessages({
              sessionKey: workerSessionKey,
              limit: 500,
            });
            raw = Array.isArray(sessionResult.messages) ? sessionResult.messages : [];
          } catch (e) {
            err = e instanceof Error ? e.message : String(e);
          }
        };
        await runSerializedInGatewayScope(workerSessionKey, gatewayHttpScope, fetchFlow);
        if (err) {
          sendJson(res, 502, { error: "openclaw_session_fetch_failed", detail: err, sessionKey: workerSessionKey });
          return true;
        }
        sendJson(res, 200, { sessionKey: workerSessionKey, messages: raw });
        return true;
      }

      // POST /messages/sync-from-openclaw — importa turnos em falta para a store (dedupe por corpo+direcção)
      if (req.method === "POST" && isPostSyncFromOpenclawPath(pathname)) {
        const body = (await readJsonBody(req)) as Record<string, unknown> | undefined;
        const targetAgentId =
          typeof body?.targetAgentId === "string" ? body.targetAgentId.trim() : "";
        if (!targetAgentId) {
          sendJson(res, 400, { error: "targetAgentId_required" });
          return true;
        }
        const storePre = await loadStore();
        const rosterEntry = storePre.roster.find((r) => r.id === targetAgentId && r.status === "active");
        if (!rosterEntry) {
          sendJson(res, 404, { error: "roster_not_found_or_inactive" });
          return true;
        }
        const runtime = getRuntime();
        if (!runtime) {
          sendJson(res, 503, { error: "runtime_not_ready" });
          return true;
        }
        const workerSessionKey = `worker:${rosterEntry.id}`;
        let imported = 0;
        let fetchErr: string | undefined;

        const syncFlow = async () => {
          touchGatewaySubagentCache();
          ensureGatewaySubagentBinding();
          let raw: Array<{ role?: string; content?: unknown }> = [];
          try {
            const sessionResult = await runtime.subagent.getSessionMessages({
              sessionKey: workerSessionKey,
              limit: 500,
            });
            raw = Array.isArray(sessionResult.messages)
              ? (sessionResult.messages as Array<{ role?: string; content?: unknown }>)
              : [];
          } catch (e) {
            fetchErr = e instanceof Error ? e.message : String(e);
            return;
          }

          await withStoreLock(async () => {
            const store = await loadStore();
            const re = store.roster.find((r) => r.id === targetAgentId && r.status === "active");
            if (!re) {
              return;
            }
            const fingerprints = new Set(
              store.messages
                .filter((m) => m.targetAgentId === targetAgentId)
                .map((m) => `${m.direction}|${m.body}`),
            );
            const baseTime = Date.now();
            let tick = 0;
            for (const m of raw) {
              const role = m.role ?? "";
              const direction = mapRoleToDirection(role);
              if (!direction) {
                continue;
              }
              const text = extractOpenClawMessageText(m);
              if (!text) {
                continue;
              }
              const fp = `${direction}|${text}`;
              if (fingerprints.has(fp)) {
                continue;
              }
              fingerprints.add(fp);
              const entry: MessageEntry = {
                id: randomUUID(),
                targetAgentId: re.id,
                agentName: re.name,
                resolvedSessionKey: workerSessionKey,
                body: text,
                direction,
                createdAt: baseTime + tick++,
                state: "delivered",
              };
              store.messages.push(entry);
              imported++;
              broadcastSse("message", entry);
            }
            await saveStore(store);
          });
        };

        await runSerializedInGatewayScope(workerSessionKey, gatewayHttpScope, syncFlow);
        if (fetchErr) {
          sendJson(res, 502, {
            error: "openclaw_session_fetch_failed",
            detail: fetchErr,
            sessionKey: workerSessionKey,
            imported: 0,
          });
          return true;
        }
        const storeOut = await loadStore();
        sendJson(res, 200, {
          ok: true,
          imported,
          sessionKey: workerSessionKey,
          messages: storeOut.messages,
        });
        return true;
      }

      // POST /messages/ingest-chat-turn — grava um turno já obtido via POST /v1/chat/completions (sem subagent do plugin)
      if (req.method === "POST" && isPostIngestChatTurnPath(pathname)) {
        const body = (await readJsonBody(req)) as Record<string, unknown> | undefined;
        const targetAgentId =
          typeof body?.targetAgentId === "string" ? body.targetAgentId.trim() : "";
        const userRaw = body?.userText ?? body?.text;
        const userText = typeof userRaw === "string" ? userRaw.trim() : "";
        const assistantText =
          typeof body?.assistantText === "string" ? body.assistantText.trim() : "";
        log("info", `[agents-workers] POST ingest-chat-turn path=${pathname} hasTarget=${Boolean(targetAgentId)}`);
        if (!targetAgentId || !userText || !assistantText) {
          sendJson(res, 400, { error: "targetAgentId_userText_and_assistantText_required" });
          return true;
        }
        if (userText.length > 16000 || assistantText.length > 64000) {
          sendJson(res, 400, { error: "text_too_long" });
          return true;
        }
        const resolvedSessionKey =
          typeof body?.resolvedSessionKey === "string" ? body.resolvedSessionKey.trim() : "";

        let out: MessageEntry | undefined;
        let inbound: MessageEntry | undefined;
        let storeOut: AgentsWorkersDiskStore | undefined;
        let missingRoster = false;

        await withStoreLock(async () => {
          const store = await loadStore();
          const rosterEntry = store.roster.find((r) => r.id === targetAgentId && r.status === "active");
          if (!rosterEntry) {
            missingRoster = true;
            return;
          }
          const sessionKey = resolvedSessionKey || `worker:${rosterEntry.id}`;
          const t = Date.now();
          out = {
            id: randomUUID(),
            targetAgentId: rosterEntry.id,
            agentName: rosterEntry.name,
            resolvedSessionKey: sessionKey,
            body: userText,
            direction: "out",
            createdAt: t,
            state: "delivered",
          };
          inbound = {
            id: randomUUID(),
            targetAgentId: rosterEntry.id,
            agentName: rosterEntry.name,
            resolvedSessionKey: sessionKey,
            body: assistantText,
            direction: "in",
            createdAt: t + 1,
            state: "delivered",
          };
          store.messages.push(out, inbound);
          await saveStore(store);
          storeOut = store;
        });

        if (missingRoster) {
          sendJson(res, 404, { error: "roster_not_found_or_inactive" });
          return true;
        }
        if (out && inbound) {
          broadcastSse("message", out);
          broadcastSse("message", inbound);
        }
        sendJson(res, 201, {
          ok: true,
          out,
          inbound,
          messages: storeOut?.messages ?? [],
        });
        return true;
      }

      if (req.method === "GET") {
        const store = await loadStore();
        sendJson(res, 200, { messages: store.messages });
        return true;
      }

      if (req.method === "POST") {
        // Só POST “enviar mensagem” em …/messages — não sub-rotas (já tratadas acima).
        if (!isExactPostMessagesCollectionPath(pathname)) {
          sendJson(res, 404, { error: "not_found", path: pathname });
          return true;
        }
        const body = (await readJsonBody(req)) as Record<string, unknown> | undefined;
        const targetAgentId =
          typeof body?.targetAgentId === "string" ? body.targetAgentId.trim() : "";
        const textRaw = body?.text ?? body?.userText;
        const text = typeof textRaw === "string" ? textRaw.trim() : "";
        if (!targetAgentId || !text) {
          sendJson(res, 400, { error: "targetAgentId_and_text_required" });
          return true;
        }
        if (text.length > 16000) {
          sendJson(res, 400, { error: "text_too_long" });
          return true;
        }

        const runtime = getRuntime();
        log("info", `[agents-workers] POST /messages — target=${targetAgentId} runtimeReady=${runtime !== null} snapshotAgents=${snapshot.agents.length}`);

        if (!runtime) {
          log("warn", "[agents-workers] POST /messages — runtime null, staying queued");
          const msg = await withStoreLock(async () => {
            const store = await loadStore();
            const rosterEntry = store.roster.find((r) => r.id === targetAgentId);
            const m: MessageEntry = {
              id: randomUUID(), targetAgentId,
              body: text, direction: "out",
              agentName: rosterEntry?.name,
              createdAt: Date.now(), state: "queued",
            };
            store.messages.push(m);
            await saveStore(store);
            return m;
          });
          sendJson(res, 201, { message: msg, debug: { runtimeReady: false } });
          return true;
        }

        const store = await loadStore();
        const rosterEntry = store.roster.find((r) => r.id === targetAgentId && r.status === "active");

        const runningAgents = snapshot.agents.filter((a) => a.status === "running");
        log("info", `[agents-workers] running agents: ${JSON.stringify(
          runningAgents.map((a) => ({ agentId: a.agentId, sessionKey: a.sessionKey }))
        )}`);

        // --- Caso 1: agente do roster → cria/usa sessão worker:rosterId ---
        if (rosterEntry) {
          const workerSessionKey = `worker:${rosterEntry.id}`;
          const systemPrompt = [
            `Chamas-te ${rosterEntry.name} e és ${rosterEntry.role}.`,
            rosterEntry.skills.length > 0 ? `As tuas especialidades: ${rosterEntry.skills.join(", ")}.` : "",
            "Responde sempre em português do brasil, de forma concisa e objectiva.",
          ].filter(Boolean).join(" ");

          const msg: MessageEntry = {
            id: randomUUID(), targetAgentId,
            body: text, direction: "out",
            agentName: rosterEntry.name,
            resolvedSessionKey: workerSessionKey,
            createdAt: Date.now(), state: "working",
          };

          log(
            "info",
            `[agents-workers] POST /messages worker — msgId=${msg.id.slice(0, 10)}… target=${targetAgentId} sessionKey=${workerSessionKey}`,
          );

          const runWorkerMessageFlow = async () => {
            try {
              const result = await runtime.subagent.run({
                sessionKey: workerSessionKey,
                message: text,
                extraSystemPrompt: systemPrompt,
                deliver: false,
                idempotencyKey: `send:${msg.id}`,
              });
              msg.deliveryRunId = result.runId;
              primeBackupAfterSuccessfulSubagentRun();
              log("info", `[agents-workers] worker subagent launched — runId=${result.runId}`);
            } catch (runErr) {
              msg.state = "failed";
              msg.deliveryError = runErr instanceof Error ? runErr.message : String(runErr);
              log("error", `[agents-workers] worker subagent launch FAILED — ${msg.deliveryError}`);
            }

            await withStoreLock(async () => {
              const fresh = await loadStore();
              fresh.messages.push(msg);
              await saveStore(fresh);
            });
            broadcastSse("message", msg);

            if (msg.state === "working" && msg.deliveryRunId) {
              log(
                "info",
                `[agents-workers] worker flow — await collect reply msgId=${msg.id.slice(0, 10)}… runId=${msg.deliveryRunId}`,
              );
              await awaitWorkerRunAndCollectReply({
                runId: msg.deliveryRunId,
                messageId: msg.id,
                rosterId: rosterEntry.id,
                sessionKey: workerSessionKey,
              });
            } else {
              log(
                "warn",
                `[agents-workers] worker flow — skip collect (state=${msg.state} deliveryRunId=${msg.deliveryRunId ?? "none"}) msgId=${msg.id.slice(0, 10)}…`,
              );
            }
          };

          await runSerializedInGatewayScope(workerSessionKey, gatewayHttpScope, runWorkerMessageFlow);

          const storeOut = await loadStore();
          const msgOut = storeOut.messages.find((m) => m.id === msg.id) ?? msg;
          log(
            "info",
            `[agents-workers] POST /messages worker HTTP 201 msgId=${msg.id.slice(0, 10)}… finalState=${msgOut.state} totalMsgs=${storeOut.messages.length}`,
          );
          sendJson(res, 201, { message: msgOut });
          return true;
        }

        // --- Caso 2: live agent por agentId / sessionKey ---
        const liveRecord = runningAgents.find(
          (a) =>
            a.agentId === targetAgentId ||
            a.sessionKey === targetAgentId ||
            a.key === targetAgentId,
        );

        log("info", `[agents-workers] liveRecord: ${liveRecord ? JSON.stringify({ agentId: liveRecord.agentId, sessionKey: liveRecord.sessionKey }) : "null"}`);

        if (!liveRecord?.sessionKey) {
          const available = runningAgents.map((a) => a.agentId ?? a.key).filter(Boolean).join(", ") || "nenhum";
          const detail = `Agente '${targetAgentId}' não encontrado nem no roster activo nem em execução. Disponíveis: [${available}]`;
          log("warn", `[agents-workers] ${detail}`);
          const msg: MessageEntry = {
            id: randomUUID(), targetAgentId,
            body: text, direction: "out",
            createdAt: Date.now(), state: "failed",
            deliveryError: detail,
          };
          await withStoreLock(async () => {
            const fresh = await loadStore();
            fresh.messages.push(msg);
            await saveStore(fresh);
          });
          broadcastSse("message", msg);
          sendJson(res, 201, { message: msg });
          return true;
        }

        const msg: MessageEntry = {
          id: randomUUID(), targetAgentId,
          body: text, direction: "out",
          resolvedSessionKey: liveRecord.sessionKey,
          agentName: liveRecord.agentId,
          createdAt: Date.now(), state: "working",
        };

        const liveSessionKeyPost = liveRecord.sessionKey;
        log("info", `[agents-workers] calling subagent.run — sessionKey=${liveSessionKeyPost}`);

        const runLivePostFlow = async () => {
          try {
            const result = await runtime.subagent.run({
              sessionKey: liveSessionKeyPost,
              message: text,
              deliver: true,
              idempotencyKey: `send:${msg.id}`,
            });
            msg.deliveryRunId = result.runId;
            primeBackupAfterSuccessfulSubagentRun();
            log("info", `[agents-workers] subagent.run OK — runId=${result.runId}`);
          } catch (runErr) {
            msg.state = "failed";
            msg.deliveryError = runErr instanceof Error ? runErr.message : String(runErr);
            log("error", `[agents-workers] subagent.run FAILED — ${msg.deliveryError}`);
          }
          await withStoreLock(async () => {
            const fresh = await loadStore();
            fresh.messages.push(msg);
            await saveStore(fresh);
          });
          broadcastSse("message", msg);
        };

        await runSerializedInGatewayScope(liveSessionKeyPost, gatewayHttpScope, runLivePostFlow);

        sendJson(res, 201, { message: msg });
        return true;
      }
      sendJson(res, 405, { error: "method_not_allowed" });
      return true;
    }

    sendJson(res, 404, { error: "not_found", path: pathname });
    return true;
  } catch (e) {
    const code = e instanceof Error && e.message === "payload_too_large" ? 413 : 400;
    sendJson(res, code, { error: String(e instanceof Error ? e.message : e) });
    return true;
  }
}
