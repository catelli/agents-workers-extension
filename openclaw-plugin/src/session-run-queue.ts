/**
 * Garante que operações pesadas na mesma sessão OpenClaw (subagent.run + wait)
 * corram em série. Pedidos HTTP paralelos deixavam a store inconsistente e o
 * segundo run podia falhar ou ficar preso em "working".
 */
import { log } from "./runtime-ref.js";

const tails = new Map<string, Promise<unknown>>();

export function runSerialized<T>(sessionKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(sessionKey) ?? Promise.resolve();
  const next = prev.then(async () => {
    log("info", `[agents-workers] runSerialized BEGIN sessionKey=${sessionKey}`);
    try {
      return await fn();
    } catch (e) {
      log("error", `[agents-workers] runSerialized ERROR sessionKey=${sessionKey} — ${e}`);
      throw e;
    } finally {
      log("info", `[agents-workers] runSerialized END sessionKey=${sessionKey}`);
    }
  });
  tails.set(
    sessionKey,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}
