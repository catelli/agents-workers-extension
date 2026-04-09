export type RosterStatus = "active" | "vacation" | "fired";

export type RosterEntry = {
  id: string;
  /** OpenClaw agentId registered in openclaw.json (e.g. "worker-ana-ferreira") */
  agentId?: string;
  name: string;
  role: string;
  skills: string[];
  status: RosterStatus;
  vacationUntil?: number;
  createdAt: number;
};

export type MessageState = "queued" | "working" | "delivered" | "failed";

/** Direction of the message: "out" = user→agent, "in" = agent→user */
export type MessageDirection = "out" | "in";

export type MessageEntry = {
  id: string;
  targetAgentId: string;
  /** The OpenClaw sessionKey used for delivery (resolved at send time). */
  resolvedSessionKey?: string;
  body: string;
  direction: MessageDirection;
  createdAt: number;
  state: MessageState;
  deliveryError?: string;
  /** runId returned by subagent.run() on success */
  deliveryRunId?: string;
  /** Agent display name at send time */
  agentName?: string;
};

export type AgentsWorkersDiskStore = {
  version: 1;
  roster: RosterEntry[];
  messages: MessageEntry[];
};

export function emptyStore(): AgentsWorkersDiskStore {
  return { version: 1, roster: [], messages: [] };
}
