/**
 * Creates persona files for workers and optionally updates openclaw.json on deprovision.
 *
 * Hiring only writes `~/.openclaw/agents-workers-agents/<id>/AGENTS.md` — not `openclaw.json`
 * — so the gateway does not restart on every new worker.
 */
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import { getRuntime, log } from "./runtime-ref.js";
import type { RosterEntry } from "./store-types.js";

/** Base directory for worker agent files. */
function workersAgentsDir(): string {
  return path.join(homedir(), ".openclaw", "agents-workers-agents");
}

/** Convert a human name to a safe OpenClaw agentId slug. */
export function rosterEntryToAgentId(name: string): string {
  return (
    "worker-" +
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "") // strip accents
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
  );
}

/** Build the default AGENTS.md persona content for a roster entry. */
export function buildAgentsMd(entry: Pick<RosterEntry, "name" | "role" | "skills">): string {
  const lines: string[] = [
    `# ${entry.name}`,
    "",
    `Chamas-te **${entry.name}** e és **${entry.role}**.`,
  ];
  if (entry.skills.length > 0) {
    lines.push("", `**Especialidades:** ${entry.skills.join(", ")}.`);
  }
  lines.push(
    "",
    "Responde sempre em português do brasil.",
    "Sê conciso, objectivo e útil.",
    "Quando apresentas listas ou resultados, usa formatação markdown.",
  );
  return lines.join("\n");
}

/**
 * Provisions persona files for a new worker (no openclaw.json write).
 *
 * Worker runs use session keys `worker:<rosterId>` with prompts built from the roster;
 * we only persist AGENTS.md for the extension (memory editor). Writing
 * `openclaw.json` via the runtime used to restart the gateway on every hire.
 *
 *  1. Creates ~/.openclaw/agents-workers-agents/<slug>/AGENTS.md
 *
 * Returns the stable agentId slug on success, null on failure.
 */
export async function provisionAgent(
  entry: Pick<RosterEntry, "name" | "role" | "skills">,
): Promise<string | null> {
  const agentId = rosterEntryToAgentId(entry.name);
  const agentDir = path.join(workersAgentsDir(), agentId);

  try {
    await mkdir(agentDir, { recursive: true });
    await writeFile(path.join(agentDir, "AGENTS.md"), buildAgentsMd(entry), "utf8");
    log(
      "info",
      `[agents-workers] provisionAgent: AGENTS.md for '${agentId}' at ${agentDir} (no gateway config write — avoids OpenClaw restart)`,
    );

    return agentId;
  } catch (e) {
    log("error", `[agents-workers] provisionAgent failed — ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** Absolute path of the AGENTS.md file for a given agentId. */
function agentMemoryPath(agentId: string): string {
  return path.join(workersAgentsDir(), agentId, "AGENTS.md");
}

/**
 * Read the AGENTS.md memory file for a provisioned agent.
 * Returns null when the file does not exist yet.
 */
export async function readAgentMemory(agentId: string): Promise<string | null> {
  try {
    return await readFile(agentMemoryPath(agentId), "utf8");
  } catch {
    return null;
  }
}

/**
 * Write (overwrite) the AGENTS.md memory file for a provisioned agent.
 * Creates the directory if necessary.
 */
export async function writeAgentMemory(agentId: string, content: string): Promise<void> {
  const p = agentMemoryPath(agentId);
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, content, "utf8");
  log("info", `[agents-workers] memory updated for '${agentId}'`);
}

/**
 * Removes a provisioned agent from openclaw.json if it was registered there (legacy).
 * Skips `writeConfigFile` when nothing changes — avoids gateway restart for workers
 * that were never added to agents.list.
 * Leaves the agentDir intact (preserves session history).
 */
export async function deprovisionAgent(agentId: string): Promise<void> {
  const runtime = getRuntime();
  if (!runtime) return;

  try {
    const cfg = runtime.config.loadConfig();
    const agents = cfg.agents ?? {};
    const oldList = Array.isArray(agents.list) ? agents.list : [];
    const newList = oldList.filter((a) => a.id !== agentId);
    if (newList.length === oldList.length) {
      log(
        "info",
        `[agents-workers] deprovisionAgent: '${agentId}' not in agents.list — skip config write`,
      );
      return;
    }
    const newCfg = { ...cfg, agents: { ...agents, list: newList } };
    await runtime.config.writeConfigFile(newCfg);
    log("info", `[agents-workers] deprovisioned agent '${agentId}' from openclaw.json`);
  } catch (e) {
    log("error", `[agents-workers] deprovisionAgent failed — ${e instanceof Error ? e.message : String(e)}`);
  }
}
