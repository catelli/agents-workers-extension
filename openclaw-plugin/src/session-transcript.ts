/**
 * Extrai texto legível de mensagens devolvidas por `runtime.subagent.getSessionMessages`.
 * Mantém o mesmo comportamento que `worker-tracker` ao ler a última resposta do assistente.
 */
export function extractOpenClawMessageText(m: { role?: string; content?: unknown }): string {
  const c = m.content;
  if (typeof c === "string") {
    return c.trim();
  }
  if (Array.isArray(c)) {
    return (c as Array<{ text?: string }>)
      .map((x) => x.text ?? "")
      .join("")
      .trim();
  }
  return "";
}

export type OpenClawTranscriptDirection = "out" | "in";

/** Mapeia `role` OpenClaw → direcção no modelo Agents Workers (ou ignora). */
export function mapRoleToDirection(role: string): OpenClawTranscriptDirection | null {
  if (role === "user") return "out";
  if (role === "assistant") return "in";
  return null;
}
