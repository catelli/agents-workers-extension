const K = AgentsWorkers.STORAGE_KEYS;

export async function getGatewaySettings() {
  const data = await chrome.storage.sync.get([
    K.gatewayBase,
    K.gatewayToken,
    K.authHeader,
    K.ngrokSkipBrowserWarning,
  ]);
  const base = (data[K.gatewayBase] ?? "").trim();
  const token =
    (data[K.gatewayToken] ?? "").trim() || (data[K.authHeader] ?? "").trim();
  const ngrokSkip =
    data[K.ngrokSkipBrowserWarning] === undefined
      ? AgentsWorkers.isNgrokHost(base)
      : Boolean(data[K.ngrokSkipBrowserWarning]);
  return { base, token, ngrokSkip };
}

export function buildHeaders(base, token, ngrokSkip) {
  return AgentsWorkers.buildFetchHeaders(base, token, ngrokSkip);
}

export async function fetchRoster(base, token, ngrokSkip) {
  const res = await fetch(AgentsWorkers.apiUrl(base, "/agents-workers/v1/roster"), {
    headers: buildHeaders(base, token, ngrokSkip),
  });
  if (!res.ok) {
    return { roster: [], liveAgents: [], ok: false };
  }
  const j = await res.json();
  return {
    roster: Array.isArray(j.roster) ? j.roster : [],
    liveAgents: Array.isArray(j.liveAgents) ? j.liveAgents : [],
    ok: true,
  };
}

export async function fetchMessages(base, token, ngrokSkip) {
  const res = await fetch(AgentsWorkers.apiUrl(base, "/agents-workers/v1/messages"), {
    headers: buildHeaders(base, token, ngrokSkip),
  });
  if (!res.ok) {
    return [];
  }
  const j = await res.json();
  return Array.isArray(j.messages) ? j.messages : [];
}

export async function postRosterMember(base, token, ngrokSkip, body) {
  return fetch(AgentsWorkers.apiUrl(base, "/agents-workers/v1/roster"), {
    method: "POST",
    headers: { ...buildHeaders(base, token, ngrokSkip), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function patchRosterMember(base, token, ngrokSkip, id, body) {
  return fetch(AgentsWorkers.apiUrl(base, `/agents-workers/v1/roster/${encodeURIComponent(id)}`), {
    method: "PATCH",
    headers: { ...buildHeaders(base, token, ngrokSkip), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function deleteRosterMember(base, token, ngrokSkip, id) {
  return fetch(AgentsWorkers.apiUrl(base, `/agents-workers/v1/roster/${encodeURIComponent(id)}`), {
    method: "DELETE",
    headers: buildHeaders(base, token, ngrokSkip),
  });
}

export async function postMessage(base, token, ngrokSkip, targetAgentId, text) {
  return fetch(AgentsWorkers.apiUrl(base, "/agents-workers/v1/messages"), {
    method: "POST",
    headers: { ...buildHeaders(base, token, ngrokSkip), "Content-Type": "application/json" },
    body: JSON.stringify({ targetAgentId, text }),
  });
}

/** Importa mensagens user/assistant da sessão OpenClaw `worker:<rosterId>` para a store (dedupe). */
export async function postSyncFromOpenclaw(base, token, ngrokSkip, targetAgentId) {
  return fetch(AgentsWorkers.apiUrl(base, "/agents-workers/v1/messages/sync-from-openclaw"), {
    method: "POST",
    headers: { ...buildHeaders(base, token, ngrokSkip), "Content-Type": "application/json" },
    body: JSON.stringify({ targetAgentId }),
  });
}

/**
 * Turno via API HTTP nativa do gateway (mesmo pipeline que o CLI/UI), com sessão estável.
 * Requer `gateway.http.endpoints.chatCompletions.enabled: true` no openclaw.json.
 */
export async function postOpenClawChatCompletions(base, token, ngrokSkip, { model, sessionKey, userMessage }) {
  const url = AgentsWorkers.apiUrl(base, "/v1/chat/completions");
  const headers = {
    ...buildHeaders(base, token, ngrokSkip),
    "Content-Type": "application/json",
    "x-openclaw-session-key": sessionKey,
  };
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: userMessage }],
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    return { ok: false, status: res.status, error: errText };
  }
  let j;
  try {
    j = await res.json();
  } catch {
    return { ok: false, status: res.status, error: "invalid_json" };
  }
  const c = j?.choices?.[0]?.message?.content;
  let assistantText = "";
  if (typeof c === "string") {
    assistantText = c;
  } else if (Array.isArray(c)) {
    assistantText = c
      .map((part) =>
        typeof part === "object" && part && "text" in part ? String(part.text) : "",
      )
      .join("");
  }
  return { ok: true, assistantText };
}

/** Grava na store do plugin o par utilizador/assistente (após chat completions). */
export async function postIngestChatTurn(base, token, ngrokSkip, body) {
  return fetch(AgentsWorkers.apiUrl(base, "/agents-workers/v1/messages/ingest-chat-turn"), {
    method: "POST",
    headers: { ...buildHeaders(base, token, ngrokSkip), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function deleteMessage(base, token, ngrokSkip, id) {
  return fetch(AgentsWorkers.apiUrl(base, `/agents-workers/v1/messages/${encodeURIComponent(id)}`), {
    method: "DELETE",
    headers: buildHeaders(base, token, ngrokSkip),
  });
}

export async function retryMessage(base, token, ngrokSkip, id) {
  return fetch(AgentsWorkers.apiUrl(base, `/agents-workers/v1/messages/${encodeURIComponent(id)}`), {
    method: "PATCH",
    headers: buildHeaders(base, token, ngrokSkip),
  });
}

export async function fetchAgentMemory(base, token, ngrokSkip, rosterId) {
  const res = await fetch(
    AgentsWorkers.apiUrl(base, `/agents-workers/v1/roster/${encodeURIComponent(rosterId)}/memory`),
    { headers: buildHeaders(base, token, ngrokSkip) },
  );
  if (!res.ok) return null;
  const j = await res.json();
  return typeof j.content === "string" ? j.content : null;
}

export async function saveAgentMemory(base, token, ngrokSkip, rosterId, content) {
  return fetch(
    AgentsWorkers.apiUrl(base, `/agents-workers/v1/roster/${encodeURIComponent(rosterId)}/memory`),
    {
      method: "PUT",
      headers: { ...buildHeaders(base, token, ngrokSkip), "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    },
  );
}

export async function updateRosterMember(base, token, ngrokSkip, id, body) {
  return fetch(AgentsWorkers.apiUrl(base, `/agents-workers/v1/roster/${encodeURIComponent(id)}`), {
    method: "PATCH",
    headers: { ...buildHeaders(base, token, ngrokSkip), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
