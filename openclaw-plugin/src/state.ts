/** Fields we read from PluginHookAgentContext (subset, stable for our store). */
export type AgentHookContext = {
  runId?: string;
  agentId?: string;
  sessionKey?: string;
  sessionId?: string;
  channelId?: string;
  trigger?: string;
};

export type AgentRecord = {
  key: string;
  runId?: string;
  agentId?: string;
  sessionKey?: string;
  sessionId?: string;
  channelId?: string;
  trigger?: string;
  kind: "main" | "subagent";
  status: "running" | "ended";
  label?: string;
  /** Short preview only; avoid large payloads. */
  promptPreview?: string;
  startedAt: number;
  endedAt?: number;
  success?: boolean;
  error?: string;
  durationMs?: number;
  outcome?: string;
};

const MAX_ENDED = 50;

const byKey = new Map<string, AgentRecord>();

function preview(text: string, max = 120): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) {
    return t;
  }
  return `${t.slice(0, max)}…`;
}

function mainKey(ctx: AgentHookContext): string {
  if (ctx.runId) {
    return `run:${ctx.runId}`;
  }
  if (ctx.sessionKey && ctx.agentId) {
    return `sess:${ctx.sessionKey}::${ctx.agentId}`;
  }
  if (ctx.sessionKey) {
    return `sess:${ctx.sessionKey}`;
  }
  return `ephemeral:${Date.now()}:${Math.random().toString(36).slice(2, 9)}`;
}

function pruneEnded(): void {
  const ended = [...byKey.values()].filter((a) => a.status === "ended");
  if (ended.length <= MAX_ENDED) {
    return;
  }
  ended.sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  for (const r of ended.slice(MAX_ENDED)) {
    byKey.delete(r.key);
  }
}

export const agentStore = {
  touchFromBeforeAgentStart(
    ctx: AgentHookContext,
    prompt: string,
  ): void {
    const key = mainKey(ctx);
    const existing = byKey.get(key);
    const now = Date.now();
    const rec: AgentRecord = {
      key,
      runId: ctx.runId ?? existing?.runId,
      agentId: ctx.agentId ?? existing?.agentId,
      sessionKey: ctx.sessionKey ?? existing?.sessionKey,
      sessionId: ctx.sessionId ?? existing?.sessionId,
      channelId: ctx.channelId ?? existing?.channelId,
      trigger: ctx.trigger ?? existing?.trigger,
      kind: "main",
      status: "running",
      promptPreview: preview(prompt),
      startedAt: existing?.startedAt ?? now,
    };
    byKey.set(key, rec);
  },

  markAgentEnd(
    ctx: AgentHookContext,
    event: { success: boolean; error?: string; durationMs?: number },
  ): void {
    const key = mainKey(ctx);
    const existing = byKey.get(key);
    const now = Date.now();
    const rec: AgentRecord = {
      key,
      runId: ctx.runId ?? existing?.runId,
      agentId: ctx.agentId ?? existing?.agentId,
      sessionKey: ctx.sessionKey ?? existing?.sessionKey,
      sessionId: ctx.sessionId ?? existing?.sessionId,
      channelId: ctx.channelId ?? existing?.channelId,
      trigger: ctx.trigger ?? existing?.trigger,
      kind: existing?.kind ?? "main",
      status: "ended",
      label: existing?.label,
      promptPreview: existing?.promptPreview,
      startedAt: existing?.startedAt ?? now,
      endedAt: now,
      success: event.success,
      error: event.error,
      durationMs: event.durationMs,
    };
    byKey.set(key, rec);
    pruneEnded();
  },

  subagentSpawned(event: {
    runId: string;
    childSessionKey: string;
    agentId: string;
    label?: string;
    mode: "run" | "session";
  }): void {
    const key = `sub:${event.runId}`;
    const now = Date.now();
    const rec: AgentRecord = {
      key,
      runId: event.runId,
      agentId: event.agentId,
      sessionKey: event.childSessionKey,
      kind: "subagent",
      status: "running",
      label: event.label,
      startedAt: now,
    };
    byKey.set(key, rec);
  },

  subagentEnded(event: {
    runId?: string;
    targetSessionKey: string;
    outcome?: "ok" | "error" | "timeout" | "killed" | "reset" | "deleted";
    error?: string;
    endedAt?: number;
  }): void {
    const key = event.runId ? `sub:${event.runId}` : `subsess:${event.targetSessionKey}`;
    const existing = byKey.get(key);
    const now = event.endedAt ?? Date.now();
    const rec: AgentRecord = {
      key,
      runId: event.runId ?? existing?.runId,
      agentId: existing?.agentId,
      sessionKey: event.targetSessionKey,
      kind: "subagent",
      status: "ended",
      label: existing?.label,
      startedAt: existing?.startedAt ?? now,
      endedAt: now,
      outcome: event.outcome,
      error: event.error,
      success: event.outcome === "ok" || event.outcome === undefined,
    };
    byKey.set(key, rec);
    pruneEnded();
  },

  snapshot(): { agents: AgentRecord[]; updatedAt: string } {
    const agents = [...byKey.values()].sort((a, b) => b.startedAt - a.startedAt);
    return { agents, updatedAt: new Date().toISOString() };
  },
};
