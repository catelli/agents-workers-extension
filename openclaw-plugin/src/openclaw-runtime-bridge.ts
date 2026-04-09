/**
 * Carrega o módulo interno do OpenClaw por caminho absoluto (ignora "exports"
 * do package.json) para obter o mesmo `setGatewaySubagentRuntime` que o gateway usa.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), "openclaw-runtime-bridge.js"));

type RuntimeChunk = { r: (impl: unknown) => void };

let cached: RuntimeChunk | null = null;

function loadRuntimeChunk(): RuntimeChunk {
  if (cached) return cached;
  const pkg = require.resolve("openclaw/package.json");
  const root = path.dirname(pkg);
  cached = require(path.join(root, "dist", "runtime-DEyRbZX5.js")) as RuntimeChunk;
  return cached;
}

/** O mesmo setter que installGatewayPluginRuntimeEnvironment usa. */
export function setGatewaySubagentRuntimeOpenClaw(impl: unknown): void {
  loadRuntimeChunk().r(impl);
}
