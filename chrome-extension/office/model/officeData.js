export function runningLiveAgents(liveAgents) {
  return liveAgents.filter((a) => a.status === "running");
}

export function isAgentWorking(agentId, rosterEntry, running) {
  const id = String(agentId);
  if (rosterEntry?.status === "vacation") return false;
  if (rosterEntry?.status && rosterEntry.status !== "active") return false;
  return running.some(
    (la) =>
      String(la.agentId || la.key) === id ||
      la.sessionKey === `worker:${id}`,
  );
}

/**
 * Build the desk/avatar list for the 3D scene.
 *
 * @param {Array} roster
 * @param {Array} liveAgents
 * @param {Set<string>} [workingIds] — roster IDs that currently have an
 *   outgoing message with state="working" (source of truth for worker sessions,
 *   since deliver:false runs don't appear in the OpenClaw snapshot)
 * @returns {import("./types.js").DeskAgent[]}
 */
export function buildDeskList(roster, liveAgents, workingIds = new Set()) {
  const running = runningLiveAgents(liveAgents);
  const desks = [
    { id: "__ceo__", name: "Minha sala (CEO)", role: "Direção", zone: "ceo", kind: "room" },
    { id: "__meeting__", name: "Sala de reunião", role: "Equipas", zone: "meeting", kind: "room" },
  ];
  const seen = new Set(desks.map((d) => d.id));

  for (const r of roster) {
    if (r.status === "fired") {
      continue;
    }
    if (seen.has(r.id)) {
      continue;
    }
    seen.add(r.id);
    // Agent is working if: running in OpenClaw snapshot OR has a pending message
    const working = isAgentWorking(r.id, r, running) || workingIds.has(r.id);
    desks.push({
      id: r.id,
      name: r.name,
      role: r.role,
      zone: "open",
      status: r.status,
      skills: r.skills,
      kind: "agent",
      working,
    });
  }

  return desks;
}

/**
 * Build sidebar data for the custom HTML sidebar (replaces jstree).
 * @param {Array} roster
 * @returns {{ rooms: Array, agents: Array }}
 */
export function buildSidebarData(roster) {
  return {
    rooms: [
      { id: "__ceo__", label: "CEO", sublabel: "Direcção" },
      { id: "__meeting__", label: "Sala de reunião", sublabel: "Equipas" },
    ],
    agents: roster.filter((r) => r.status !== "fired"),
  };
}

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
