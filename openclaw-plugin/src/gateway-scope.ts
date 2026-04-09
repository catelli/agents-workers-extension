/**
 * Mesmo AsyncLocalStorage que o OpenClaw usa para o pedido HTTP do plugin
 * (Symbol.for("openclaw.pluginRuntimeGatewayRequestScope")).
 */
import { AsyncLocalStorage } from "node:async_hooks";

const SCOPE_KEY = Symbol.for("openclaw.pluginRuntimeGatewayRequestScope");

type GatewayScope = {
  client?: unknown;
  context?: unknown;
  isWebchatConnect?: () => boolean;
  pluginId?: string;
};

function resolveSingleton<T extends object>(key: symbol, create: () => T): T {
  const g = globalThis as unknown as Record<symbol, T>;
  if (Object.prototype.hasOwnProperty.call(g, key)) {
    return g[key]!;
  }
  const v = create();
  g[key] = v;
  return v;
}

function getScopeStorage(): AsyncLocalStorage<GatewayScope> {
  return resolveSingleton(SCOPE_KEY, () => new AsyncLocalStorage<GatewayScope>());
}

export function getOpenClawPluginGatewayScope(): GatewayScope | undefined {
  return getScopeStorage().getStore();
}

export async function runWithGatewayScope<T>(scope: GatewayScope, fn: () => Promise<T>): Promise<T> {
  return getScopeStorage().run(scope, fn);
}
