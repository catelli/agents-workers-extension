/**
 * Shared settings keys and helpers for popup + options.
 * SSH is not used by the extension — only HTTPS gateway URL + token.
 */
const AgentsWorkers = {
  STORAGE_KEYS: {
    gatewayBase: "gatewayBase",
    /** Preferred: raw gateway token (sent as Bearer unless already Bearer/Basic …). */
    gatewayToken: "gatewayToken",
    /** Legacy: full Authorization value; migrated to gatewayToken on load. */
    authHeader: "authHeader",
    /** Send ngrok-skip-browser-warning header (recommended for ngrok free tunnels). */
    ngrokSkipBrowserWarning: "ngrokSkipBrowserWarning",
  },

  SNAPSHOT_PATH: "/agents-workers/v1/snapshot",

  snapshotUrl(base) {
    const trimmed = base.trim().replace(/\/+$/, "");
    const u = new URL(this.SNAPSHOT_PATH, trimmed.endsWith("/") ? trimmed : `${trimmed}/`);
    return u.toString();
  },

  /** @param {string} base - gateway base URL */
  /** @param {string} path - absolute path e.g. /agents-workers/v1/roster */
  apiUrl(base, path) {
    const trimmed = base.trim().replace(/\/+$/, "");
    const p = path.startsWith("/") ? path : `/${path}`;
    return new URL(p, trimmed.endsWith("/") ? trimmed : `${trimmed}/`).toString();
  },

  isNgrokHost(urlString) {
    try {
      return new URL(urlString).hostname.includes("ngrok");
    } catch {
      return false;
    }
  },

  /**
   * @param {string} gatewayBase
   * @param {string} tokenOrAuth - raw token or full Authorization value
   * @param {boolean} [ngrokSkip] - default: auto when host looks like ngrok
   */
  buildFetchHeaders(gatewayBase, tokenOrAuth, ngrokSkip) {
    const h = { Accept: "application/json" };
    const t = (tokenOrAuth ?? "").trim();
    if (t) {
      if (/^Bearer\s+/i.test(t) || /^Basic\s+/i.test(t)) {
        h.Authorization = t;
      } else {
        h.Authorization = `Bearer ${t}`;
      }
    }
    const useNgrok =
      ngrokSkip === true ||
      (ngrokSkip !== false && gatewayBase && this.isNgrokHost(gatewayBase));
    if (useNgrok) {
      h["ngrok-skip-browser-warning"] = "true";
    }
    return h;
  },

  /** Read token: new key first, then legacy auth header. */
  async getTokenFromStorage(storageGet) {
    const data = await storageGet([
      this.STORAGE_KEYS.gatewayToken,
      this.STORAGE_KEYS.authHeader,
    ]);
    const v =
      (data[this.STORAGE_KEYS.gatewayToken] ?? "").trim() ||
      (data[this.STORAGE_KEYS.authHeader] ?? "").trim();
    return v;
  },
};
