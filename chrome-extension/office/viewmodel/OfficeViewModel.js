import {
  getGatewaySettings,
  fetchRoster,
  fetchMessages,
  postRosterMember,
  patchRosterMember,
  deleteRosterMember,
  postMessage,
  postOpenClawChatCompletions,
  postIngestChatTurn,
  postSyncFromOpenclaw,
  deleteMessage,
  retryMessage,
  fetchAgentMemory,
  saveAgentMemory,
  updateRosterMember,
} from "../model/gatewayApi.js";

const POLL_MS = 8000;

/**
 * Estado + comandos; emite `change` e `error` (MVVM).
 */
export class OfficeViewModel extends EventTarget {
  roster = [];
  liveAgents = [];
  messages = [];
  selectedAgentId = null;
  hasGateway = false;

  /** @type {ReturnType<typeof setInterval> | null} */
  _poll = null;

  async loadGatewayState() {
    const { base, token, ngrokSkip } = await getGatewaySettings();
    this.hasGateway = Boolean(base);
    if (!base) {
      this.roster = [];
      this.liveAgents = [];
      this.messages = [];
      this.dispatchEvent(new CustomEvent("change", { detail: { reason: "no-gateway" } }));
      return;
    }
    const { roster, liveAgents } = await fetchRoster(base, token, ngrokSkip);
    this.roster = roster;
    this.liveAgents = liveAgents;
    this.messages = await fetchMessages(base, token, ngrokSkip);
    this.dispatchEvent(new CustomEvent("change", { detail: { reason: "data" } }));
  }

  startPolling() {
    if (this._poll) {
      return;
    }
    this._poll = setInterval(() => {
      this.loadGatewayState().catch((e) =>
        this.dispatchEvent(new CustomEvent("error", { detail: e })),
      );
    }, POLL_MS);
  }

  stopPolling() {
    if (this._poll) {
      clearInterval(this._poll);
      this._poll = null;
    }
  }

  setSelectedAgent(id) {
    this.selectedAgentId = id;
    this.dispatchEvent(new CustomEvent("change", { detail: { reason: "selection" } }));
  }

  async hire(name, role, skills) {
    const { base, token, ngrokSkip } = await getGatewaySettings();
    if (!base) {
      throw new Error("Configura o gateway nas opções.");
    }
    const res = await postRosterMember(base, token, ngrokSkip, { name, role, skills });
    if (!res.ok) {
      throw new Error(await res.text());
    }
    await this.loadGatewayState();
  }

  async setVacation(agentId, untilMs) {
    const { base, token, ngrokSkip } = await getGatewaySettings();
    if (!base) {
      return;
    }
    const res = await patchRosterMember(base, token, ngrokSkip, agentId, {
      status: "vacation",
      vacationUntil: untilMs,
    });
    if (!res.ok) {
      throw new Error(await res.text());
    }
    await this.loadGatewayState();
  }

  async fire(agentId) {
    const { base, token, ngrokSkip } = await getGatewaySettings();
    if (!base) {
      return;
    }
    const res = await deleteRosterMember(base, token, ngrokSkip, agentId);
    if (!res.ok) {
      throw new Error(await res.text());
    }
    await this.loadGatewayState();
  }

  async sendChat(targetAgentId, text) {
    const { base, token, ngrokSkip } = await getGatewaySettings();
    if (!base) {
      return;
    }
    const t0 = Date.now();

    // Roster fresco do servidor (agentId pós-provisionamento; evita estado stale em memória).
    const fr = await fetchRoster(base, token, ngrokSkip);
    if (fr.ok) {
      this.roster = fr.roster;
      this.liveAgents = fr.liveAgents;
    }

    const rosterEntry = this.roster.find(
      (r) => r.id === targetAgentId && r.status === "active",
    );

    if (!rosterEntry) {
      console.warn(
        "[agents-workers] sendChat: sem entrada activa no roster para este id — não vais ver /v1/chat/completions.",
        targetAgentId,
      );
    } else if (!rosterEntry.agentId) {
      console.warn(
        "[agents-workers] sendChat: worker sem `agentId` (OpenClaw). " +
          "Rede: só verás POST /agents-workers/v1/messages (subagent) → risco do bug. " +
          "Solução: contratar de novo o agente no escritório ou provisionar AGENTS.md no servidor para este worker.",
        { rosterId: rosterEntry.id, name: rosterEntry.name },
      );
    }

    // Caminho preferido: HTTP /v1/chat/completions do gateway (sessão worker:… estável; não usa subagent do plugin).
    if (rosterEntry?.agentId) {
      console.info(
        "[agents-workers] REDE esperada: 1º POST → /v1/chat/completions depois POST → /agents-workers/v1/messages/ingest-chat-turn",
        { model: `openclaw/${rosterEntry.agentId}`, sessionKey: `worker:${targetAgentId}` },
      );
      console.info("[agents-workers] sendChat via gateway /v1/chat/completions", {
        targetAgentId,
        model: `openclaw/${rosterEntry.agentId}`,
      });
      const cc = await postOpenClawChatCompletions(base, token, ngrokSkip, {
        model: `openclaw/${rosterEntry.agentId}`,
        sessionKey: `worker:${targetAgentId}`,
        userMessage: text,
      });
      if (cc.ok && cc.assistantText?.trim()) {
        const ing = await postIngestChatTurn(base, token, ngrokSkip, {
          targetAgentId,
          userText: text,
          assistantText: cc.assistantText.trim(),
          resolvedSessionKey: `worker:${targetAgentId}`,
        });
        if (ing.ok) {
          const payload = await ing.json().catch(() => ({}));
          this.messages = Array.isArray(payload.messages)
            ? payload.messages
            : await fetchMessages(base, token, ngrokSkip);
          console.info("[agents-workers] sendChat completions+ingest ok", {
            ms: Date.now() - t0,
            count: this.messages.length,
          });
          this.dispatchEvent(new CustomEvent("change", { detail: { reason: "messages" } }));
          return;
        }
        console.warn("[agents-workers] ingest-chat-turn failed", ing.status);
      } else {
        console.info("[agents-workers] chat completions unavailable or empty — fallback plugin", {
          ok: cc.ok,
          status: cc.status,
        });
      }
    }

    console.info("[agents-workers] sendChat POST /messages (plugin)", { targetAgentId, len: text.length });
    const res = await postMessage(base, token, ngrokSkip, targetAgentId, text);
    if (!res.ok) {
      throw new Error(await res.text());
    }
    const j = await res.json().catch(() => ({}));
    const mid = j?.message?.id;
    console.info("[agents-workers] sendChat POST ok", { ms: Date.now() - t0, returnedMsgId: mid, state: j?.message?.state });
    this.messages = await fetchMessages(base, token, ngrokSkip);
    if (j?.message?.state === "failed" && targetAgentId) {
      try {
        await this.syncOpenClawTranscript(targetAgentId);
      } catch (e) {
        console.warn("[agents-workers] sync after failed send", e);
      }
    }
    console.info("[agents-workers] sendChat after fetchMessages", { count: this.messages.length });
    this.dispatchEvent(new CustomEvent("change", { detail: { reason: "messages" } }));
  }

  /**
   * Puxa a transcrição da sessão OpenClaw (`worker:<id>`) e funde na store (novas linhas só).
   * @param {string} targetAgentId  roster UUID
   */
  async syncOpenClawTranscript(targetAgentId) {
    const { base, token, ngrokSkip } = await getGatewaySettings();
    if (!base || !targetAgentId) {
      return;
    }
    const res = await postSyncFromOpenclaw(base, token, ngrokSkip, targetAgentId);
    if (!res.ok) {
      const t = await res.text();
      throw new Error(t || `sync ${res.status}`);
    }
    const j = await res.json();
    if (Array.isArray(j.messages)) {
      this.messages = j.messages;
    } else {
      this.messages = await fetchMessages(base, token, ngrokSkip);
    }
    this.dispatchEvent(new CustomEvent("change", { detail: { reason: "messages" } }));
  }

  async deleteMsg(msgId) {
    const { base, token, ngrokSkip } = await getGatewaySettings();
    if (!base) return;
    const res = await deleteMessage(base, token, ngrokSkip, msgId);
    if (!res.ok) throw new Error(await res.text());
    this.messages = this.messages.filter((m) => m.id !== msgId);
    this.dispatchEvent(new CustomEvent("change", { detail: { reason: "messages" } }));
  }

  async retryMsg(msgId) {
    const { base, token, ngrokSkip } = await getGatewaySettings();
    if (!base) return;
    const res = await retryMessage(base, token, ngrokSkip, msgId);
    if (!res.ok) throw new Error(await res.text());
    const j = await res.json();
    if (j.message) {
      this.messages = this.messages.map((m) => (m.id === msgId ? j.message : m));
    } else {
      this.messages = await fetchMessages(base, token, ngrokSkip);
    }
    this.dispatchEvent(new CustomEvent("change", { detail: { reason: "messages" } }));
  }

  async fetchMemory(rosterId) {
    const { base, token, ngrokSkip } = await getGatewaySettings();
    if (!base) return null;
    return fetchAgentMemory(base, token, ngrokSkip, rosterId);
  }

  async saveMemory(rosterId, content) {
    const { base, token, ngrokSkip } = await getGatewaySettings();
    if (!base) throw new Error("Configura o gateway.");
    const res = await saveAgentMemory(base, token, ngrokSkip, rosterId, content);
    if (!res.ok) throw new Error(await res.text());
  }

  async updateAgent(rosterId, { name, role, skills }) {
    const { base, token, ngrokSkip } = await getGatewaySettings();
    if (!base) throw new Error("Configura o gateway.");
    const res = await updateRosterMember(base, token, ngrokSkip, rosterId, { name, role, skills });
    if (!res.ok) throw new Error(await res.text());
    await this.loadGatewayState();
  }

  /**
   * Called by the SSE client when a "message" event arrives.
   * Updates or appends the message in the local list without a full reload.
   * @param {object} msg
   */
  applySseMessage(msg) {
    if (!msg?.id) {
      console.warn("[agents-workers] applySseMessage ignored (no id)", msg);
      return;
    }
    const idx = this.messages.findIndex((m) => m.id === msg.id);
    const mode = idx >= 0 ? "update" : "append";
    console.info("[agents-workers] applySseMessage", {
      mode,
      id: msg.id.slice(0, 10),
      direction: msg.direction,
      state: msg.state,
    });
    if (idx >= 0) {
      this.messages = this.messages.map((m) => (m.id === msg.id ? msg : m));
    } else {
      this.messages = [...this.messages, msg];
    }
    this.dispatchEvent(new CustomEvent("change", { detail: { reason: "sse-message", msg } }));
  }
}
