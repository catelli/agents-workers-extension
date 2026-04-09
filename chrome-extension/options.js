function $(id) {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`missing #${id}`);
  }
  return el;
}

const K = AgentsWorkers.STORAGE_KEYS;

function setStatus(text, ok) {
  const el = $("status");
  el.textContent = text;
  const base = "text-sm";
  if (ok === true) {
    el.className = `${base} font-medium text-emerald-400`;
  } else if (ok === false) {
    el.className = `${base} text-rose-400`;
  } else {
    el.className = `${base} text-slate-400`;
  }
}

async function load() {
  const data = await chrome.storage.sync.get([
    K.gatewayBase,
    K.gatewayToken,
    K.authHeader,
    K.ngrokSkipBrowserWarning,
  ]);
  $("gatewayBase").value = (data[K.gatewayBase] ?? "").trim();
  let token = (data[K.gatewayToken] ?? "").trim();
  if (!token && data[K.authHeader]) {
    token = String(data[K.authHeader]).trim();
  }
  $("gatewayToken").value = token;
  const base = $("gatewayBase").value.trim();
  if (data[K.ngrokSkipBrowserWarning] === undefined) {
    $("ngrokSkipBrowserWarning").checked = base ? AgentsWorkers.isNgrokHost(base) : true;
  } else {
    $("ngrokSkipBrowserWarning").checked = Boolean(data[K.ngrokSkipBrowserWarning]);
  }
}

$("save").addEventListener("click", async () => {
  const gatewayBase = $("gatewayBase").value.trim().replace(/\/+$/, "");
  const gatewayToken = $("gatewayToken").value.trim();
  const ngrokSkip = $("ngrokSkipBrowserWarning").checked;
  try {
    if (gatewayBase) {
      new URL(gatewayBase);
    }
  } catch {
    setStatus("URL do gateway inválida", false);
    return;
  }
  await chrome.storage.sync.set({
    [K.gatewayBase]: gatewayBase,
    [K.gatewayToken]: gatewayToken,
    [K.ngrokSkipBrowserWarning]: ngrokSkip,
    [K.authHeader]: "",
  });
  setStatus("Guardado", true);
});

$("test").addEventListener("click", async () => {
  const gatewayBase = $("gatewayBase").value.trim().replace(/\/+$/, "");
  const token = $("gatewayToken").value.trim();
  const ngrokSkip = $("ngrokSkipBrowserWarning").checked;
  if (!gatewayBase) {
    setStatus("Preenche a URL do gateway", false);
    return;
  }
  try {
    new URL(gatewayBase);
  } catch {
    setStatus("URL inválida", false);
    return;
  }
  setStatus("A testar…", undefined);
  try {
    const res = await fetch(AgentsWorkers.snapshotUrl(gatewayBase), {
      method: "GET",
      headers: AgentsWorkers.buildFetchHeaders(gatewayBase, token, ngrokSkip),
      cache: "no-store",
    });
    if (!res.ok) {
      setStatus(`Falhou: HTTP ${res.status} ${res.statusText}`, false);
      return;
    }
    let body;
    try {
      body = await res.json();
    } catch {
      setStatus("Resposta não é JSON (plugin ativo no gateway?)", false);
      return;
    }
    const n = Array.isArray(body.agents) ? body.agents.length : 0;
    setStatus(`OK — ${n} registo(s) no snapshot`, true);
  } catch (e) {
    setStatus(`Erro de rede: ${e?.message ?? e}`, false);
  }
});

$("gatewayBase").addEventListener("input", () => {
  const base = $("gatewayBase").value.trim();
  try {
    if (base && AgentsWorkers.isNgrokHost(base)) {
      $("ngrokSkipBrowserWarning").checked = true;
    }
  } catch {
    /* ignore */
  }
});

load().catch((err) => {
  console.error(err);
  setStatus(String(err), false);
});
