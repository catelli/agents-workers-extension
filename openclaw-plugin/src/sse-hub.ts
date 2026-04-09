/**
 * Server-Sent Events (SSE) hub for real-time push to the Chrome extension.
 *
 * The extension opens a long-lived GET /agents-workers/v1/events connection.
 * Whenever a message is created, updated, or a worker response arrives, we
 * push an event to all connected clients so the UI updates instantly — no
 * polling needed.
 */
import type { ServerResponse, IncomingMessage } from "node:http";
import { log } from "./runtime-ref.js";

const clients = new Set<ServerResponse>();

/** Register a new SSE client and send the opening headers. */
export function addSseClient(req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
    "Access-Control-Allow-Origin": "*",
  });
  // Flush opening comment so the client knows it's connected
  res.write(": connected\n\n");
  clients.add(res);
  log("info", `[agents-workers] SSE client connected (total: ${clients.size})`);

  const cleanup = () => {
    clients.delete(res);
    log("info", `[agents-workers] SSE client disconnected (total: ${clients.size})`);
  };
  req.on("close", cleanup);
  req.on("error", cleanup);
  res.on("error", cleanup);
}

/** Push a named event with a JSON payload to all connected clients. */
export function broadcastSse(event: string, data: unknown): void {
  const msgId =
    typeof data === "object" && data !== null && "id" in data
      ? String((data as { id: string }).id).slice(0, 10)
      : "";
  const dir =
    typeof data === "object" && data !== null && "direction" in data
      ? String((data as { direction: string }).direction)
      : "";
  const st =
    typeof data === "object" && data !== null && "state" in data
      ? String((data as { state: string }).state)
      : "";
  const hint = [msgId && `id=${msgId}`, dir && `dir=${dir}`, st && `state=${st}`].filter(Boolean).join(" ");
  if (clients.size === 0) {
    log("warn", `[agents-workers] SSE broadcast skipped — no connected clients (${hint}) event=${event}`);
    return;
  }
  log("info", `[agents-workers] SSE → ${clients.size} client(s) event=${event} ${hint}`);
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const dead: ServerResponse[] = [];
  for (const res of clients) {
    try {
      if (!res.writableEnded) {
        res.write(payload);
      } else {
        dead.push(res);
      }
    } catch {
      dead.push(res);
    }
  }
  for (const d of dead) clients.delete(d);
}

/** Send a keepalive comment to prevent proxy timeouts (~30 s interval). */
export function sendKeepalive(): void {
  if (clients.size === 0) return;
  const ts = `: keepalive ${Date.now()}\n\n`;
  const dead: ServerResponse[] = [];
  for (const res of clients) {
    try {
      if (!res.writableEnded) {
        res.write(ts);
      } else {
        dead.push(res);
      }
    } catch {
      dead.push(res);
    }
  }
  for (const d of dead) clients.delete(d);
}
