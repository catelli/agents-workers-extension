import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import type { AgentsWorkersDiskStore } from "./store-types.js";
import { emptyStore } from "./store-types.js";

const MAX_MESSAGES = 500;

function defaultStorePath(): string {
  return path.join(homedir(), ".openclaw", "agents-workers-store.json");
}

let cachedPath: string | null = null;

/** Serializa load+save para evitar que dois pedidos sobrescrevam a store em disco. */
let storeMutex: Promise<void> = Promise.resolve();

export function withStoreLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = storeMutex.then(() => fn());
  storeMutex = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function setStorePathForTests(p: string | null): void {
  cachedPath = p;
}

function storePath(): string {
  return cachedPath ?? defaultStorePath();
}

export async function loadStore(): Promise<AgentsWorkersDiskStore> {
  const p = storePath();
  try {
    const raw = await readFile(p, "utf8");
    const data = JSON.parse(raw) as AgentsWorkersDiskStore;
    if (data.version !== 1 || !Array.isArray(data.roster) || !Array.isArray(data.messages)) {
      return emptyStore();
    }
    return data;
  } catch {
    return emptyStore();
  }
}

export async function saveStore(store: AgentsWorkersDiskStore): Promise<void> {
  const p = storePath();
  await mkdir(path.dirname(p), { recursive: true });
  if (store.messages.length > MAX_MESSAGES) {
    store.messages = store.messages.slice(-MAX_MESSAGES);
  }
  await writeFile(p, JSON.stringify(store, null, 2), "utf8");
}

/** Patch a single message in the store; no-op if not found. */
export async function patchMessage(
  id: string,
  patch: Partial<import("./store-types.js").MessageEntry>,
): Promise<void> {
  await withStoreLock(async () => {
    const store = await loadStore();
    const idx = store.messages.findIndex((m) => m.id === id);
    if (idx === -1) return;
    store.messages[idx] = { ...store.messages[idx], ...patch };
    await saveStore(store);
  });
}

/** Add a new message to the store. */
export async function appendMessage(
  msg: import("./store-types.js").MessageEntry,
): Promise<void> {
  await withStoreLock(async () => {
    const store = await loadStore();
    store.messages.push(msg);
    await saveStore(store);
  });
}
