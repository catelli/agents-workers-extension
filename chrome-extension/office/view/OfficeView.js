import { buildDeskList, buildSidebarData, escapeHtml } from "../model/officeData.js";
import {
  getGlobalAllSeated,
  initOffice3d,
  setAgentRoom,
  setGlobalAllSeated,
  updateAgents,
} from "../3d/Office3dController.js";
import { connectSse } from "../model/sseClient.js";
import { getGatewaySettings } from "../model/gatewayApi.js";

// ─── Lucide-inspired inline SVG icons ────────────────────────────────────────
const IC_BUILDING = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4"/><path d="M10 10h4"/><path d="M10 14h4"/><path d="M10 18h4"/></svg>`;
const IC_USERS = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`;
const IC_SOFA = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v3"/><path d="M2 11v5a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v2H6v-2a2 2 0 0 0-4 0Z"/><path d="M4 18v2"/><path d="M20 18v2"/><path d="M12 4v9"/></svg>`;
const IC_COFFEE = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 8h1a4 4 0 1 1 0 8h-1"/><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/><line x1="6" x2="6" y1="2" y2="4"/><line x1="10" x2="10" y1="2" y2="4"/><line x1="14" x2="14" y1="2" y2="4"/></svg>`;
const IC_SETTINGS = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>`;

const ROOM_ICONS = { "__ceo__": IC_SOFA, "__meeting__": IC_COFFEE };

/** Render markdown safely using marked (loaded as global from vendor script). */
function renderMarkdown(text) {
  if (typeof window.marked === "undefined") return `<p>${escapeHtml(text)}</p>`;
  try {
    return window.marked.parse(text, { breaks: true, gfm: true });
  } catch {
    return `<p>${escapeHtml(text)}</p>`;
  }
}

/** Generate a consistent hue for an agent name (for avatar colour). */
function nameToHue(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) & 0xffffff;
  return h % 360;
}

/** Format a timestamp as HH:MM. */
function _fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** DOM por id (com ou sem `#`). */
function el(id) {
  return document.getElementById(String(id).replace(/^#/, ""));
}

/**
 * Vista: árvore, lista de mensagens, banner, ligações ao ViewModel e cena 3D.
 */
export class OfficeView {
  /**
   * @param {import("../viewmodel/OfficeViewModel.js").OfficeViewModel} vm
   */
  constructor(vm) {
    this.vm = vm;
    this._sceneDispose = null;
    this._sseDisconnect = null;
    this._activeTab = "geral"; // "geral" | "direto"
    // Track roster hash to avoid re-rendering sidebar on every poll
    this._prevRosterHash = null;
    // When true, _fillMsgList scrolls to newest (bottom); resets after render
    this._scrollToNewest = false;
    // Per-list page size for infinite scroll (# of messages to display)
    this._PAGE_INIT = 30;
    this._PAGE_STEP = 20;
    this._pageSizes = {}; // listId → number
    // When loading more (scroll up), anchor scroll so visible content doesn't jump
    // { listId → { prevScrollHeight, prevScrollTop } }
    this._scrollAnchor = {};
    // IntersectionObserver instances for sentinel elements
    this._sentinelObservers = {};
    // Flag: first data load should auto-scroll to bottom
    this._initialLoadDone = false;
    // Flag used to distinguish programmatic sidebar selection (from 3D click) vs user click
    this._treeSelectFrom3d = false;
    /** Atribuição de agentes a salas: agentId → "__ceo__" | "__meeting__" */
    this._agentRooms = new Map();
  }

  mount() {
    this.vm.addEventListener("change", (ev) => {
      const reason = ev.detail?.reason;
      if (reason === "selection") {
        // Reset pagination and scroll to bottom for the newly selected agent
        this._pageSizes = {};
        this._scrollToNewest = true;
        this.renderChrome();
        this.renderMessages();
        this._syncSidebarActive(this.vm.selectedAgentId);
        // Pre-select agent in the Geral dropdown too
        const sel = el("geral-target");
        const agentId = this.vm.selectedAgentId;
        if (sel && agentId && [...sel.options].some((o) => o.value === agentId)) {
          sel.value = agentId;
        }
        return;
      }
      if (reason === "messages") {
        // User action (send/delete/retry) — scroll to newest
        this._scrollToNewest = true;
        this.renderMessages();
        return;
      }
      if (reason === "sse-message") {
        // Scroll to newest only if this is a brand-new inbound message
        const msg = ev.detail?.msg;
        if (msg?.direction === "in") this._scrollToNewest = true;
        this.renderMessages();
        return;
      }
      if (reason === "no-gateway") {
        this.renderChrome();
        this.renderSidebar();
        this.renderMessages();
        updateAgents(buildDeskList([], [], new Set())).catch(console.error);
        return;
      }
      // reason === "data" (polling or initial load)
      // On first load, scroll to bottom so newest message is visible
      if (!this._initialLoadDone) {
        this._initialLoadDone = true;
        this._scrollToNewest = true;
      }
      this.render();
    });
    this.vm.addEventListener("error", (ev) => console.error(ev.detail));

    el("btn-refresh").addEventListener("click", async () => {
      const target =
        el("geral-target")?.value?.trim() || this.vm.selectedAgentId || "";
      await this.vm.loadGatewayState();
      if (target) {
        await this.vm.syncOpenClawTranscript(target).catch(console.error);
      }
    });

    el("btn-open-settings").addEventListener("click", () => {
      chrome.runtime.openOptionsPage();
    });

    // --- Modal Configurar Agente ---
    const editModal = el("edit-agent-modal");

    const openEditModal = () => {
      editModal.classList.remove("hidden");
      editModal.classList.add("flex");
      editModal.setAttribute("aria-hidden", "false");
    };
    const closeEditModal = () => {
      editModal.classList.add("hidden");
      editModal.classList.remove("flex");
      editModal.setAttribute("aria-hidden", "true");
    };

    el("btn-edit-agent-close").addEventListener("click", closeEditModal);
    el("btn-edit-agent-cancel").addEventListener("click", closeEditModal);
    editModal.addEventListener("click", (ev) => { if (ev.target === editModal) closeEditModal(); });

    // Regenerate default memory from current name/role/skills fields
    el("btn-edit-agent-regen").addEventListener("click", () => {
      const name = el("edit-agent-name").value.trim();
      const role = el("edit-agent-role").value.trim();
      const skills = el("edit-agent-skills").value
        .split(/[,;]+/).map((s) => s.trim()).filter(Boolean);
      if (!name || !role) { alert("Preenche o nome e o cargo primeiro."); return; }
      const lines = [
        `# ${name}`,
        "",
        `Chamas-te **${name}** e és **${role}**.`,
      ];
      if (skills.length > 0) lines.push("", `**Especialidades:** ${skills.join(", ")}.`);
      lines.push(
        "",
        "Responde sempre em português do brasil.",
        "Sê conciso, objectivo e útil.",
        "Quando apresentas listas ou resultados, usa formatação markdown.",
      );
      el("edit-agent-memory").value = lines.join("\n");
    });

    el("edit-agent-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const rosterId = el("edit-agent-id").value;
      const name = el("edit-agent-name").value.trim();
      const role = el("edit-agent-role").value.trim();
      const skills = el("edit-agent-skills").value
        .split(/[,;]+/).map((s) => s.trim()).filter(Boolean);
      const memory = el("edit-agent-memory").value;
      const saveBtn = el("btn-edit-agent-save");
      saveBtn.disabled = true;
      saveBtn.textContent = "A guardar…";
      try {
        await this.vm.updateAgent(rosterId, { name, role, skills });
        await this.vm.saveMemory(rosterId, memory);
        closeEditModal();
      } catch (e) {
        alert(String(e?.message || e));
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = "Guardar";
      }
    });

    // Store bound handler so we can re-bind after tree re-renders
    this._openEditModal = async (rosterId) => {
      const entry = this.vm.roster.find((r) => r.id === rosterId);
      if (!entry) return;
      el("edit-agent-id").value = rosterId;
      el("edit-agent-name").value = entry.name || "";
      el("edit-agent-role").value = entry.role || "";
      el("edit-agent-skills").value = Array.isArray(entry.skills) ? entry.skills.join(", ") : "";
      el("edit-agent-memory").value = "A carregar…";
      openEditModal();
      el("edit-agent-name").focus();
      try {
        const content = await this.vm.fetchMemory(rosterId);
        el("edit-agent-memory").value = content ?? "";
      } catch {
        el("edit-agent-memory").value = "";
      }
    };

    const canvas = el("office-canvas");
    const d = initOffice3d(canvas, {
      /** meta.fromAvatar: clique no boneco — não abre modal; na mesa abre (se worker) */
      onDeskClick: (id, meta = {}) => {
        this.vm.setSelectedAgent(id);
        this.syncSelectionFrom3d(id);
        this.renderChrome();
        const sid = String(id);
        if (sid.startsWith("__")) return;
        if (meta.fromAvatar) return;
        const rosterEntry = this.vm.roster.find((r) => r.id === sid);
        if (rosterEntry) {
          this._openEditModal(sid);
        }
      },
    });
    this._sceneDispose = d.dispose;

    const seatedBtn = el("btn-office-all-seated");
    const syncSeatedButton = () => {
      seatedBtn.textContent = getGlobalAllSeated() ? "Levantar" : "Sentar nas mesas";
    };
    syncSeatedButton();
    seatedBtn.addEventListener("click", () => {
      setGlobalAllSeated(!getGlobalAllSeated());
      syncSeatedButton();
    });

    // --- Modal Contratar ---
    const modal = el("hire-modal");

    const openModal = () => {
      modal.classList.remove("hidden");
      modal.classList.add("flex");
      modal.setAttribute("aria-hidden", "false");
      el("hire-name").focus();
    };
    const closeModal = () => {
      modal.classList.add("hidden");
      modal.classList.remove("flex");
      modal.setAttribute("aria-hidden", "true");
    };

    el("btn-hire-open").addEventListener("click", openModal);
    el("btn-hire-close").addEventListener("click", closeModal);
    el("btn-hire-cancel").addEventListener("click", closeModal);
    modal.addEventListener("click", (ev) => {
      if (ev.target === modal) {
        closeModal();
      }
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        closeModal();
        closeEditModal();
      }
    });

    el("hire-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const name = el("hire-name").value.trim();
      const role = el("hire-role").value.trim();
      const skills = el("hire-skills").value
        .split(/[,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      try {
        await this.vm.hire(name, role, skills);
        el("hire-name").value = "";
        el("hire-role").value = "";
        el("hire-skills").value = "";
        closeModal();
      } catch (e) {
        alert(String(e?.message || e));
      }
    });

    el("btn-vacation").addEventListener("click", async () => {
      const id = el("msg-to").value.trim();
      if (!id) {
        alert("Escolhe um agente (ou preenche o ID).");
        return;
      }
      const until = Date.now() + 7 * 24 * 60 * 60 * 1000;
      try {
        await this.vm.setVacation(id, until);
      } catch (e) {
        alert(String(e?.message || e));
      }
    });

    el("btn-fire").addEventListener("click", async () => {
      const id = el("msg-to").value.trim();
      if (!id) {
        return;
      }
      if (!confirm("Demitir este agente?")) {
        return;
      }
      try {
        await this.vm.fire(id);
      } catch (e) {
        alert(String(e?.message || e));
      }
    });

    // Auto-resize textarea
    const textarea = el("msg-text");
    textarea.addEventListener("input", () => {
      textarea.style.height = "auto";
      textarea.style.height = `${Math.min(textarea.scrollHeight, 128)}px`;
    });

    // Enter sends, Shift+Enter = new line
    textarea.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        el("chat-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      }
    });

    el("chat-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const targetAgentId = el("msg-to").value.trim();
      const text = textarea.value.trim();
      if (!targetAgentId || !text) {
        return;
      }
      try {
        this._scrollToNewest = true;
        await this.vm.sendChat(targetAgentId, text);
        textarea.value = "";
        textarea.style.height = "auto";
      } catch (e) {
        alert(String(e?.message || e));
      }
    });

    // --- Chat Geral form ---
    const geralTextarea = el("geral-msg-text");
    geralTextarea.addEventListener("input", () => {
      geralTextarea.style.height = "auto";
      geralTextarea.style.height = `${Math.min(geralTextarea.scrollHeight, 128)}px`;
    });
    geralTextarea.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        el("geral-chat-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      }
    });
    el("geral-chat-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const targetAgentId = el("geral-target").value.trim();
      const text = geralTextarea.value.trim();
      if (!targetAgentId || !text) {
        if (!targetAgentId) el("geral-target").focus();
        return;
      }
      try {
        this._scrollToNewest = true;
        await this.vm.sendChat(targetAgentId, text);
        geralTextarea.value = "";
        geralTextarea.style.height = "auto";
      } catch (e) {
        alert(String(e?.message || e));
      }
    });

    // --- Tab switching ---
    el("tab-geral").addEventListener("click", () => this._switchTab("geral"));
    el("tab-direto").addEventListener("click", () => this._switchTab("direto"));

    this.vm.loadGatewayState().catch(console.error);
    this.vm.startPolling();
    // Start SSE once — stays alive independently of polling
    this._startSse();
  }

  _switchTab(tab) {
    this._activeTab = tab;
    const isGeral = tab === "geral";
    el("tab-geral").classList.toggle("border-cyan-500", isGeral);
    el("tab-geral").classList.toggle("text-cyan-300", isGeral);
    el("tab-geral").classList.toggle("border-transparent", !isGeral);
    el("tab-geral").classList.toggle("text-slate-400", !isGeral);
    el("tab-direto").classList.toggle("border-cyan-500", !isGeral);
    el("tab-direto").classList.toggle("text-cyan-300", !isGeral);
    el("tab-direto").classList.toggle("border-transparent", isGeral);
    el("tab-direto").classList.toggle("text-slate-400", isGeral);
    el("panel-geral").classList.toggle("hidden", !isGeral);
    el("panel-geral").classList.toggle("flex", isGeral);
    el("panel-direto").classList.toggle("hidden", isGeral);
    el("panel-direto").classList.toggle("flex", !isGeral);
    if (!isGeral) {
      const list = el("msg-list-direto");
      /* Painel estava hidden — scrollHeight só fica correcto após layout */
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (list) list.scrollTop = list.scrollHeight;
        });
      });
    }
  }

  async _startSse() {
    // Disconnect previous SSE if any
    this._sseDisconnect?.();
    this._sseDisconnect = null;

    const { base, token, ngrokSkip } = await getGatewaySettings();
    if (!base) return;

    const conn = connectSse(
      base, token, ngrokSkip,
      (event, data) => {
        if (event === "message") {
          this.vm.applySseMessage(data);
        }
      },
      (connected) => {
        const dot = el("sse-dot");
        if (!dot) return;
        dot.className = `ml-1.5 inline-block h-1.5 w-1.5 rounded-full ${connected ? "bg-emerald-400 animate-pulse" : "bg-slate-600"}`;
        dot.title = connected ? "Ligação em tempo real activa" : "A reconectar…";
      },
    );
    this._sseDisconnect = conn.disconnect.bind(conn);
  }

  syncSelectionFrom3d(agentId) {
    this._treeSelectFrom3d = true;
    this._syncSidebarActive(agentId);
    this._treeSelectFrom3d = false;
  }

  /** Fast DOM-only update of the active state in the sidebar (no full re-render). */
  _syncSidebarActive(agentId) {
    const sid = String(agentId ?? "");
    ["sidebar-rooms", "sidebar-agents"].forEach((containerId) => {
      const c = document.getElementById(containerId);
      if (!c) return;
      c.querySelectorAll(".sb-item[data-id]").forEach((item) => {
        item.classList.toggle("sb-item--active", item.dataset.id === sid);
      });
    });
  }

  /**
   * Returns a Set of roster IDs that currently have an outgoing message
   * with state="working". Used to drive the 3D avatar desk/wander state
   * for worker sessions (which don't appear in the OpenClaw snapshot).
   */
  _workingIds() {
    return new Set(
      this.vm.messages
        .filter((m) => m.direction === "out" && m.state === "working")
        .map((m) => m.targetAgentId),
    );
  }

  /** Stable hash of roster for change detection. */
  _hashRoster() {
    return this.vm.roster.map((r) => `${r.id}:${r.status}`).join("|");
  }

  render() {
    this.renderChrome();
    this.renderMessages();
    this.renderGeralTargets();

    // 3D avatars — working state combines liveAgents snapshot AND pending messages
    // (worker sessions with deliver:false don't appear in the OpenClaw snapshot)
    updateAgents(buildDeskList(this.vm.roster, this.vm.liveAgents, this._workingIds())).catch(console.error);

    // Only rebuild sidebar when roster structure changes.
    const rh = this._hashRoster();
    if (rh !== this._prevRosterHash) {
      this._prevRosterHash = rh;
      this.renderSidebar();
    }
  }

  /**
   * Populate the "Para:" select in Chat Geral — apenas workers contratados.
   */
  renderGeralTargets() {
    const sel = el("geral-target");
    if (!sel) return;
    const prev = sel.value; // keep selection if still valid

    sel.innerHTML = '<option value="">— escolhe um agente —</option>';

    // Roster workers (active)
    const activeWorkers = this.vm.roster.filter((r) => r.status === "active");
    if (activeWorkers.length > 0) {
      const grp = document.createElement("optgroup");
      grp.label = "Workers contratados";
      for (const r of activeWorkers) {
        const opt = document.createElement("option");
        opt.value = r.id;
        opt.textContent = `👤 ${r.name} — ${r.role}`;
        grp.appendChild(opt);
      }
      sel.appendChild(grp);
    }

    // Restore previous selection if still present
    if (prev && [...sel.options].some((o) => o.value === prev)) {
      sel.value = prev;
    }
  }

  renderChrome() {
    el("gw-banner").classList.toggle("hidden", this.vm.hasGateway);
    const sel = this.vm.selectedAgentId;

    // Resolve agent display name
    const rosterEntry = this.vm.roster.find((r) => r.id === sel);
    const liveAgent = this.vm.liveAgents.find(
      (a) => (a.agentId || a.key) === sel,
    );
    const agentLabel = rosterEntry?.name ?? liveAgent?.agentId ?? sel ?? "—";

    el("chat-target").textContent = agentLabel;
    el("tab-direto-label").textContent = agentLabel !== "—" ? agentLabel : "Direto";

    // Update avatar in the Direto header
    const avatar = el("chat-avatar");
    if (avatar) {
      const initial = agentLabel !== "—" ? agentLabel.charAt(0).toUpperCase() : "—";
      const hue = agentLabel !== "—" ? nameToHue(agentLabel) : 0;
      avatar.textContent = initial;
      avatar.style.background = agentLabel !== "—" ? `hsl(${hue},60%,38%)` : "#334155";
    }

    if (sel && !String(sel).startsWith("__")) {
      el("msg-to").value = sel;
    }
  }

  renderSidebar() {
    const { rooms, agents } = buildSidebarData(this.vm.roster);
    const selectedId = String(this.vm.selectedAgentId ?? "");

    // ── Rooms (with drop targets + member lists) ────────────────────────
    const roomsEl = el("sidebar-rooms");
    if (roomsEl) {
      roomsEl.innerHTML =
        `<div class="sb-section-header">${IC_BUILDING}<span>Escritório</span></div>` +
        rooms.map((r) => {
          const isActive = selectedId === r.id;
          const members = agents.filter((a) => this._agentRooms.get(a.id) === r.id);
          return `
            <div class="sb-room-dropzone${isActive ? " sb-item--active" : ""}" data-drop-room="${r.id}">
              <div class="sb-item sb-item--room" data-id="${r.id}">
                <span class="sb-room-icon">${ROOM_ICONS[r.id] ?? IC_BUILDING}</span>
                <div class="sb-item-text">
                  <span class="sb-item-name">${escapeHtml(r.label)}</span>
                  <span class="sb-item-role">${escapeHtml(r.sublabel)}</span>
                </div>
                ${members.length > 0 ? `<span class="sb-badge">${members.length}</span>` : ""}
              </div>
              ${members.map((a) => {
                const hue = nameToHue(a.name);
                return `<div class="sb-room-member" data-id="${a.id}">
                  <div class="sb-avatar sb-room-member-avatar" style="background:hsl(${hue},52%,30%)">${escapeHtml(a.name.charAt(0).toUpperCase())}</div>
                  <span class="sb-room-member-name">${escapeHtml(a.name)}</span>
                  <button class="sb-room-member-remove" data-remove-agent="${a.id}" title="Remover da sala">✕</button>
                </div>`;
              }).join("")}
            </div>`;
        }).join("");

      roomsEl.querySelectorAll(".sb-item--room").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.vm.setSelectedAgent(btn.dataset.id);
          this.renderChrome();
          this._syncSidebarActive(btn.dataset.id);
        });
      });

      roomsEl.querySelectorAll("[data-remove-agent]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const agentId = btn.dataset.removeAgent;
          this._agentRooms.delete(agentId);
          setAgentRoom(agentId, null);
          this.renderSidebar();
        });
      });

      roomsEl.querySelectorAll(".sb-room-member").forEach((item) => {
        item.addEventListener("click", (e) => {
          if (e.target.closest("[data-remove-agent]")) return;
          this.vm.setSelectedAgent(item.dataset.id);
          this.renderChrome();
          this._syncSidebarActive(item.dataset.id);
        });
      });

      // DnD drop targets on room zones
      roomsEl.querySelectorAll("[data-drop-room]").forEach((zone) => {
        zone.addEventListener("dragover", (e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          zone.classList.add("sb-drop-active");
        });
        zone.addEventListener("dragleave", (e) => {
          if (!zone.contains(e.relatedTarget)) zone.classList.remove("sb-drop-active");
        });
        zone.addEventListener("drop", (e) => {
          e.preventDefault();
          zone.classList.remove("sb-drop-active");
          const agentId = e.dataTransfer.getData("agentId");
          if (!agentId) return;
          const roomId = zone.dataset.dropRoom;
          const prev = this._agentRooms.get(agentId);
          if (prev) setAgentRoom(agentId, null);
          this._agentRooms.set(agentId, roomId);
          setAgentRoom(agentId, roomId);
          this.renderSidebar();
        });
      });
    }

    // ── Agents (only those NOT in a room) ───────────────────────────────
    const agentsEl = el("sidebar-agents");
    if (!agentsEl) return;
    const freeAgents = agents.filter((a) => !this._agentRooms.has(a.id));

    agentsEl.innerHTML =
      `<div class="sb-section-header">${IC_USERS}<span>Agentes</span>
        <span class="sb-badge">${freeAgents.length}</span>
      </div>` +
      (freeAgents.length === 0 && agents.length > 0
        ? `<p class="sb-empty">Todos estão numa sala.</p>`
        : freeAgents.length === 0
        ? `<p class="sb-empty">Sem agentes contratados.</p>`
        : freeAgents
            .map((r) => {
              const isActive = selectedId === r.id;
              const isVacation = r.status === "vacation";
              const hue = nameToHue(r.name);
              return `<div class="sb-item${isActive ? " sb-item--active" : ""}" data-id="${r.id}" draggable="true">
                  <button class="sb-gear-btn" data-gear="${r.id}" title="Configurar ${escapeHtml(r.name)}">${IC_SETTINGS}</button>
                  <div class="sb-avatar" style="background:hsl(${hue},52%,30%)">${escapeHtml(r.name.charAt(0).toUpperCase())}</div>
                  <div class="sb-item-text">
                    <span class="sb-item-name">${escapeHtml(r.name)}</span>
                    <span class="sb-item-role">${escapeHtml(r.role || "—")}</span>
                  </div>
                  ${isVacation ? `<span class="sb-vacation-badge">férias</span>` : ""}
                </div>`;
            })
            .join(""));

    agentsEl.querySelectorAll(".sb-item[data-id]").forEach((item) => {
      item.addEventListener("click", (e) => {
        if (e.target.closest("[data-gear]")) return;
        this.vm.setSelectedAgent(item.dataset.id);
        this.renderChrome();
        this._syncSidebarActive(item.dataset.id);
      });
      item.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("agentId", item.dataset.id);
        e.dataTransfer.effectAllowed = "move";
        item.classList.add("sb-dragging");
      });
      item.addEventListener("dragend", () => item.classList.remove("sb-dragging"));
    });

    agentsEl.querySelectorAll("[data-gear]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this._openEditModal) this._openEditModal(btn.dataset.gear);
      });
    });
  }

  renderMessages() {
    const sel = this.vm.selectedAgentId;
    // Chronological order (oldest first, newest last) — no reverse
    const allMsgs    = this.vm.messages;
    const directMsgs = sel
      ? allMsgs.filter((m) => m.targetAgentId === sel)
      : allMsgs;

    this._fillMsgList(el("msg-list-geral"),  allMsgs,    "msg-list-geral");
    this._fillMsgList(el("msg-list-direto"), directMsgs, "msg-list-direto");
    // Reset scroll flag after each render cycle
    this._scrollToNewest = false;
  }

  /**
   * Render a paginated, chronological message list.
   * Newest message is at the bottom. Infinite scroll: when the user reaches
   * the top sentinel, more older messages are rendered.
   *
   * @param {HTMLElement} list
   * @param {Array}       allMsgs  — full chronological array (oldest first)
   * @param {string}      listId   — stable key for page-size tracking
   */
  _fillMsgList(list, allMsgs, listId) {
    if (!list) return;

    // Determine how many messages to show
    const pageSize = this._pageSizes[listId] ?? this._PAGE_INIT;
    const hasMore  = allMsgs.length > pageSize;
    // Take the LAST `pageSize` messages (most recent window)
    const msgs = allMsgs.slice(-pageSize);

    // Scroll-anchor state: when prepending, keep current content in view
    const anchor = this._scrollAnchor[listId];
    delete this._scrollAnchor[listId]; // consume

    // Disconnect and remove old sentinel observer for this list
    this._sentinelObservers[listId]?.disconnect();
    delete this._sentinelObservers[listId];

    list.innerHTML = "";

    if (allMsgs.length === 0) {
      list.innerHTML = `
        <div class="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center select-none">
          <svg class="h-8 w-8 text-slate-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5">
            <path stroke-linecap="round" stroke-linejoin="round"
              d="M8.625 12a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H8.25m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H12m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0h-.375M21 12c0 4.556-4.03 8.25-9 8.25a9.764 9.764 0 01-2.555-.337A5.972 5.972 0 015.41 20.97a5.969 5.969 0 01-.474-.065 4.48 4.48 0 00.978-2.025c.09-.457-.133-.901-.467-1.226C3.93 16.178 3 14.189 3 12c0-4.556 4.03-8.25 9-8.25s9 3.694 9 8.25z"/>
          </svg>
          <p class="text-xs text-slate-600">Sem mensagens ainda.</p>
        </div>`;
      return;
    }

    // ── Top sentinel (triggers loading older messages) ────────────────────
    if (hasMore) {
      const sentinel = document.createElement("div");
      sentinel.className = "flex items-center justify-center gap-2 py-3 text-[10px] text-slate-500 select-none";
      sentinel.innerHTML = `<span class="inline-block h-1 w-1 rounded-full bg-slate-600 animate-pulse"></span>
        <span>A carregar mensagens anteriores…</span>
        <span class="inline-block h-1 w-1 rounded-full bg-slate-600 animate-pulse"></span>`;
      list.appendChild(sentinel);

      // IntersectionObserver: fire once the sentinel enters the viewport
      const obs = new IntersectionObserver((entries) => {
        if (!entries[0].isIntersecting) return;
        obs.disconnect();
        // Record anchor info before re-render so scroll stays put
        this._scrollAnchor[listId] = {
          prevScrollHeight: list.scrollHeight,
          prevScrollTop:    list.scrollTop,
        };
        this._pageSizes[listId] = (this._pageSizes[listId] ?? this._PAGE_INIT) + this._PAGE_STEP;
        this.renderMessages();
      }, { root: list, threshold: 0.1 });
      obs.observe(sentinel);
      this._sentinelObservers[listId] = obs;
    }

    // ── Render messages chronologically (oldest → newest) ─────────────────
    for (const m of msgs) {
      const isInbound = m.direction === "in";
      const st        = m.state ?? "queued";
      const isWorking = !isInbound && st === "working";
      const canRetry  = !isInbound && (st === "failed" || st === "queued");
      const agentLabel = m.agentName ?? m.targetAgentId ?? "?";
      const initial    = agentLabel.charAt(0).toUpperCase();
      const hue        = nameToHue(agentLabel);

      const wrapper = document.createElement("div");
      wrapper.dataset.msgId = m.id;

      if (isWorking) {
        // ── Typing indicator ───────────────────────────────────────────────
        wrapper.className = "flex items-start gap-2.5 px-1";
        wrapper.innerHTML = `
          <div class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white shadow"
               style="background:hsl(${hue},60%,38%)">${initial}</div>
          <div class="max-w-[78%] rounded-2xl rounded-tl-sm border border-slate-700/50 bg-slate-800/80 px-3.5 py-2.5">
            <p class="mb-1.5 text-[10px] font-semibold" style="color:hsl(${hue},60%,72%)">${escapeHtml(agentLabel)}</p>
            <div class="typing-dots"><span></span><span></span><span></span></div>
          </div>`;

      } else if (isInbound) {
        // ── Agent reply ────────────────────────────────────────────────────
        wrapper.className = "group flex items-start gap-2.5 px-1";
        const mdHtml = renderMarkdown(m.body);
        wrapper.innerHTML = `
          <div class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white shadow"
               style="background:hsl(${hue},60%,38%)">${initial}</div>
          <div class="relative max-w-[82%] rounded-2xl rounded-tl-sm border border-slate-700/40 bg-slate-800/80 px-3.5 py-2.5 text-[13px] text-slate-100">
            <p class="mb-1.5 text-[10px] font-semibold" style="color:hsl(${hue},60%,72%)">${escapeHtml(agentLabel)}</p>
            <div class="md-content">${mdHtml}</div>
            <div class="mt-2 flex items-center justify-end gap-1.5">
              <span class="text-[9px] text-slate-600">${_fmtTime(m.createdAt)}</span>
              <button data-action="delete" title="Apagar"
                class="hidden group-hover:flex items-center rounded p-0.5 text-slate-600 hover:text-rose-400">
                <svg class="h-3 w-3" viewBox="0 0 20 20" fill="currentColor">
                  <path fill-rule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clip-rule="evenodd"/>
                </svg>
              </button>
            </div>
          </div>`;

      } else {
        // ── User outbound ──────────────────────────────────────────────────
        const stMeta = {
          delivered: { icon: "✓", cls: "text-emerald-500" },
          failed:    { icon: "✗", cls: "text-rose-400" },
          queued:    { icon: "⏳", cls: "text-amber-400" },
        }[st] ?? { icon: "•", cls: "text-slate-500" };

        wrapper.className = "group flex flex-col items-end px-1";
        wrapper.innerHTML = `
          <div class="relative max-w-[82%] rounded-2xl rounded-tr-sm bg-slate-700/70 px-3.5 py-2.5 text-[13px] text-slate-100 border border-slate-600/40">
            <p class="leading-relaxed">${escapeHtml(m.body)}</p>
          </div>
          <div class="mt-0.5 flex items-center gap-1.5 pr-1">
            ${m.deliveryError
              ? `<span class="text-[9px] text-rose-400/90 max-w-[180px] truncate" title="${escapeHtml(m.deliveryError)}">${escapeHtml(m.deliveryError)}</span>`
              : ""}
            <span class="text-[9px] text-slate-600">${_fmtTime(m.createdAt)}</span>
            <span class="text-[10px] font-semibold ${stMeta.cls}">${stMeta.icon}</span>
            ${canRetry ? `<button data-action="retry" title="Tentar novamente"
              class="hidden group-hover:flex items-center rounded p-0.5 text-amber-400 hover:text-amber-300">
              <svg class="h-3 w-3" viewBox="0 0 20 20" fill="currentColor">
                <path fill-rule="evenodd" d="M4 2a1 1 0 011 1v2.101a7.002 7.002 0 0111.601 2.566 1 1 0 11-1.885.666A5.002 5.002 0 005.999 7H9a1 1 0 010 2H4a1 1 0 01-1-1V3a1 1 0 011-1zm.008 9.057a1 1 0 011.276.61A5.002 5.002 0 0014.001 13H11a1 1 0 110-2h5a1 1 0 011 1v5a1 1 0 11-2 0v-2.101a7.002 7.002 0 01-11.601-2.566 1 1 0 01.61-1.276z" clip-rule="evenodd"/>
              </svg></button>` : ""}
            <button data-action="delete" title="Apagar"
              class="hidden group-hover:flex items-center rounded p-0.5 text-slate-500 hover:text-rose-400">
              <svg class="h-3 w-3" viewBox="0 0 20 20" fill="currentColor">
                <path fill-rule="evenodd" d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z" clip-rule="evenodd"/>
              </svg>
            </button>
          </div>`;
      }

      if (canRetry) {
        wrapper.querySelector("[data-action='retry']")?.addEventListener("click", async () => {
          try { await this.vm.retryMsg(m.id); } catch (e) { alert(String(e?.message || e)); }
        });
      }
      wrapper.querySelector("[data-action='delete']")?.addEventListener("click", async () => {
        try { await this.vm.deleteMsg(m.id); } catch (e) { alert(String(e?.message || e)); }
      });

      list.appendChild(wrapper);
    }

    // ── Scroll positioning ────────────────────────────────────────────────
    if (this._scrollToNewest) {
      // Jump to bottom — newest message visible
      list.scrollTop = list.scrollHeight;
    } else if (anchor) {
      // Scroll-anchor: loaded more messages at top — keep content in view
      list.scrollTop = anchor.prevScrollTop + (list.scrollHeight - anchor.prevScrollHeight);
    }
    // else: leave scrollTop as-is (polling update — don't disturb reading)
  }
}
