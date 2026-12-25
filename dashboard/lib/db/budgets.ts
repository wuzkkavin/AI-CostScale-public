/** 預算、告警、花費突增與到期提醒。 */
import { anyLoadFailed, isLoadFailed, markLoadFailed } from "@/lib/load-state";
import { taipeiDay } from "@/lib/range";
import { spendOfApp } from "@/lib/usage-keys";
import { APP_VKEYS_SQL, getPool, MAIL_CLAIM_TIMEOUT } from "./core";
import { getSettings } from "./settings";
import { listApps } from "./apps";
import { getUsageSummary } from "./usage";
import { getGcpUsage, MONITORED_VERTEX_API_BASE } from "./billing";
import { payableFee } from "./subscriptions";

// ── Phase 4：預算與告警 ──────────────────────────────────────────────

export type BudgetRow = {
  id: number;
  scope: "global" | "app";
  app_id: number | null;
  app_name: string | null;
  label: string | null;
  monthly_limit: number;
  /** 第一段：接近上限。 */
  warn_pct: number;
  /** 第二段：嚴重。必須大於 warn_pct，由資料表約束保證。 */
  critical_pct: number;
  /** 只影響「用哪個數字判定」，不影響要不要算——兩種花費一律都會算出來。 */
  include_gcp: boolean;
  enabled: boolean;
};

/**
 * 一筆預算加上本期實際花費後的判定結果。
 *
 * 兩種花費**一律都算出來**，`include_gcp` 只決定哪一個拿去判定。
 * 初版只算一種，結果是設定完就看不到另一個數字，等於逼使用者為了「換個角度看」
 * 而多開一筆預算——那是把檢視需求誤當成設定需求。
 */
export type BudgetStatus = BudgetRow & {
  /** 經閘道的花費，逐筆精確。 */
  spendGateway: number;
  /** Vertex 直連的估算花費＝專案總量扣掉經閘道的部分。單一軟體範圍恆為 0，見 gcpAttributable。 */
  spendGcp: number;
  /** 拿來判定的金額：include_gcp 為真時是兩者相加，否則只有閘道那份。 */
  spend: number;
  /** 已用百分比，limit 為 0 時回 0 而不是 Infinity。 */
  pct: number;
  /** 若改用另一種基準會是幾 %，供介面並列顯示。 */
  pctAlt: number;
  level: BudgetLevel;
  /**
   * 這筆預算的花費是否可能涵蓋 Vertex 直連用量。
   * 全域預算可以（直連總額抓得到）；單一軟體不行——GCP 那份目前只到模型層級，
   * 分不出是哪個軟體，硬加會重複計算或算到別人頭上。帳單標籤接上後再放開。
   */
  gcpAttributable: boolean;
  /** 這筆預算讀不到的資料來源（白話名稱）。全部讀得到時沒有這個欄位。 */
  unread?: string[];
  /** 讀不到的來源會影響判定：level 與 pct 不能當真，不可拿來寄信或寫告警紀錄。 */
  uncertain?: true;
  /** spend 只含讀得到的部分，是真正的下限：光這樣就已達門檻，實際只會更高。 */
  atLeast?: true;
};

export type BudgetLevel = "ok" | "warn" | "critical" | "over";

export async function listBudgets(): Promise<BudgetRow[]> {
  try {
    const client = getPool();
    const { rows } = await client.query(
      `SELECT b.id, b.scope, b.app_id, a.name AS app_name, b.label,
              b.monthly_limit::float8 AS monthly_limit,
              b.warn_pct, b.critical_pct, b.include_gcp, b.enabled
         FROM costscale.budgets b
         LEFT JOIN costscale.apps a ON a.id = b.app_id
        ORDER BY b.scope DESC, a.name NULLS FIRST`
    );
    return rows as BudgetRow[];
  } catch (err) {
    console.warn("[db] listBudgets failed:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
}

/** 已寫入，但讀不回清單，拿不到完整那一列。 */
export type SavedUnread = { id: number; unread: true };

export async function createBudget(input: {
  scope: "global" | "app";
  appId?: number | null;
  label?: string | null;
  monthlyLimit: number;
  warnPct: number;
  criticalPct: number;
  includeGcp?: boolean;
}): Promise<BudgetRow | SavedUnread | null> {
  try {
    const client = getPool();
    const { rows } = await client.query(
      `INSERT INTO costscale.budgets
         (scope, app_id, label, monthly_limit, warn_pct, critical_pct, include_gcp)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        input.scope,
        input.scope === "app" ? (input.appId ?? null) : null,
        input.label ?? null,
        input.monthlyLimit,
        input.warnPct,
        input.criticalPct,
        input.includeGcp ?? true,
      ]
    );
    const id = rows[0]?.id as number | undefined;
    if (!id) return null;
    return await readSaved(id);
  } catch (err) {
    console.warn("[db] createBudget failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function patchBudget(
  id: number,
  patch: {
    label?: string | null;
    monthlyLimit?: number;
    warnPct?: number;
    criticalPct?: number;
    includeGcp?: boolean;
    enabled?: boolean;
  }
): Promise<BudgetRow | SavedUnread | null> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  const push = (col: string, val: unknown) => {
    vals.push(val);
    sets.push(`${col} = $${vals.length}`);
  };
  if (patch.label !== undefined) push("label", patch.label);
  if (patch.monthlyLimit !== undefined) push("monthly_limit", patch.monthlyLimit);
  if (patch.warnPct !== undefined) push("warn_pct", patch.warnPct);
  if (patch.criticalPct !== undefined) push("critical_pct", patch.criticalPct);
  if (patch.includeGcp !== undefined) push("include_gcp", patch.includeGcp);
  if (patch.enabled !== undefined) push("enabled", patch.enabled);
  if (!sets.length) return null;
  sets.push("updated_at = now()");

  vals.push(id);
  try {
    const client = getPool();
    const { rowCount } = await client.query(
      `UPDATE costscale.budgets SET ${sets.join(", ")} WHERE id = $${vals.length}`,
      vals
    );
    if (!rowCount) return null;
    return await readSaved(id);
  } catch (err) {
    console.warn("[db] patchBudget failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

async function readSaved(id: number): Promise<BudgetRow | SavedUnread | null> {
  const list = await listBudgets();
  if (isLoadFailed(list)) return { id, unread: true };
  return list.find((b) => b.id === id) ?? null;
}

export async function deleteBudget(id: number): Promise<boolean> {
  try {
    const client = getPool();
    await client.query(`DELETE FROM costscale.budgets WHERE id = $1`, [id]);
    return true;
  } catch (err) {
    console.warn("[db] deleteBudget failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * 閘道自己打掉的 Vertex 花費（LiteLLM 牌價，USD）。
 *
 * 用途是把它從 gcp_usage 的專案總量裡扣掉，才得到真正的「直連」。
 * 2026-08-25 之前預算把兩者直接相加，經閘道的 Vertex 被算了兩次。
 */

async function gatewayVertexSpend(from: Date, to: Date): Promise<number | null> {
  try {
    const client = getPool();
    const { rows } = await client.query(
      `SELECT COALESCE(SUM(spend), 0)::float8 AS usd
         FROM "LiteLLM_SpendLogs"
        WHERE custom_llm_provider = 'vertex_ai'
          AND api_base LIKE $3
          AND "startTime" >= $1 AND "startTime" < $2`,
      [from.toISOString(), to.toISOString(), MONITORED_VERTEX_API_BASE]
    );
    return Number(rows[0]?.usd) || 0;
  } catch (err) {
    // 不能當 0：少扣這一筆，直連的估算會偏高。呼叫端會改成不計直連，並把結果標成讀取失敗。
    console.warn("[db] gatewayVertexSpend failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function evaluateBudgets(from: Date, to: Date): Promise<BudgetStatus[]> {
  const [budgets, summary, apps, gcp, gwVertex] = await Promise.all([
    listBudgets(),
    getUsageSummary(from, to),
    listApps(),
    getGcpUsage(from, to),
    gatewayVertexSpend(from, to),
  ]);
  // 沒有任何預算時的空清單是真的沒有，只有預算本身讀不到才算失敗。
  if (!budgets.length) return isLoadFailed(budgets) ? markLoadFailed([]) : [];

  const spendByVkey = new Map(summary.byApiKey.map((r) => [r.apiKey, r.spend]));
  const appById = new Map(apps.map((a) => [a.id, a]));

  const gatewayUnread = isLoadFailed(summary) ? ["經本系統轉送的花費"] : [];
  const appsUnread = isLoadFailed(apps) ? ["軟體清單"] : [];
  const gcpUnread = [
    ...(isLoadFailed(gcp) ? ["Google 雲端用量"] : []),
    ...(gwVertex === null ? ["經本系統轉送的 Google 花費"] : []),
  ];

  const statuses: BudgetStatus[] = budgets.map((b) => {
    const gcpAttributable = b.scope === "global";
    const unread = [...gatewayUnread, ...(gcpAttributable ? gcpUnread : appsUnread)];
    const gcpMissing = gcpAttributable && gcpUnread.length > 0;
    let spendGateway: number;
    if (b.scope === "global") {
      spendGateway = summary.totalSpend;
    } else {
      spendGateway = spendOfApp(spendByVkey, b.app_id != null ? appById.get(b.app_id) : undefined);
    }
    // gcp.totalEstCost 是 Vertex 專案總量，**含經閘道的那一部分**。
    // 直接跟 spendGateway 相加會把經閘道的 Vertex 算兩次，所以先扣掉。
    // 夾在 0 以上：產圖按張計價，Cloud Monitoring 的 token 估算看不到，
    // 所以閘道記到的金額有可能反而比估算高，那時直連就是 0 不是負數。
    // 總量或扣除額任一個讀不到就算不出直連，記 0：沒扣的總量會把經閘道的算兩次，不是下限。
    const spendGcp =
      gcpAttributable && !gcpMissing ? Math.max(0, gcp.totalEstCost - (gwVertex ?? 0)) : 0;

    const spend = b.include_gcp ? spendGateway + spendGcp : spendGateway;
    const spendAlt = b.include_gcp ? spendGateway : spendGateway + spendGcp;

    const limit = Number(b.monthly_limit) || 0;
    const ratio = (v: number) => (limit > 0 ? (v / limit) * 100 : 0);
    const pct = ratio(spend);

    const level: BudgetLevel =
      pct >= 100
        ? "over"
        : pct >= b.critical_pct
          ? "critical"
          : pct >= b.warn_pct
            ? "warn"
            : "ok";

    // 轉送的花費（單一軟體還要軟體清單）讀不到，就沒有可靠的已知金額。
    // 只缺 Google 雲端時，轉送的花費是真正的下限：已達門檻就照常通知，未達才不確定。
    // 不併計 Google 雲端的全域預算只看轉送的花費，雲端那份讀不到不影響判定。
    const baseUnread = gatewayUnread.length > 0 || (!gcpAttributable && appsUnread.length > 0);
    const atLeast = !baseUnread && gcpMissing && b.include_gcp && level !== "ok";
    const uncertain = baseUnread || (gcpMissing && b.include_gcp && !atLeast);

    return {
      ...b, spendGateway, spendGcp, spend, pct, pctAlt: ratio(spendAlt), level, gcpAttributable,
      ...(unread.length ? { unread } : {}),
      ...(uncertain ? { uncertain } : {}),
      ...(atLeast ? { atLeast } : {}),
    };
  });
  return gwVertex === null || anyLoadFailed(summary, apps, gcp) ? markLoadFailed(statuses) : statuses;
}

export type BudgetAlertRow = {
  id: number;
  budget_id: number;
  scope: string;
  app_name: string | null;
  label: string | null;
  period: string;
  level: "warn" | "critical" | "over";
  spend_usd: number;
  limit_usd: number;
  pct: number;
  fired_at: Date;
  emailed_at: Date | null;
  email_error: string | null;
};

export async function listRecentAlerts(limit = 20): Promise<BudgetAlertRow[]> {
  try {
    const client = getPool();
    const { rows } = await client.query(
      `SELECT al.id, al.budget_id, b.scope, a.name AS app_name, b.label,
              to_char(al.period, 'YYYY-MM') AS period, al.level,
              al.spend_usd::float8 AS spend_usd,
              al.limit_usd::float8 AS limit_usd,
              al.pct::float8       AS pct,
              al.fired_at, al.emailed_at, al.email_error
         FROM costscale.budget_alerts al
         JOIN costscale.budgets b ON b.id = al.budget_id
         LEFT JOIN costscale.apps a ON a.id = b.app_id
        ORDER BY al.fired_at DESC
        LIMIT $1`,
      [limit]
    );
    return rows as BudgetAlertRow[];
  } catch (err) {
    console.warn("[db] listRecentAlerts failed:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
}

/**
 * 記錄一筆告警，同時占住寄信的位置。靠 (budget_id, period, level) 的唯一索引做去重，
 * 所以同一筆預算同一個月的同一個等級只有一列——這就是「不重複寄信」
 * 的實作方式，不另外維護狀態。
 *
 * retry 為真時，上次寄失敗的（email_error 有值）或占位逾時的可以重新占位再寄一次。
 * 沒有設定寄信的安裝傳 false：每個等級只記一次，不會每小時都算成新的一筆。
 *
 * 回傳值刻意區分三種結果。初版把「已經發過」與「寫入失敗」都回 null，
 * 結果是 pct 欄位溢位時整筆告警被無聲吞掉，看起來就像本月已經發過
 * （2026-08-20 實測踩到）。告警機制最不能有的就是這種靜默失敗。
 */
export type RecordAlertResult =
  | { status: "created"; id: number }
  | { status: "duplicate" }
  | { status: "error"; message: string };

export async function recordAlert(input: {
  budgetId: number;
  period: string;
  level: "warn" | "critical" | "over";
  spend: number;
  limit: number;
  pct: number;
  retry?: boolean;
}): Promise<RecordAlertResult> {
  try {
    const client = getPool();
    const { rows } = await client.query(
      `INSERT INTO costscale.budget_alerts (budget_id, period, level, spend_usd, limit_usd, pct)
       VALUES ($1, $2::date, $3, $4, $5, $6)
       ON CONFLICT (budget_id, period, level) DO UPDATE
          SET spend_usd = EXCLUDED.spend_usd, limit_usd = EXCLUDED.limit_usd, pct = EXCLUDED.pct,
              fired_at = now(), email_error = NULL
        WHERE $7::boolean AND budget_alerts.emailed_at IS NULL
          AND (budget_alerts.email_error IS NOT NULL
               OR budget_alerts.fired_at < now() - $8::interval)
       RETURNING id`,
      [
        input.budgetId, input.period, input.level, input.spend, input.limit, input.pct,
        input.retry ?? false, MAIL_CLAIM_TIMEOUT,
      ]
    );
    const id = rows[0]?.id as number | undefined;
    return id ? { status: "created", id } : { status: "duplicate" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[db] recordAlert failed:", message);
    return { status: "error", message };
  }
}

/** 記下寄信結果：沒有 error＝寄成功；有 error＝釋放占位，下一輪可以再寄。寫不進去回 false。 */
export async function markAlertEmailed(id: number, error?: string): Promise<boolean> {
  try {
    const client = getPool();
    await client.query(
      `UPDATE costscale.budget_alerts
          SET emailed_at = CASE WHEN $2::text IS NULL THEN now() ELSE NULL END,
              email_error = $2
        WHERE id = $1`,
      [id, error ?? null]
    );
    return true;
  } catch (err) {
    console.warn("[db] markAlertEmailed failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

// ── Phase 3：兩種提醒 ────────────────────────────────────────────

export type Reminder = {
  kind: "review" | "billing";
  name: string;
  /**
   * 要去哪一頁處理。訂閱的複查日與續約在「訂閱」頁、軟體的複查日在「軟體」頁——
   * 2026-10-21 之前一律連到軟體頁，訂閱的提醒點過去找不到東西可改。
   */
  href: "/apps" | "/subscriptions";
  /** 剩餘天數。負數代表已經過了。 */
  days: number;
  detail: string;
};

/**
 * 到期前一週的提醒，兩種來源：
 *
 * 1. 軟體的訂閱設定複查日（`apps.review_at`）——像換衣間這種
 *    「現在自用、開賣後必須關掉訂閱」的情況，靠人記得不可靠。
 *    已封存的不提醒：金鑰已經撤銷，沒有東西可以複查。
 * 2. 年繳訂閱的扣款日——那是唯一一次「不續就要現在決定」的時機，
 *    錯過就再綁一年。月繳不提醒，每月都扣，提醒會變成雜訊。
 */
export async function listReminders(daysAhead = 7): Promise<Reminder[]> {
  const out: Reminder[] = [];
  let failed = false;
  try {
    const client = getPool();

    const { rows: reviews } = await client.query(
      `SELECT name, review_at,
              (review_at - (now() AT TIME ZONE 'Asia/Taipei')::date) AS days
         FROM costscale.apps
        WHERE status = 'active'
          AND review_at IS NOT NULL
          AND review_at <= (now() AT TIME ZONE 'Asia/Taipei')::date + ($1 || ' days')::interval
        ORDER BY review_at`,
      [daysAhead]
    );
    for (const r of reviews) {
      out.push({
        kind: "review",
        href: "/apps",
        name: r.name,
        days: Number(r.days),
        detail: "訂閱設定複查日",
      });
    }

    // 訂閱自己的複查日（db/init/31）。與上面 apps 的那一條是兩回事：
    // 那條問「這個軟體還要不要繼續用付費 AI」，這條問「這筆訂閱的方案要不要改回去」。
    //
    // **這個提醒有硬期限**：排程每小時跑（2026-11-21 起，原本每天 05:20 UTC），
    // 扣款日當天台北 00:20 就會用當下的 fee 凍結。過了那一刻才改，
    // 凍下去的金額就是錯的，而自動凍的那筆介面上刪不掉。
    // 所以 detail 要把扣款日一起講出來，光說「該複查了」沒有回答「什麼時候之前」。
    const { rows: subReviews } = await client.query(
      `SELECT service, plan, billing_day,
              (review_at - (now() AT TIME ZONE 'Asia/Taipei')::date) AS days
         FROM costscale.subscriptions
        WHERE status = 'active'
          AND review_at IS NOT NULL
          AND review_at <= (now() AT TIME ZONE 'Asia/Taipei')::date + ($1 || ' days')::interval
        ORDER BY review_at`,
      [daysAhead]
    );
    for (const r of subReviews) {
      out.push({
        kind: "review",
        href: "/subscriptions",
        name: `${r.service}${r.plan ? ` · ${r.plan}` : ""}`,
        days: Number(r.days),
        detail: `訂閱方案複查日 · 要改的話得趕在每月 ${r.billing_day} 日扣款前`,
      });
    }

    // 年繳的下次扣款日。billing_month/billing_day 組出今年的日期，
    // 已經過了就算明年。
    const { rows: subs } = await client.query(
      `SELECT service, billing_month, billing_day, fee, tax_pct, currency,
              (CASE
                 WHEN make_date(EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Taipei')::date)::int, billing_month, billing_day)
                      >= (now() AT TIME ZONE 'Asia/Taipei')::date
                 THEN make_date(EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Taipei')::date)::int, billing_month, billing_day)
                 ELSE make_date(EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Taipei')::date)::int + 1, billing_month, billing_day)
               END) AS next_billing,
              ((CASE
                 WHEN make_date(EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Taipei')::date)::int, billing_month, billing_day)
                      >= (now() AT TIME ZONE 'Asia/Taipei')::date
                 THEN make_date(EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Taipei')::date)::int, billing_month, billing_day)
                 ELSE make_date(EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Taipei')::date)::int + 1, billing_month, billing_day)
               END) - (now() AT TIME ZONE 'Asia/Taipei')::date) AS days
         FROM costscale.subscriptions
        WHERE status = 'active'
          AND billing_cycle = 'yearly'
          AND billing_month IS NOT NULL`
    );
    for (const s of subs) {
      // 天數在 SQL 用台北日算好：在這裡拿 Date 相減會用到容器的 UTC，又差一天。
      const days = Number(s.days);
      if (days <= daysAhead) {
        out.push({
          kind: "billing",
          href: "/subscriptions",
          name: s.service,
          days,
          // 提醒要講的是「會被扣多少」，所以顯示含稅的實付金額，不是牌價。
          detail: `年繳續約，${s.currency} ${payableFee(
            Number(s.fee) || 0,
            Number(s.tax_pct) || 0
          ).toLocaleString("zh-TW", { maximumFractionDigits: 2 })}`,
        });
      }
    }
  } catch (err) {
    console.warn("[db] listReminders failed:", err instanceof Error ? err.message : err);
    failed = true;
  }
  out.sort((a, b) => a.days - b.days);
  return failed ? markLoadFailed(out) : out;
}

// ---------------------------------------------------------------------------
// 單日花費暴增警示（2026-10-21，db/init/35）
//
// 今天（台北日）到目前為止的花費 ≥ 前 7 天每日平均 × 倍數，且今天至少花了最低金額。
// 今天還沒過完就拿來比，所以只會晚報、不會誤報。
// ---------------------------------------------------------------------------

export const SPIKE_DEFAULT_MULTIPLIER = 3;

export const SPIKE_DEFAULT_MIN_USD = 0.5;

export type SpikeRow = {
  appId: number;
  name: string;
  todayUsd: number;
  /** 前 7 天（不含今天）的每日平均。沒資料的日子算 0，新軟體的基準會偏低——所以才要最低金額。 */
  baselineUsd: number;
  /** 今天 ÷ 基準。基準是 0 時是 null（除不下去，不要補一個大數字）。 */
  ratio: number | null;
  spiking: boolean;
  /** 今天已經報過了（spike_alerts 有這一列） */
  alerted: boolean;
};

export type SpikeStatus = {
  day: string;
  multiplier: number;
  minUsd: number;
  rows: SpikeRow[];
  /** 查詢失敗。失敗時 rows 是空的，**不能**讀成「今天沒有暴增」。 */
  error: string | null;
};

function positiveOr(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export async function evaluateSpikes(): Promise<SpikeStatus> {
  const day = taipeiDay(new Date());
  const settings = await getSettings();
  const multiplier = positiveOr(settings.spike_multiplier, SPIKE_DEFAULT_MULTIPLIER);
  const minUsd = positiveOr(settings.spike_min_usd, SPIKE_DEFAULT_MIN_USD);
  try {
    const { rows } = await getPool().query(
      `WITH keys AS (
         SELECT a.id, a.name, k AS api_key
           FROM costscale.apps a,
                unnest(${APP_VKEYS_SQL}) AS k
          WHERE a.status = 'active' AND a.vkey_id IS NOT NULL
       ), daily AS (
         -- startTime 是 UTC；加 8 小時才是台北日
         SELECT keys.id, (s."startTime" + interval '8 hours')::date AS d, SUM(s.spend)::float8 AS usd
           FROM "LiteLLM_SpendLogs" s
           JOIN keys ON keys.api_key = s.api_key
          WHERE s."startTime" >= ($1::date - 7 - interval '8 hours')
          GROUP BY 1, 2
       )
       SELECT a.id, a.name,
              COALESCE(SUM(daily.usd) FILTER (WHERE daily.d = $1::date), 0)::float8 AS today,
              (COALESCE(SUM(daily.usd) FILTER (WHERE daily.d < $1::date), 0) / 7)::float8 AS baseline,
              EXISTS (SELECT 1 FROM costscale.spike_alerts sa WHERE sa.app_id = a.id AND sa.day = $1::date) AS alerted
         FROM costscale.apps a
         LEFT JOIN daily ON daily.id = a.id
        WHERE a.status = 'active' AND a.vkey_id IS NOT NULL
        GROUP BY a.id, a.name
        ORDER BY today DESC`,
      [day]
    );
    const status: SpikeStatus = {
      day,
      multiplier,
      minUsd,
      error: null,
      rows: rows.map((r) => {
        const today = Number(r.today) || 0;
        const baseline = Number(r.baseline) || 0;
        return {
          appId: r.id,
          name: r.name,
          todayUsd: today,
          baselineUsd: baseline,
          ratio: baseline > 0 ? today / baseline : null,
          spiking: today >= minUsd && today >= baseline * multiplier,
          alerted: Boolean(r.alerted),
        };
      }),
    };
    // 讀不到設定值時門檻用的是預設值，判定結果不能當真。
    return isLoadFailed(settings) ? markLoadFailed(status) : status;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[db] evaluateSpikes failed:", message);
    return markLoadFailed({ day, multiplier, minUsd, rows: [], error: message });
  }
}

export type RecordSpikeResult =
  | { status: "new"; id: number }
  | { status: "duplicate" }
  | { status: "error"; message: string };

/** 一個軟體一天只記一列。已經有了就回 duplicate，呼叫端不要再寄信。retry 的意思同 recordAlert。 */
export async function recordSpike(input: {
  appId: number;
  day: string;
  spendUsd: number;
  baselineUsd: number;
  multiplier: number;
  retry?: boolean;
}): Promise<RecordSpikeResult> {
  try {
    const { rows } = await getPool().query(
      `INSERT INTO costscale.spike_alerts (app_id, day, spend_usd, baseline_usd, multiplier)
       VALUES ($1, $2::date, $3, $4, $5)
       ON CONFLICT (app_id, day) DO UPDATE
          SET spend_usd = EXCLUDED.spend_usd, baseline_usd = EXCLUDED.baseline_usd,
              multiplier = EXCLUDED.multiplier, fired_at = now(), email_error = NULL
        WHERE $6::boolean AND spike_alerts.emailed_at IS NULL
          AND (spike_alerts.email_error IS NOT NULL
               OR spike_alerts.fired_at < now() - $7::interval)
       RETURNING id`,
      [
        input.appId, input.day, input.spendUsd, input.baselineUsd, input.multiplier,
        input.retry ?? false, MAIL_CLAIM_TIMEOUT,
      ]
    );
    return rows.length ? { status: "new", id: rows[0].id } : { status: "duplicate" };
  } catch (err) {
    return { status: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

/** 同 markAlertEmailed。 */
export async function markSpikeEmailed(id: number, error?: string): Promise<boolean> {
  try {
    await getPool().query(
      `UPDATE costscale.spike_alerts
          SET emailed_at = CASE WHEN $2::text IS NULL THEN now() ELSE NULL END, email_error = $2
        WHERE id = $1`,
      [id, error ?? null]
    );
    return true;
  } catch (err) {
    console.warn("[db] markSpikeEmailed failed:", err instanceof Error ? err.message : err);
    return false;
  }
}
