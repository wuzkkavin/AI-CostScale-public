/** 額度：免費金鑰池、訂閱方案用量與建議。 */
import { isLoadFailed, markLoadFailed } from "@/lib/load-state";
import { getPool } from "./core";

/**
 * 超過一小時沒抓到就當舊資料（正常每 15 分鐘抓一次）。總覽與訂閱頁用同一條規則。
 * 橋接跑在家用主機上，關機時會停在舊值。
 */
const SUB_USAGE_STALE_MS = 60 * 60_000;
function subUsageAge(fetchedAt: Date, now: number): { ageMinutes: number; stale: boolean } {
  const age = now - fetchedAt.getTime();
  return { ageMinutes: Math.round(age / 60_000), stale: age > SUB_USAGE_STALE_MS };
}

export type SubUsageRow = {
  provider: string;
  windowLabel: string;
  usedPercent: number;
  remainingPercent: number;
  resetAt: Date | null;
  plan: string | null;
  limitReached: boolean;
  fetchedAt: Date;
  /** 距離最後一次抓取的分鐘數。判斷放在資料層，避免在 render 裡讀時鐘。 */
  ageMinutes: number;
  /** 見 subUsageAge。 */
  stale: boolean;
  /**
   * 燃燒速率（D-3）：本重置週期內，每天用掉幾個百分點。
   * null 代表算不出來——週期內的點不足兩個、或時間跨度不到兩小時。
   * 算不出來就是 null，不要補 0：「速率為零」與「不知道」是兩回事。
   */
  burnPerDay: number | null;
  /**
   * 照目前速率推到 reset_at 時的預估已用百分比（上限 100）。
   * 只有 burnPerDay 與 resetAt 都有值才算得出來。
   */
  projectedAtReset: number | null;
};

/**
 * 訂閱的剩餘額度。由 scripts/fetch-sub-usage.py 定時寫入。
 *
 * 這裡不即時打橋接：那會讓總覽的載入時間綁在家機開不開機上。
 * 讀資料庫拿到的是「最後一次抓到的值」，所以 fetchedAt 一定要一起回傳，
 * 介面才能標示它有多舊——顯示一個過期的百分比而不說它過期，比不顯示更糟。
 */
/**
 * 從歷史軌跡算各視窗的燃燒速率。
 *
 * 只用**同一個重置週期內**的點：視窗重置時 used 會驟降，跨界算會得到負速率。
 * 週期邊界不用 reset_at 對比（上游回報的 reset_at 本身會隨時間微調），
 * 而是從最新往回走，遇到 used 比後一筆高出 5 個百分點就當成上一個週期，停下。
 * 斜率用最簡單的首尾差除以時距——15 分鐘一抓的等距資料，最小平方法是多餘的。
 */
async function subUsageBurnRates(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  try {
    const client = getPool();
    const { rows } = await client.query(
      `SELECT provider, window_label, used_percent, fetched_at
         FROM costscale.sub_usage_history
        WHERE fetched_at > now() - interval '24 hours'
        ORDER BY provider, window_label, fetched_at DESC`
    );
    const byKey = new Map<string, { used: number; at: number }[]>();
    for (const r of rows) {
      const key = `${r.provider}|${r.window_label}`;
      (byKey.get(key) ?? byKey.set(key, []).get(key)!).push({
        used: Number(r.used_percent),
        at: new Date(r.fetched_at).getTime(),
      });
    }
    for (const [key, pts] of byKey) {
      // pts 是新到舊。從最新往回收集同週期的點。
      const cycle: { used: number; at: number }[] = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        if (pts[i].used > pts[i - 1].used + 5) break; // 往回走遇到更高的 used＝上個週期
        cycle.push(pts[i]);
      }
      const first = cycle[cycle.length - 1];
      const last = cycle[0];
      const spanHours = (last.at - first.at) / 3_600_000;
      if (cycle.length < 2 || spanHours < 2) continue; // 點太少或跨度太短，斜率是噪音
      out.set(key, ((last.used - first.used) / spanHours) * 24);
    }
  } catch (err) {
    console.warn("[db] subUsageBurnRates failed:", err instanceof Error ? err.message : err);
    markLoadFailed(out);
  }
  return out;
}

export async function listSubUsage(): Promise<SubUsageRow[]> {
  const now = Date.now();
  try {
    const client = getPool();
    const [{ rows }, burn] = await Promise.all([
      client.query(
        `SELECT provider, window_label, used_percent, remaining_percent,
                reset_at, plan, limit_reached, fetched_at
           FROM costscale.sub_usage
          ORDER BY provider, window_label`
      ),
      subUsageBurnRates(),
    ]);
    const list: SubUsageRow[] = rows.map((r) => ({
      provider: r.provider,
      windowLabel: r.window_label,
      usedPercent: Number(r.used_percent),
      remainingPercent: Number(r.remaining_percent),
      resetAt: r.reset_at ? new Date(r.reset_at) : null,
      plan: r.plan,
      limitReached: r.limit_reached,
      fetchedAt: new Date(r.fetched_at),
      ...subUsageAge(new Date(r.fetched_at), now),
      ...(() => {
        const rate = burn.get(`${r.provider}|${r.window_label}`) ?? null;
        const resetMs = r.reset_at ? new Date(r.reset_at).getTime() : null;
        let projected: number | null = null;
        if (rate !== null && resetMs !== null && resetMs > now) {
          const daysLeft = (resetMs - now) / 86_400_000;
          projected = Math.min(100, Number(r.used_percent) + Math.max(0, rate) * daysLeft);
        }
        return { burnPerDay: rate, projectedAtReset: projected };
      })(),
    }));
    return isLoadFailed(burn) ? markLoadFailed(list) : list;
  } catch (err) {
    console.warn("[db] listSubUsage failed, degrading to empty list:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
}

// ── 免費額度計數（金鑰池）──────────────────────────────────────────

export type QuotaPoolRow = {
  id: number;
  model_name: string;
  provider: string;
  key_count: number;
  limit_rpd: number | null;
  limit_tpd: number | null;
  source: "default" | "user";
  enabled: boolean;
  note: string | null;
};

export type QuotaPoolStatus = QuotaPoolRow & {
  /** 今日經閘道**成功**的請求數。失敗的另計於 failedRequests。 */
  usedRequests: number;
  /**
   * 今日失敗的請求數（2026-08-27）。
   * 不併進 usedRequests：免費層的上限算的是「打到供應商的次數」，
   * 而失敗的多數是閘道自己擋掉的、根本沒送出去。
   * 但也不能不顯示——不顯示的話「今天只用了 3 次」會讓人以為一切正常，
   * 實際上可能有幾十次打不出去。
   */
  failedRequests: number;
  /** 今日經閘道的 token 數。 */
  usedTokens: number;
  /** 整池的每日上限＝每把上限 × 把數。未設定上限時為 null。 */
  poolLimitRpd: number | null;
  poolLimitTpd: number | null;
  /** 已用百分比。上限未設定時為 null，介面要顯示「未設定」而不是 0%。 */
  pctRequests: number | null;
  pctTokens: number | null;
  /**
   * 把數的來源（2026-09-12）。gateway＝由閘道設定檔實際掛的金鑰數算出來；
   * manual＝設定檔讀不到，暫用 quota_pools.key_count 的手填值。見 lib/keys.ts 的 applyActualKeyCounts。
   */
  keyCountSource: "gateway" | "manual";
};

/**
 * 金鑰池的今日用量。
 *
 * 兩個必須講清楚的限制：
 * 1. 只計「經本閘道」消耗的量。同一把金鑰若被閘道以外的地方用掉，這裡看不到，
 *    所以這是估算的下限，不是供應商端的實際剩餘。
 * 2. 日界線用的是 Asia/Taipei 的當日，與供應商的額度重設時點不一定一致
 *    （Google AI Studio 是太平洋時間午夜）。跨重設時點時數字會對不上。
 * 兩點都必須顯示在介面上，不能只寫在這裡。
 */
export async function listQuotaPools(): Promise<QuotaPoolStatus[]> {
  try {
    const client = getPool();
    const { rows } = await client.query(
      `SELECT p.id, p.model_name, p.provider, p.key_count,
              p.limit_rpd, p.limit_tpd, p.source, p.enabled, p.note,
              COALESCE(u.calls, 0)::int     AS used_requests,
              COALESCE(u.failed, 0)::int    AS failed_requests,
              COALESCE(u.tokens, 0)::bigint AS used_tokens
         FROM costscale.quota_pools p
         LEFT JOIN (
           -- 只算成功的請求（2026-08-27）。免費層的上限是「打到供應商的次數」，
           -- 而失敗的請求裡絕大多數根本沒有送到供應商就被閘道自己擋掉了
           -- （實查 236 筆失敗，BadRequest 121、TypeError 13、ProxyException 15、
           -- KeyNotFound 5、Auth 5 都是閘道端產生的）。把它們算進去等於高估消耗。
           -- 但也不能假裝失敗不存在——失敗數另外撈出來顯示在旁邊。
           SELECT model_group,
                  COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'failure') AS calls,
                  COUNT(*) FILTER (WHERE status = 'failure')                AS failed,
                  COALESCE(SUM(total_tokens), 0)  AS tokens
             FROM "LiteLLM_SpendLogs"
            WHERE "startTime" >= date_trunc('day', now() AT TIME ZONE 'Asia/Taipei')
                                 AT TIME ZONE 'Asia/Taipei'
            GROUP BY model_group
         ) u ON u.model_group = p.model_name
        ORDER BY p.id`
    );
    return rows.map((r) => {
      const keyCount = Number(r.key_count) || 1;
      const limitRpd = r.limit_rpd == null ? null : Number(r.limit_rpd);
      const limitTpd = r.limit_tpd == null ? null : Number(r.limit_tpd);
      const poolLimitRpd = limitRpd == null ? null : limitRpd * keyCount;
      const poolLimitTpd = limitTpd == null ? null : limitTpd * keyCount;
      const usedRequests = Number(r.used_requests) || 0;
      const failedRequests = Number(r.failed_requests) || 0;
      const usedTokens = Number(r.used_tokens) || 0;
      return {
        id: r.id,
        model_name: r.model_name,
        provider: r.provider,
        key_count: keyCount,
        keyCountSource: "manual" as const,
        limit_rpd: limitRpd,
        limit_tpd: limitTpd,
        source: r.source,
        enabled: r.enabled,
        note: r.note,
        usedRequests,
        failedRequests,
        usedTokens,
        poolLimitRpd,
        poolLimitTpd,
        pctRequests: poolLimitRpd ? (usedRequests / poolLimitRpd) * 100 : null,
        pctTokens: poolLimitTpd ? (usedTokens / poolLimitTpd) * 100 : null,
      };
    });
  } catch (err) {
    console.warn("[db] listQuotaPools failed:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
}

/** 建立一個免費額度項目。使用者自己填的，所以 source 直接是 user。 */
export async function createQuotaPool(input: {
  modelName: string;
  provider: string;
  keyCount: number;
  limitRpd: number | null;
  limitTpd: number | null;
}): Promise<"ok" | "exists" | "failed"> {
  try {
    const { rowCount } = await getPool().query(
      `INSERT INTO costscale.quota_pools (model_name, provider, key_count, limit_rpd, limit_tpd, source)
       VALUES ($1, $2, $3, $4, $5, 'user')
       ON CONFLICT (model_name) DO NOTHING
       RETURNING id`,
      // 這一欄最少是 1（資料表的限制）；畫面上的把數是現算的，還沒填金鑰時會顯示 0 把，不看這裡
      [input.modelName, input.provider, Math.max(1, input.keyCount), input.limitRpd, input.limitTpd]
    );
    return rowCount ? "ok" : "exists";
  } catch (err) {
    console.warn("[db] createQuotaPool failed:", err instanceof Error ? err.message : err);
    return "failed";
  }
}

export async function patchQuotaPool(
  id: number,
  patch: {
    keyCount?: number;
    limitRpd?: number | null;
    limitTpd?: number | null;
    enabled?: boolean;
    note?: string | null;
  }
): Promise<QuotaPoolRow | null> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  const push = (col: string, val: unknown) => {
    vals.push(val);
    sets.push(`${col} = $${vals.length}`);
  };
  if (patch.keyCount !== undefined) push("key_count", patch.keyCount);
  if (patch.limitRpd !== undefined) push("limit_rpd", patch.limitRpd);
  if (patch.limitTpd !== undefined) push("limit_tpd", patch.limitTpd);
  if (patch.enabled !== undefined) push("enabled", patch.enabled);
  if (patch.note !== undefined) push("note", patch.note);
  if (!sets.length) return null;
  // 使用者一旦動過，就不再是未經確認的預設值。
  sets.push("source = 'user'", "updated_at = now()");

  vals.push(id);
  try {
    const client = getPool();
    const { rows } = await client.query(
      `UPDATE costscale.quota_pools SET ${sets.join(", ")} WHERE id = $${vals.length}
       RETURNING id, model_name, provider, key_count, limit_rpd, limit_tpd::float8 AS limit_tpd,
                 source, enabled, note`,
      vals
    );
    return (rows[0] as QuotaPoolRow) ?? null;
  } catch (err) {
    console.warn("[db] patchQuotaPool failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * 訂閱額度使用率（過去 30 天）（2026-10-21）。
 *
 * 週期怎麼切：上游回報的 reset_at 會漂移（用量是 0 時，它每次都是「現在 + 一個視窗」），
 * 直接依 reset_at 分組會把一個週期拆成幾十個。所以改成依抓取時間排序，
 * reset_at 跟上一筆一樣就一定是同一個週期（重置後上游偶爾還回報舊值、Claude 週視窗的 used 也會在同週期內起伏，實測都出現過）；
 * reset_at 變了，而且「上一筆的 reset_at 已經過了」或「used 比上一筆低 5 個百分點以上（提前重置）」，才換下一個週期；
 * 一個週期的結束時間取它最後一筆的 reset_at；
 * 「本週目前」只能是最後一個週期，被新週期取代的舊週期（提前重置）一律算已結束。
 * 只讀不寫，查詢失敗時 error 有值、rows 是空的，不能讀成「沒有使用資料」。
 */
export type SubQuotaRow = {
  provider: string;
  windowLabel: string;
  plan: string | null;
  /** 已結束週期的峰值平均／最高；沒有已結束週期時是 null */
  avgPeak: number | null;
  maxPeak: number | null;
  endedCycles: number;
  /** 已結束週期中峰值 >= 100 的個數 */
  fullCycles: number;
  /** 本週（尚未結束）最後一次收到的 used，與總覽同一格資料；沒有進行中的週期是 null */
  currentUsed: number | null;
  /** 本週到過的最高 used。供應商會在週期中途提前歸零而重置時間不變，那時它會比 currentUsed 高 */
  currentPeak: number | null;
  /** 本週中途掉下來（比先前最高低 5 個百分點以上）之後的最低 used；沒掉過是 null */
  currentDropTo: number | null;
  currentResetAt: Date | null;
  /** 最後一次收到的重置時間。已經過了就代表手上是上一個週期的舊數字；沒有進行中的週期時，上面那一欄是 null，這裡仍有值 */
  resetAt: Date | null;
  /** 最後一次收到數字的時間與它有多舊。stale 的規則與總覽相同，見 subUsageAge */
  fetchedAt: Date;
  ageMinutes: number;
  stale: boolean;
  /** 對應的 5 小時視窗；對不上是 null。fiveHourFull 是過去 30 天峰值 >= 100 的週期數 */
  fiveHourLabel: string | null;
  fiveHourFull: number | null;
  recommendation: SubQuotaRecommendation;
};

export type SubQuotaRecommendation =
  | "insufficient"
  | "never-used"
  | "hit-limit"
  | "downgrade"
  | "moderate"
  | "five-hour-only";

export type SubQuotaStatus = {
  rows: SubQuotaRow[];
  /** 查詢失敗。失敗時 rows 是空的，**不能**讀成「沒有訂閱使用資料」。 */
  error: string | null;
};

/**
 * 本週要看的是最高到過多少，不是現在的數字：這週已經用滿、供應商中途歸零之後現在只有兩成，
 * 看現在的數字會說「用太少，可以降級」，但降級之後下次一樣會不夠用。
 */
export function recommendSubQuota(input: {
  endedCycles: number;
  avgPeak: number | null;
  maxPeak: number | null;
  currentPeak: number | null;
}): SubQuotaRecommendation {
  const { endedCycles, avgPeak, maxPeak, currentPeak } = input;
  if (endedCycles < 2) return "insufficient";
  if ((maxPeak ?? 0) >= 100 || (currentPeak ?? 0) >= 100) return "hit-limit";
  if ((avgPeak ?? 0) === 0 && (maxPeak ?? 0) === 0) return "never-used";
  if ((avgPeak ?? 0) < 30 && (maxPeak ?? 0) < 50) return "downgrade";
  return "moderate";
}

export async function getSubQuotaUsage(): Promise<SubQuotaStatus> {
  const now = Date.now();
  const received = (r: { reset_at: string | Date | null; fetched_at: string | Date }) => ({
    resetAt: r.reset_at ? new Date(r.reset_at) : null,
    fetchedAt: new Date(r.fetched_at),
    ...subUsageAge(new Date(r.fetched_at), now),
  });
  try {
    const { rows } = await getPool().query(
      `WITH h AS (
         SELECT provider, window_label, used_percent::float8 AS u, reset_at, fetched_at,
                lag(reset_at)     OVER w AS prev_reset,
                lag(used_percent) OVER w AS prev_used
           FROM costscale.sub_usage_history
          WHERE fetched_at >= now() - interval '30 days'
         WINDOW w AS (PARTITION BY provider, window_label ORDER BY fetched_at)
       ), brk AS (
         SELECT *,
                CASE WHEN prev_used IS NULL THEN 0
                     WHEN reset_at IS NOT DISTINCT FROM prev_reset THEN 0
                     WHEN (prev_reset IS NOT NULL AND prev_reset <= fetched_at) OR u < prev_used - 5 THEN 1
                     ELSE 0 END AS b
           FROM h
       ), cyc AS (
         SELECT *, SUM(b) OVER (PARTITION BY provider, window_label ORDER BY fetched_at) AS cid
           FROM brk
       ), run AS (
         SELECT *, MAX(u) OVER (PARTITION BY provider, window_label, cid ORDER BY fetched_at) AS top
           FROM cyc
       ), cycles AS (
         SELECT provider, window_label, cid, MAX(u) AS peak,
                MIN(u) FILTER (WHERE u < top - 5) AS drop_to,
                (array_agg(reset_at ORDER BY fetched_at DESC))[1] AS end_at
           FROM run
          GROUP BY provider, window_label, cid
       ), cycles2 AS (
         -- 只有最後一個週期可能是「本週目前」；被新週期取代的（提前重置）一律已結束，
         -- 即使它最後一筆的 reset_at 還在未來
         SELECT *,
                (cid < MAX(cid) OVER (PARTITION BY provider, window_label)
                 OR COALESCE(end_at <= now(), false)) AS ended,
                (cid = MAX(cid) OVER (PARTITION BY provider, window_label)
                 AND COALESCE(end_at > now(), false)) AS is_cur
           FROM cycles
       )
       SELECT c.provider, c.window_label, s.window_seconds, s.plan, s.reset_at, s.fetched_at,
              s.used_percent::float8 AS last_used,
              COUNT(*) FILTER (WHERE c.ended)::int AS ended_n,
              AVG(c.peak) FILTER (WHERE c.ended)::float8 AS avg_peak,
              MAX(c.peak) FILTER (WHERE c.ended)::float8 AS max_peak,
              COUNT(*) FILTER (WHERE c.ended AND c.peak >= 100)::int AS full_ended,
              COUNT(*) FILTER (WHERE c.peak >= 100)::int AS full_all,
              MAX(c.peak) FILTER (WHERE c.is_cur)::float8 AS cur_peak,
              MIN(c.drop_to) FILTER (WHERE c.is_cur)::float8 AS cur_drop,
              MAX(c.end_at) FILTER (WHERE c.is_cur) AS cur_reset
         FROM cycles2 c
         JOIN costscale.sub_usage s
           ON s.provider = c.provider AND s.window_label = c.window_label
        WHERE s.window_seconds IN (18000, 604800)
        GROUP BY c.provider, c.window_label, s.window_seconds, s.plan, s.reset_at, s.fetched_at, s.used_percent
        ORDER BY c.provider, c.window_label`
    );
    const weekly = rows.filter((r) => Number(r.window_seconds) === 604800);
    const fiveH = rows.filter((r) => Number(r.window_seconds) === 18000);
    // 5 小時視窗對應同名前綴：「Gemini Weekly」對「Gemini 5h」，「Weekly」對「5h」
    const prefixOf = (label: string, suffix: RegExp) => label.replace(suffix, "").trim();
    const used = new Set<string>();
    const out: SubQuotaRow[] = [];
    for (const w of weekly) {
      const prefix = prefixOf(w.window_label, /weekly$/i);
      const match = fiveH.find(
        (f) => f.provider === w.provider && prefixOf(f.window_label, /5h$/i) === prefix
      );
      if (match) used.add(`${match.provider}|${match.window_label}`);
      const endedCycles = Number(w.ended_n);
      const avgPeak = w.avg_peak === null ? null : Number(w.avg_peak);
      const maxPeak = w.max_peak === null ? null : Number(w.max_peak);
      const currentPeak = w.cur_peak === null ? null : Number(w.cur_peak);
      out.push({
        provider: w.provider,
        windowLabel: w.window_label,
        plan: w.plan || null,
        avgPeak,
        maxPeak,
        endedCycles,
        fullCycles: Number(w.full_ended),
        currentUsed: currentPeak === null ? null : Number(w.last_used),
        currentPeak,
        currentDropTo: w.cur_drop === null ? null : Number(w.cur_drop),
        currentResetAt: w.cur_reset ? new Date(w.cur_reset) : null,
        ...received(w),
        fiveHourLabel: match ? match.window_label : null,
        fiveHourFull: match ? Number(match.full_all) : null,
        recommendation: recommendSubQuota({ endedCycles, avgPeak, maxPeak, currentPeak }),
      });
    }
    // 對不上週視窗的 5 小時視窗不硬配，單獨列
    for (const f of fiveH) {
      if (used.has(`${f.provider}|${f.window_label}`)) continue;
      out.push({
        provider: f.provider,
        windowLabel: f.window_label,
        plan: f.plan || null,
        avgPeak: null,
        maxPeak: null,
        endedCycles: 0,
        fullCycles: 0,
        currentUsed: null,
        currentPeak: null,
        currentDropTo: null,
        currentResetAt: null,
        ...received(f),
        fiveHourLabel: f.window_label,
        fiveHourFull: Number(f.full_all),
        recommendation: "five-hour-only",
      });
    }
    return { rows: out, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[db] getSubQuotaUsage failed:", message);
    return markLoadFailed({ rows: [], error: message });
  }
}
