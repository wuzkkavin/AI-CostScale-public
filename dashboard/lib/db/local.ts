/** 本機用量與遙測：訂閱制 CLI 的遙測與逐 session 用量。 */
import { isLoadFailed, markLoadFailed } from "@/lib/load-state";
import { getPool } from "./core";

export type OtelUsageRow = {
  source: string;
  model?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  rawAttrs?: unknown;
};

export async function insertOtelUsage(row: OtelUsageRow): Promise<boolean> {
  try {
    const client = getPool();
    await client.query(
      `INSERT INTO costscale.otel_usage
         (source, model, input_tokens, output_tokens, cache_read, cache_write, reasoning, raw_attrs)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        row.source,
        row.model ?? null,
        row.inputTokens ?? 0,
        row.outputTokens ?? 0,
        row.cacheRead ?? 0,
        row.cacheWrite ?? 0,
        row.reasoning ?? 0,
        row.rawAttrs ? JSON.stringify(row.rawAttrs) : null,
      ]
    );
    return true;
  } catch (err) {
    console.warn("[db] insertOtelUsage failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

// ── Phase 2：訂閱制 CLI 遙測彙總 ──

export type OtelBySource = {
  source: string;
  model: string | null;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  lastSeen: Date | null;
};

export type OtelSummary = {
  rows: OtelBySource[];
  sources: { source: string; lastSeen: Date | null; totalTokens: number }[];
  totalTokens: number;
  totalInput: number;
  totalOutput: number;
  totalCacheRead: number;
  /** 寫進快取的量。**與 totalTokens 不重疊**，要算「全部送進去多少」時要另外加。 */
  totalCacheWrite: number;
};

export async function getOtelSummary(from: Date, to: Date): Promise<OtelSummary> {
  const empty: OtelSummary = {
    rows: [], sources: [], totalTokens: 0, totalInput: 0, totalOutput: 0, totalCacheRead: 0,
    totalCacheWrite: 0,
  };
  try {
    const client = getPool();
    const { rows } = await client.query(
      `SELECT source,
              model,
              count(*)                     AS calls,
              COALESCE(SUM(input_tokens),0)  AS input_tokens,
              COALESCE(SUM(output_tokens),0) AS output_tokens,
              COALESCE(SUM(cache_read),0)    AS cache_read,
              COALESCE(SUM(cache_write),0)   AS cache_write,
              COALESCE(SUM(reasoning),0)     AS reasoning,
              MAX(received_at)               AS last_seen
         FROM costscale.otel_usage
        WHERE received_at >= $1 AND received_at <= $2
        GROUP BY source, model
        ORDER BY SUM(input_tokens + output_tokens) DESC`,
      [from, to]
    );

    const parsed: OtelBySource[] = rows.map((r) => ({
      source: String(r.source),
      model: r.model ? String(r.model) : null,
      calls: Number(r.calls ?? 0),
      inputTokens: Number(r.input_tokens ?? 0),
      outputTokens: Number(r.output_tokens ?? 0),
      cacheRead: Number(r.cache_read ?? 0),
      cacheWrite: Number(r.cache_write ?? 0),
      reasoning: Number(r.reasoning ?? 0),
      lastSeen: r.last_seen ? new Date(r.last_seen as string) : null,
    }));

    const bySource = new Map<string, { lastSeen: Date | null; totalTokens: number }>();
    for (const r of parsed) {
      const cur = bySource.get(r.source) ?? { lastSeen: null, totalTokens: 0 };
      cur.totalTokens += r.inputTokens + r.outputTokens;
      if (r.lastSeen && (!cur.lastSeen || r.lastSeen > cur.lastSeen)) cur.lastSeen = r.lastSeen;
      bySource.set(r.source, cur);
    }

    return {
      rows: parsed,
      sources: [...bySource.entries()].map(([source, v]) => ({ source, ...v })),
      totalTokens: parsed.reduce((s, r) => s + r.inputTokens + r.outputTokens, 0),
      totalInput: parsed.reduce((s, r) => s + r.inputTokens, 0),
      totalOutput: parsed.reduce((s, r) => s + r.outputTokens, 0),
      totalCacheRead: parsed.reduce((s, r) => s + r.cacheRead, 0),
      totalCacheWrite: parsed.reduce((s, r) => s + r.cacheWrite, 0),
    };
  } catch (err) {
    console.warn("[db] getOtelSummary failed:", err instanceof Error ? err.message : err);
    return markLoadFailed(empty);
  }
}

// ── D-2：訂閱制 CLI 的逐 session 用量（2026-08-23）─────────────────────
//
// 為什麼與 otel_usage 分開，見 db/init/20-cli-session-usage.sql 的表註解：
// 來源檔給的是「累計值」，用 insert 會愈加愈多，必須以 session 為單位覆寫。

export type CliSessionInput = {
  sessionId: string;
  model: string | null;
  startedAt: string;
  lastEventAt: string;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  /**
   * cacheWriteTokens 之中屬於 1 小時快取的部分（2026-09-10）。
   * Anthropic 的 1 小時寫入是 2 倍輸入價、5 分鐘是 1.25 倍，只記總數會低估。
   * Codex 沒有這個概念，不送就是 0。
   */
  cacheWrite1hTokens?: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  originator: string | null;
  threadSource: string | null;
  quotaUsedPct: number | null;
  quotaWindowMinutes: number | null;
  quotaResetsAt: string | null;
  planType: string | null;
};

/**
 * 以 (source, session_id) 覆寫。同一批重複送幾次，結果都一樣。
 *
 * 只在「新的累計值比較大」時才覆寫（WHERE total_tokens <= EXCLUDED.total_tokens）：
 * 多台電腦同步同一個 Codex 帳號時，某一台可能拿到還沒寫完的舊檔，
 * 讓數字往回跳比缺一筆更糟——那會讓趨勢圖出現不存在的下降。
 */
export async function upsertCliSessions(
  source: string,
  host: string | null,
  sessions: CliSessionInput[]
): Promise<{ written: number; error: string | null }> {
  if (sessions.length === 0) return { written: 0, error: null };
  const cols = 19;
  const values: unknown[] = [];
  const tuples: string[] = [];
  sessions.forEach((s, i) => {
    const base = i * cols;
    tuples.push(
      `(${Array.from({ length: cols }, (_, k) => `$${base + k + 1}`).join(", ")})`
    );
    values.push(
      source,
      s.sessionId,
      s.model,
      s.startedAt,
      s.lastEventAt,
      s.inputTokens,
      s.cachedInputTokens,
      s.cacheWriteTokens,
      s.cacheWrite1hTokens ?? 0,
      s.outputTokens,
      s.reasoningTokens,
      s.totalTokens,
      s.originator,
      s.threadSource,
      s.quotaUsedPct,
      s.quotaWindowMinutes,
      s.quotaResetsAt,
      s.planType,
      host
    );
  });

  try {
    const client = getPool();
    const { rowCount } = await client.query(
      `INSERT INTO costscale.cli_session_usage
         (source, session_id, model, started_at, last_event_at,
          input_tokens, cached_input_tokens, cache_write_tokens, cache_write_1h_tokens,
          output_tokens, reasoning_tokens, total_tokens,
          originator, thread_source,
          quota_used_pct, quota_window_minutes, quota_resets_at, plan_type, host)
       VALUES ${tuples.join(", ")}
       ON CONFLICT (source, session_id) DO UPDATE SET
         model = EXCLUDED.model,
         last_event_at = EXCLUDED.last_event_at,
         input_tokens = EXCLUDED.input_tokens,
         cached_input_tokens = EXCLUDED.cached_input_tokens,
         cache_write_tokens = EXCLUDED.cache_write_tokens,
         cache_write_1h_tokens = EXCLUDED.cache_write_1h_tokens,
         output_tokens = EXCLUDED.output_tokens,
         reasoning_tokens = EXCLUDED.reasoning_tokens,
         total_tokens = EXCLUDED.total_tokens,
         originator = EXCLUDED.originator,
         thread_source = EXCLUDED.thread_source,
         quota_used_pct = EXCLUDED.quota_used_pct,
         quota_window_minutes = EXCLUDED.quota_window_minutes,
         quota_resets_at = EXCLUDED.quota_resets_at,
         plan_type = EXCLUDED.plan_type,
         host = EXCLUDED.host,
         updated_at = now()
       WHERE costscale.cli_session_usage.total_tokens <= EXCLUDED.total_tokens`,
      values
    );
    return { written: rowCount ?? 0, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[db] upsertCliSessions failed:", msg);
    return { written: 0, error: msg };
  }
}

export type CliUsageBySource = {
  source: string;
  sessions: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  lastEventAt: Date | null;
  /** 供應商自己回報的訂閱額度用量，取最近一筆 session 的值。 */
  quotaUsedPct: number | null;
  quotaWindowMinutes: number | null;
  quotaResetsAt: Date | null;
  planType: string | null;
  hosts: string[];
};

export type CliSessionRow = {
  sessionId: string;
  model: string | null;
  originator: string | null;
  threadSource: string | null;
  totalTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  lastEventAt: Date;
};

export type CliUsageSummary = {
  bySource: CliUsageBySource[];
  recent: CliSessionRow[];
  totalTokens: number;
};

/**
 * 三個來源合起來的 token 總量（2026-08-29）。
 *
 * 起因：總覽的「總 Token」看起來一直沒有變。數字是對的，但它**只算經過閘道的量**——
 * 使用者自己開 Claude Code 與 Codex 在用的量根本不經過閘道，
 * 而那才是絕大部分。設計決定：總覽那格要放「我所有的使用量」。
 *
 * **三個來源的計法本來不一致，這裡先對齊再加。** 不對齊就相加是先前
 * 「總 Token · 訂閱制 CLI」那格的做法，結果是 claude-code 取 input＋output
 * （不含快取）、codex 取 session 檔的 total（含快取）——
 * 兩個標準相加，看起來像 codex 是 claude 的 280 倍，
 * 實際上扣掉快取是 8,262 萬對 4,350 萬，不到 2 倍。
 *
 * 對齊後每個來源都給兩個數：
 *   all      全部送進去的量，**含快取重讀**
 *   cached   其中屬於快取重讀的部分
 * 「實際新內容」就是 all − cached。兩個邊界都要給，只給一個一定會被誤讀。
 */
export type AllSourceTokens = {
  gateway: number;
  /** 閘道的量裡，走訂閱而且電腦也有回報的部分。已從下面兩項扣掉。 */
  gatewayViaCli: number;
  /** 沒經過閘道、直接在電腦上用的。 */
  claudeAll: number;
  /** 電腦回報的快取重讀，含經過閘道的那一份。 */
  claudeCached: number;
  codexAll: number;
  codexCached: number;
  /** 三個來源的總和，含快取重讀。同一批用量只算一次。 */
  all: number;
  /** 扣掉快取重讀之後的量。 */
  fresh: number;
  /** 快取重讀佔 all 的百分比，all 為 0 時是 0。 */
  cachedPct: number;
};

/** 電腦回報的用量裡，閘道也記過的 token，依來源分。 */
export type CliGatewayOverlap = { bySource: Record<string, number> };

/**
 * 找出被記兩次的用量（2026-12-24）。
 *
 * 軟體走訂閱時，訂閱橋接在電腦上執行 Claude Code 或 Codex：閘道記一筆，
 * 電腦的回報程式又從對話紀錄檔送來同一筆，直接相加會算兩次。
 * 兩邊沒有共同的編號，所以用「總 token、產出 token 完全相同，時間也對得上」認。
 * 時間前後各放寬 10 分鐘，是因為兩台機器的時鐘不同，紀錄檔的時間也比閘道晚一點。
 * 電腦沒有回報的（例如 Antigravity）不會對上，照樣只算在閘道。
 * 只問「有沒有」，不是一對一：10 分鐘內剛好有另一筆數字完全相同的，會多扣那一筆。實際資料裡沒有遇過。
 */
export async function getCliGatewayOverlap(from: Date, to: Date): Promise<CliGatewayOverlap> {
  try {
    const { rows } = await getPool().query(
      `WITH g AS MATERIALIZED (
         SELECT total_tokens, completion_tokens, "startTime" AS s, "endTime" AS e
           FROM "LiteLLM_SpendLogs"
          WHERE "startTime" >= $1 AND "startTime" < $2
            AND model_group LIKE 'sub-%' AND total_tokens > 0
       )
       SELECT c.source, SUM(c.total_tokens) AS tokens
         FROM costscale.cli_session_usage c
        WHERE c.last_event_at >= $3 AND c.last_event_at <= $4
          AND EXISTS (
            SELECT 1 FROM g
             WHERE g.total_tokens = c.total_tokens AND g.completion_tokens = c.output_tokens
               AND c.last_event_at AT TIME ZONE 'UTC'
                   BETWEEN g.s - interval '10 minutes' AND g.e + interval '10 minutes'
          )
        GROUP BY c.source`,
      [from.toISOString(), to.toISOString(), from, to]
    );
    return { bySource: Object.fromEntries(rows.map((r) => [String(r.source), Number(r.tokens) || 0])) };
  } catch (err) {
    console.warn("[db] getCliGatewayOverlap failed:", err instanceof Error ? err.message : err);
    return markLoadFailed({ bySource: {} });
  }
}

export function combineAllSourceTokens(
  gatewayTokens: number,
  cli: CliUsageSummary,
  overlap: CliGatewayOverlap
): AllSourceTokens {
  // **每一列只取自己的來源**。
  // 原本兩個錯，實測本月：
  //   1. Codex 取的是 cli.totalTokens——整張 cli_session_usage 的合計。但 9/7 起 Claude Code
  //      本機收集器也寫進這張表（source = claude-code-local），於是「Codex」顯示 276.61 億，
  //      其中 270.78 億其實是 Claude Code，真正的 Codex 只有 5.83 億。
  //   2. Claude Code 還在讀 OTel 遙測（50.87 億）。9/7 已量到遙測只收得到約四成，
  //      其他面板都換成本機收集器，只有這格漏改。
  //
  // 兩個來源的 total_tokens 都已經是「含快取的全部量」，不要再加（2026-09-18 資料庫逐筆驗證）：
  //   claude-code-local：total = input＋output＋cache_read＋cache_write（636／636 筆）
  //   codex-cli：        total = input＋output，而 input 本身含 cached（414／414 筆）
  const src = (name: string) => cli.bySource.find((s) => s.source === name);
  const claude = src("claude-code-local");
  const codex = src("codex-cli");
  const claudeTwice = overlap.bySource["claude-code-local"] ?? 0;
  const codexTwice = overlap.bySource["codex-cli"] ?? 0;
  const claudeAll = (claude?.totalTokens ?? 0) - claudeTwice;
  const claudeCached = claude?.cachedInputTokens ?? 0;
  const codexAll = (codex?.totalTokens ?? 0) - codexTwice;
  const codexCached = codex?.cachedInputTokens ?? 0;
  const all = gatewayTokens + claudeAll + codexAll;
  const cached = claudeCached + codexCached;
  const totals: AllSourceTokens = {
    gateway: gatewayTokens,
    gatewayViaCli: claudeTwice + codexTwice,
    claudeAll,
    claudeCached,
    codexAll,
    codexCached,
    all,
    fresh: all - cached,
    cachedPct: all > 0 ? (cached / all) * 100 : 0,
  };
  // gatewayTokens 是數字帶不了標記，閘道那份讀不到要呼叫端自己檢查。
  return isLoadFailed(cli) || isLoadFailed(overlap) ? markLoadFailed(totals) : totals;
}

const emptyCliUsage = (): CliUsageSummary => ({ bySource: [], recent: [], totalTokens: 0 });

/** 期間內有活動（last_event_at 落在範圍內）的 session。 */
export async function getCliUsageSummary(from: Date, to: Date): Promise<CliUsageSummary> {
  try {
    const client = getPool();
    const { rows } = await client.query(
      `SELECT source, session_id, model, originator, thread_source, host,
              input_tokens, cached_input_tokens, output_tokens,
              reasoning_tokens, total_tokens, last_event_at,
              quota_used_pct, quota_window_minutes, quota_resets_at, plan_type
         FROM costscale.cli_session_usage
        WHERE last_event_at >= $1 AND last_event_at <= $2
        ORDER BY last_event_at DESC`,
      [from, to]
    );

    const bySource = new Map<string, CliUsageBySource>();
    const recent: CliSessionRow[] = [];
    for (const r of rows) {
      const source = String(r.source);
      const lastEventAt = new Date(r.last_event_at as string);
      const cur =
        bySource.get(source) ??
        {
          source,
          sessions: 0,
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          lastEventAt: null as Date | null,
          quotaUsedPct: null as number | null,
          quotaWindowMinutes: null as number | null,
          quotaResetsAt: null as Date | null,
          planType: null as string | null,
          hosts: [] as string[],
        };
      cur.sessions += 1;
      cur.inputTokens += Number(r.input_tokens ?? 0);
      cur.cachedInputTokens += Number(r.cached_input_tokens ?? 0);
      cur.outputTokens += Number(r.output_tokens ?? 0);
      cur.reasoningTokens += Number(r.reasoning_tokens ?? 0);
      cur.totalTokens += Number(r.total_tokens ?? 0);
      // rows 已按 last_event_at DESC 排序，所以第一筆就是最新的那一筆額度回報。
      if (!cur.lastEventAt) {
        cur.lastEventAt = lastEventAt;
        cur.quotaUsedPct = r.quota_used_pct == null ? null : Number(r.quota_used_pct);
        cur.quotaWindowMinutes = r.quota_window_minutes == null ? null : Number(r.quota_window_minutes);
        cur.quotaResetsAt = r.quota_resets_at ? new Date(r.quota_resets_at as string) : null;
        cur.planType = r.plan_type ? String(r.plan_type) : null;
      }
      if (r.host && !cur.hosts.includes(String(r.host))) cur.hosts.push(String(r.host));
      bySource.set(source, cur);

      if (recent.length < 15) {
        recent.push({
          sessionId: String(r.session_id),
          model: r.model ? String(r.model) : null,
          originator: r.originator ? String(r.originator) : null,
          threadSource: r.thread_source ? String(r.thread_source) : null,
          totalTokens: Number(r.total_tokens ?? 0),
          outputTokens: Number(r.output_tokens ?? 0),
          cachedInputTokens: Number(r.cached_input_tokens ?? 0),
          lastEventAt,
        });
      }
    }

    const list = [...bySource.values()].sort((a, b) => b.totalTokens - a.totalTokens);
    return {
      bySource: list,
      recent,
      totalTokens: list.reduce((s, r) => s + r.totalTokens, 0),
    };
  } catch (err) {
    console.warn("[db] getCliUsageSummary failed:", err instanceof Error ? err.message : err);
    return markLoadFailed(emptyCliUsage());
  }
}
