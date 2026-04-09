import type { IncomingMessage, ServerResponse } from "node:http";
import { definePluginEntry, emptyPluginConfigSchema } from "openclaw/plugin-sdk/plugin-entry";
import { handleGatewayRoutes } from "./routes-http.js";
import { agentStore } from "./state.js";
import { setRuntime, log } from "./runtime-ref.js";
import { sendKeepalive } from "./sse-hub.js";
import { ensureGatewaySubagentBinding, touchGatewaySubagentCache } from "./gateway-subagent-keepalive.js";

const ROUTE_PREFIX = "/agents-workers/v1";

export default definePluginEntry({
  id: "agents-workers",
  name: "Agents Workers",
  description:
    "Tracks active OpenClaw agent runs, roster, message queue, and JSON APIs over the gateway HTTP API.",
  configSchema: emptyPluginConfigSchema,
  register(api) {
    setRuntime(api.runtime, api.logger);
    touchGatewaySubagentCache();
    ensureGatewaySubagentBinding();
    log("info", "[agents-workers] plugin registered — runtime ready, hook handlers installing");

    // Keep SSE connections alive every 25 s to prevent proxy timeouts
    setInterval(() => sendKeepalive(), 25_000);

    api.on("before_agent_start", (event, ctx) => {
      agentStore.touchFromBeforeAgentStart(ctx, event.prompt);
    });

    api.on("agent_end", (event, ctx) => {
      agentStore.markAgentEnd(ctx, {
        success: event.success,
        error: event.error,
        durationMs: event.durationMs,
      });
    });

    api.on("subagent_spawned", (event) => {
      agentStore.subagentSpawned(event);
    });

    api.on("subagent_ended", (event) => {
      agentStore.subagentEnded(event);
    });

    // auth: "gateway" — rotas autenticadas pelo token do gateway (não "plugin" público). Mín. openclaw >=2026.3.11
    // (GHSA-xw77-45gv-p728: runtime subagent propagava cliente sintético admin em versões antigas).
    api.registerHttpRoute({
      path: ROUTE_PREFIX,
      match: "prefix",
      auth: "gateway",
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        const handled = await handleGatewayRoutes(req, res, agentStore.snapshot());
        return handled;
      },
    });
  },
});
