import { getPool, type CliSessionRow } from "./db";
import { recentOfSource } from "./channels-sessions";

/**
 * Codex 最近的 session。getCliUsageSummary 的 recent 是全部來源混在一起只取前 15 筆，
 * 事後過濾會漏，所以這裡另外查。
 */
export async function getRecentCodexSessions(
  from: Date,
  to: Date
): Promise<{ rows: CliSessionRow[]; error: boolean }> {
  try {
    const { rows } = await getPool().query(
      `SELECT source, session_id, model, originator, thread_source,
              total_tokens, output_tokens, cached_input_tokens, last_event_at
         FROM costscale.cli_session_usage
        WHERE last_event_at >= $1 AND last_event_at <= $2 AND source = $3
        ORDER BY last_event_at DESC
        LIMIT $4`,
      [from, to, "codex-cli", 15]
    );
    return {
      rows: recentOfSource(rows as { source: string; [k: string]: unknown }[], "codex-cli", 15).map((r) => ({
        sessionId: String(r.session_id),
        model: r.model ? String(r.model) : null,
        originator: r.originator ? String(r.originator) : null,
        threadSource: r.thread_source ? String(r.thread_source) : null,
        totalTokens: Number(r.total_tokens ?? 0),
        outputTokens: Number(r.output_tokens ?? 0),
        cachedInputTokens: Number(r.cached_input_tokens ?? 0),
        lastEventAt: new Date(r.last_event_at as string),
      })),
      error: false,
    };
  } catch (err) {
    console.warn("[db] getRecentCodexSessions failed:", err instanceof Error ? err.message : err);
    return { rows: [], error: true };
  }
}
