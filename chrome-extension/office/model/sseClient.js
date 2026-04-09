/**
 * SSE client using fetch + ReadableStream (compatible with MV3 extensions).
 *
 * EventSource doesn't support custom headers, so we use fetch() instead.
 * The stream is automatically reconnected if dropped.
 */

const RECONNECT_DELAY_MS = 3000;

/**
 * Opens an SSE connection to the plugin events endpoint.
 *
 * @param {string} base          Gateway base URL
 * @param {string} token         Auth token
 * @param {boolean} ngrokSkip    Add ngrok skip header
 * @param {(event: string, data: unknown) => void} onEvent  Called for each event
 * @param {(connected: boolean) => void} onStatus  Called when connection state changes
 * @returns {{ disconnect: () => void }}
 */
export function connectSse(base, token, ngrokSkip, onEvent, onStatus) {
  let active = true;
  let abortCtrl = null;

  async function connect() {
    if (!active) return;
    onStatus(false);

    const url = AgentsWorkers.apiUrl(base, "/agents-workers/v1/events");
    const headers = AgentsWorkers.buildFetchHeaders(base, token, ngrokSkip);

    try {
      abortCtrl = new AbortController();
      const response = await fetch(url, {
        headers,
        signal: abortCtrl.signal,
      });

      if (!response.ok || !response.body) {
        throw new Error(`SSE ${response.status}`);
      }

      onStatus(true);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let currentEvent = "";

      while (active) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (line.startsWith(": ")) {
            // SSE comment / keepalive — ignore
            continue;
          }
          if (line.startsWith("event: ")) {
            currentEvent = line.slice(7).trim();
          } else if (line.startsWith("data: ")) {
            const raw = line.slice(6).trim();
            try {
              const parsed = JSON.parse(raw);
              onEvent(currentEvent || "message", parsed);
            } catch {
              // non-JSON data line, skip
            }
            currentEvent = "";
          } else if (line === "") {
            // end of event block
            currentEvent = "";
          }
        }
      }
    } catch (err) {
      if (!active) return;
      // Connection dropped — will reconnect
    }

    if (active) {
      onStatus(false);
      await new Promise((r) => setTimeout(r, RECONNECT_DELAY_MS));
      connect();
    }
  }

  connect();

  return {
    disconnect() {
      active = false;
      abortCtrl?.abort();
      onStatus(false);
    },
  };
}
