const K = AgentsWorkers.STORAGE_KEYS;
const POLL_MS = 4000;

function $(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function initials(name) {
  const s = String(name || "?").trim();
  if (!s) return "?";
  const parts = s.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase().slice(0, 2);
  return s.slice(0, 2).toUpperCase();
}

// ── Roster worker helpers ────────────────────────────────────────────────────

function workerStatusBadge(r) {
  if (r.status === "vacation") {
    return `<span class="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-300 ring-1 ring-amber-500/30">Férias</span>`;
  }
  return `<span class="inline-flex items-center gap-1 rounded-full bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-violet-300 ring-1 ring-violet-500/30">
    <span class="h-1.5 w-1.5 rounded-full bg-violet-400"></span>
    Worker
  </span>`;
}

function workerIconHtml(r) {
  const isVacation = r.status === "vacation";
  const ring = isVacation ? "ring-amber-500/40" : "ring-violet-500/40";
  const grad = isVacation ? "from-amber-500/20 to-orange-600/20" : "from-violet-500/25 to-fuchsia-600/20";
  const textCol = isVacation ? "text-amber-100" : "text-violet-100";
  const dot = isVacation ? "bg-amber-400" : "bg-violet-400";
  return `
    <div class="relative flex-shrink-0">
      <div class="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br ${grad} ring-2 ${ring}">
        <span class="text-lg font-bold ${textCol}">${escapeHtml(initials(r.name))}</span>
        <svg class="absolute bottom-1 right-1 h-3.5 w-3.5 ${isVacation ? "text-amber-300/80" : "text-violet-300/80"}" fill="currentColor" viewBox="0 0 20 20">
          <path d="M10 9a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H3z"/>
        </svg>
      </div>
      <span class="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-slate-900 ${dot}"></span>
    </div>`;
}

// ── Section header ───────────────────────────────────────────────────────────

function sectionHeader(label, count) {
  return `<div class="mt-1 mb-1 flex items-center gap-2 px-0.5">
    <span class="text-[10px] font-semibold uppercase tracking-wider text-slate-500">${escapeHtml(label)}</span>
    <span class="rounded-full bg-slate-700/60 px-1.5 py-0.5 text-[10px] text-slate-400">${count}</span>
    <span class="flex-1 border-t border-slate-700/60"></span>
  </div>`;
}

// ── Main render ──────────────────────────────────────────────────────────────

function renderAll(roster) {
  const list = $("list");
  list.innerHTML = "";

  const workers = roster.filter((r) => r.status !== "fired");

  if (workers.length === 0) {
    list.innerHTML = `
      <div class="rounded-2xl border border-slate-700/60 bg-slate-800/40 px-4 py-6 text-center">
        <p class="text-sm text-slate-300">Nenhum worker contratado</p>
        <p class="mt-1 text-xs text-slate-500">Abre o Escritório e usa Contratar para adicionar agentes.</p>
      </div>`;
    return;
  }

  list.insertAdjacentHTML("beforeend", sectionHeader("Workers contratados", workers.length));
  for (const r of workers) {
    const skillsHtml = Array.isArray(r.skills) && r.skills.length
      ? `<div class="mt-1.5 flex flex-wrap gap-1">
          ${r.skills.slice(0, 5).map((s) => `<span class="rounded-full bg-slate-700/70 px-2 py-0.5 text-[10px] text-slate-400">${escapeHtml(s)}</span>`).join("")}
          ${r.skills.length > 5 ? `<span class="rounded-full bg-slate-700/70 px-2 py-0.5 text-[10px] text-slate-500">+${r.skills.length - 5}</span>` : ""}
        </div>`
      : "";
    const card = document.createElement("article");
    card.className =
      "rounded-2xl border border-violet-800/40 bg-violet-950/30 p-3 shadow-lg shadow-black/20 ring-1 ring-white/5 transition hover:border-violet-500/40";
    card.innerHTML = `
      <div class="flex gap-3">
        ${workerIconHtml(r)}
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="truncate text-sm font-semibold text-white">${escapeHtml(r.name)}</h2>
            ${workerStatusBadge(r)}
          </div>
          <p class="mt-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Cargo</p>
          <p class="text-xs font-medium text-violet-200/90">${escapeHtml(r.role || "—")}</p>
          ${skillsHtml}
        </div>
      </div>`;
    list.appendChild(card);
  }
}

// ── Fetch both snapshot + roster ─────────────────────────────────────────────

async function fetchSnapshot() {
  const errEl = $("error");
  const emptyWrap = $("empty-wrap");

  const data = await chrome.storage.sync.get([
    K.gatewayBase, K.gatewayToken, K.authHeader, K.ngrokSkipBrowserWarning,
  ]);
  const base = (data[K.gatewayBase] ?? "").trim();
  const token = (data[K.gatewayToken] ?? "").trim() || (data[K.authHeader] ?? "").trim();
  const ngrokSkip = data[K.ngrokSkipBrowserWarning] === undefined
    ? AgentsWorkers.isNgrokHost(base)
    : Boolean(data[K.ngrokSkipBrowserWarning]);

  if (!base) {
    emptyWrap.classList.remove("hidden");
    errEl.classList.add("hidden");
    $("list").innerHTML = "";
    $("updated").textContent = "";
    return;
  }
  emptyWrap.classList.add("hidden");

  const headers = AgentsWorkers.buildFetchHeaders(base, token, ngrokSkip);

  // Fetch snapshot + roster in parallel
  let snapshotBody = { agents: [], updatedAt: null };
  let rosterBody = { roster: [] };

  try {
    const [snapRes, rosterRes] = await Promise.all([
      fetch(AgentsWorkers.snapshotUrl(base), { headers, cache: "no-store" }),
      fetch(AgentsWorkers.apiUrl(base, "/agents-workers/v1/roster"), { headers, cache: "no-store" }),
    ]);

    if (!snapRes.ok) {
      errEl.textContent = `HTTP ${snapRes.status} ${snapRes.statusText}`;
      errEl.classList.remove("hidden");
      return;
    }
    errEl.classList.add("hidden");

    try { snapshotBody = await snapRes.json(); } catch { /* ignore */ }
    try { if (rosterRes.ok) rosterBody = await rosterRes.json(); } catch { /* ignore */ }
  } catch (e) {
    errEl.textContent = `Rede: ${e?.message ?? e}`;
    errEl.classList.remove("hidden");
    return;
  }

  const roster = Array.isArray(rosterBody.roster) ? rosterBody.roster : [];

  renderAll(roster);

  $("updated").textContent = snapshotBody.updatedAt
    ? new Date(snapshotBody.updatedAt).toLocaleString("pt-BR", {
        hour: "2-digit", minute: "2-digit", second: "2-digit",
      })
    : "";
}

// ── Bootstrap ────────────────────────────────────────────────────────────────

let timer;

function schedule() {
  clearInterval(timer);
  timer = setInterval(() => { fetchSnapshot().catch(console.error); }, POLL_MS);
}

$("refresh").addEventListener("click", () => { fetchSnapshot().catch(console.error); });
$("open-settings").addEventListener("click", () => { chrome.runtime.openOptionsPage(); });
$("open-office").addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("office.html") });
});

fetchSnapshot().catch(console.error);
schedule();
