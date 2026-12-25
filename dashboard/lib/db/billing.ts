/** GCP 帳單、Vertex 用量與對帳、贈金池。 */
import { markLoadFailed } from "@/lib/load-state";
import { taipeiDay } from "@/lib/range";
import { perRequest } from "@/lib/request-cache";
import { getPool, MAIL_CLAIM_TIMEOUT } from "./core";

// ── GCP 帳單（BigQuery 匯出合併後）──────────────────────────────
//
// 與 gcp_usage 是兩回事，介面上不要混：
//   gcp_usage     來自 Cloud Monitoring，是用量，金額靠價目表估算
//   billing_daily 來自帳單匯出，是 Google 實際計價的結果
// 同一段用量在兩邊會有不同數字，那是資料源不同，不是誰算錯。

export type BillingClientRow = {
  source: string;
  clientId: string;
  gross: number;
  credit: number;
  net: number;
};

export type BillingSkuRow = {
  service: string;
  sku: string;
  gross: number;
  net: number;
  /**
   * 帳單自己記的用量。對 token 類的 SKU 這就是 token 數。
   * 注意單位字面上是 "requests"——那是 Google 對「可計費單位個數」的統稱，
   * 不是請求次數（2026-08-23 實測確認）。
   */
  usageAmount: number;
  usageUnit: string | null;
};

export type BillingExportState = {
  source: string;
  maxExportTime: Date | null;
  maxUsageDay: string | null;
  rowsSeen: number;
  excludedGross: number;
  fetchedAt: Date;
  /** 資料補到的那天距今幾天。介面靠這個決定要不要示警。 */
  lagDays: number | null;
};

export type BillingSummary = {
  available: boolean;
  currencies: string[];
  totalGross: number;
  totalCredit: number;
  totalNet: number;
  byClient: BillingClientRow[];
  bySku: BillingSkuRow[];
  daily: { date: string; gross: number; net: number }[];
  states: BillingExportState[];
};

const emptyBilling = (): BillingSummary => ({
  available: false,
  currencies: [],
  totalGross: 0,
  totalCredit: 0,
  totalNet: 0,
  byClient: [],
  bySku: [],
  daily: [],
  states: [],
});

/**
 * 帳單匯出的彙總。
 *
 * 三個數字一定要一起給，不能只給一個：
 *   gross  原價，未扣抵免額
 *   credit 抵免（負值），試用額度期間會把 gross 抵到零
 *   net    實付 = gross + credit
 * 只看 net 會以為沒花錢，只看 gross 又不是實際支出。
 *
 * states 是匯出水位，**呼叫端必須顯示**。帳單匯出是回填的，
 * 資料還沒補到今天時，這裡算出來的「本月花費」會偏低但看起來完全正常。
 */
export async function getBillingSummary(from: Date, to: Date): Promise<BillingSummary> {
  const now = Date.now();
  try {
    const client = getPool();
    const args = [taipeiDay(from), taipeiDay(to)];

    const [totals, byClient, bySku, daily, states] = await Promise.all([
      client.query(
        `SELECT COALESCE(SUM(gross),0)::float8 g, COALESCE(SUM(credit),0)::float8 c,
                COALESCE(SUM(net),0)::float8 n,
                COALESCE(ARRAY_AGG(DISTINCT currency), '{}') AS currencies
           FROM costscale.billing_daily WHERE day >= $1 AND day < $2`, args),
      client.query(
        `SELECT source, client_id, SUM(gross)::float8 g, SUM(credit)::float8 c, SUM(net)::float8 n
           FROM costscale.billing_daily WHERE day >= $1 AND day < $2
          GROUP BY source, client_id ORDER BY SUM(gross) DESC`, args),
      client.query(
        `SELECT service, sku, SUM(gross)::float8 g, SUM(net)::float8 n,
                SUM(usage_amount)::float8 ua, MAX(usage_unit) uu
           FROM costscale.billing_daily WHERE day >= $1 AND day < $2
          GROUP BY service, sku ORDER BY SUM(gross) DESC LIMIT 12`, args),
      client.query(
        `SELECT to_char(day,'YYYY-MM-DD') d, SUM(gross)::float8 g, SUM(net)::float8 n
           FROM costscale.billing_daily WHERE day >= $1 AND day < $2
          GROUP BY day ORDER BY day`, args),
      client.query(
        `SELECT source, max_export_time, to_char(max_usage_day,'YYYY-MM-DD') max_usage_day,
                rows_seen, excluded_gross, fetched_at
           FROM costscale.billing_export_state ORDER BY source`),
    ]);

    const t = totals.rows[0];
    return {
      available: true,
      currencies: (t.currencies || []).filter(Boolean),
      totalGross: Number(t.g) || 0,
      totalCredit: Number(t.c) || 0,
      totalNet: Number(t.n) || 0,
      byClient: byClient.rows.map((r) => ({
        source: r.source,
        clientId: r.client_id,
        gross: Number(r.g) || 0,
        credit: Number(r.c) || 0,
        net: Number(r.n) || 0,
      })),
      bySku: bySku.rows.map((r) => ({
        service: r.service,
        sku: r.sku,
        gross: Number(r.g) || 0,
        net: Number(r.n) || 0,
        usageAmount: Number(r.ua) || 0,
        usageUnit: r.uu ? String(r.uu) : null,
      })),
      daily: daily.rows.map((r) => ({
        date: r.d,
        gross: Number(r.g) || 0,
        net: Number(r.n) || 0,
      })),
      states: states.rows.map((r) => ({
        source: r.source,
        maxExportTime: r.max_export_time ? new Date(r.max_export_time) : null,
        maxUsageDay: r.max_usage_day,
        rowsSeen: Number(r.rows_seen) || 0,
        excludedGross: Number(r.excluded_gross) || 0,
        fetchedAt: new Date(r.fetched_at),
        lagDays: r.max_usage_day
          ? Math.floor((now - new Date(`${r.max_usage_day}T00:00:00Z`).getTime()) / 86_400_000)
          : null,
      })),
    };
  } catch (err) {
    console.warn(
      "[db] getBillingSummary failed, degrading to empty result:",
      err instanceof Error ? err.message : err
    );
    return markLoadFailed(emptyBilling());
  }
}

// ── Vertex 用量：由 scripts/fetch-gcp-usage.py 每小時寫入 ──
//
// **這是專案層的總量，含經過閘道的那一部分**，不是只有直連。
// 抓的是 Cloud Monitoring 的 publisher 計量，而閘道的 vertex_project
// 就是同一個專案，抓取程式從來沒有扣掉閘道。
// 原本這裡寫「沒有經過閘道的 Vertex 呼叫」是錯的，2026-08-25 實測更正。
// 要拿直連量，得減去 LiteLLM 的 vertex_ai 花費——見 gatewayVertexSpend()。

export type GcpUsageRow = {
  model: string;
  invocations: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  estCost: number;
};

export type GcpUsageSummary = {
  rows: GcpUsageRow[];
  totalInvocations: number;
  totalTokens: number;
  totalEstCost: number;
  lastFetched: Date | null;
};

/** 查詢只看台北日，所以用日期當參數：同一段期間不論誰問都共用。 */
export function getGcpUsage(from: Date, to: Date): Promise<GcpUsageSummary> {
  return gcpUsage(taipeiDay(from), taipeiDay(to));
}

const gcpUsage = perRequest(async (fromDay: string, toDay: string): Promise<GcpUsageSummary> => {
  const empty: GcpUsageSummary = {
    rows: [], totalInvocations: 0, totalTokens: 0, totalEstCost: 0, lastFetched: null,
  };
  try {
    const client = getPool();
    const { rows } = await client.query(
      `SELECT model,
              SUM(invocations)::bigint    AS invocations,
              SUM(tokens)::bigint         AS tokens,
              SUM(input_tokens)::bigint   AS input_tokens,
              SUM(output_tokens)::bigint  AS output_tokens,
              SUM(est_cost)               AS est_cost,
              MAX(fetched_at)             AS fetched_at
         FROM costscale.gcp_usage
        WHERE day >= $1::date AND day < $2::date
        GROUP BY model
        ORDER BY SUM(tokens) DESC`,
      // 只存日期的欄位要用台北日；直接傳 Date 會被當成 UTC 取日期，台北月初會取到上個月最後一天
      [fromDay, toDay]
    );
    const parsed: GcpUsageRow[] = rows.map((r) => ({
      model: String(r.model),
      invocations: Number(r.invocations ?? 0),
      tokens: Number(r.tokens ?? 0),
      inputTokens: Number(r.input_tokens ?? 0),
      outputTokens: Number(r.output_tokens ?? 0),
      estCost: Number(r.est_cost ?? 0),
    }));
    const fetchedValues = rows
      .map((r) => (r.fetched_at ? new Date(r.fetched_at as string) : null))
      .filter((d): d is Date => d !== null);
    return {
      rows: parsed,
      totalInvocations: parsed.reduce((s, r) => s + r.invocations, 0),
      totalTokens: parsed.reduce((s, r) => s + r.tokens, 0),
      totalEstCost: parsed.reduce((s, r) => s + r.estCost, 0),
      lastFetched: fetchedValues.length
        ? new Date(Math.max(...fetchedValues.map((d) => d.getTime())))
        : null,
    };
  } catch (err) {
    // 表還沒建、或抓取程式尚未跑過時，回空集不要讓整頁掛掉
    console.warn("[db] getGcpUsage failed:", err instanceof Error ? err.message : err);
    return markLoadFailed(empty);
  }
});

/**
 * 把每筆預算對上本期實際花費。
 *
 * 刻意重用 getUsageSummary／getGcpUsage 而不另寫 SQL：預算判定的數字
 * 必須與儀表板上顯示的數字同源，否則兩處對不起來時無從查起。
 */
/**
 * Cloud Monitoring 與 Vertex 帳單對帳時用的那個專案（scripts/fetch-gcp-usage.py 的 GCP_PROJECT）。
 *
 * 閘道的 Vertex 不一定全部落在這個專案裡。跟這個專案的監控量或帳單相減時，
 * 閘道那一側也只能算打到這個專案的呼叫——否則打到別的專案的金額會被從這裡扣掉，
 * 直連被算成 0 而且不會有任何錯誤訊息。
 *
 * 沒設定 GCP_PROJECT 時是 null：SQL 的 `LIKE NULL` 不會符合任何一列。
 */
const MONITORED_VERTEX_PROJECT = process.env.GCP_PROJECT?.trim();

export const MONITORED_VERTEX_API_BASE = MONITORED_VERTEX_PROJECT
  ? `%/projects/${MONITORED_VERTEX_PROJECT}/%`
  : null;

// ── D-10／D-11：Vertex 三套數字的對帳 ──

/**
 * 帳單裡沒有 client_id 標籤時，抓取程式填的哨兵值。
 * 見 scripts/fetch-billing-bq.py 的 UNLABELED。
 */
const BILLING_UNLABELED = "(未標示)";

export type VertexReconciliation = {
  /** Vertex 帳單實際補到哪一天。帳單匯出有一到兩天延遲。 */
  billThroughDay: string | null;
  /** 對帳實際採用的期間。訖日被帳單水位裁切過，才不會拿半個月比一個月。 */
  windowFrom: string;
  windowTo: string;
  /** 期間內是否完全沒有帳單資料 */
  empty: boolean;
  billGross: number;
  billCredit: number;
  billNet: number;
  /** 帳單裡未標示的部分。實測等於閘道自己打出去的量。 */
  billUnlabeled: number;
  /** 有標籤的部分＝沒有經過閘道的直連，依 client 拆開 */
  direct: { clientId: string; gross: number }[];
  /** 閘道自己記的 Vertex 牌價與 token，同一期間 */
  gatewayUsd: number;
  gatewayTokens: number;
  /** Cloud Monitoring 記到的 Vertex 總 token，**含**經過閘道的那一部分 */
  vertexTokens: number;
  /**
   * 對帳子視窗：只取「閘道當天有記到 Vertex 花費」的日子。
   *
   * 閘道 2026-08-18 才開始記 Vertex，在那之前帳單上的「未標示」是別的東西
   * （還沒貼標籤的直連）。整月一起除會反推出 54 這種不存在的匯率。
   * 兩端都是 null 代表本期沒有任何一天兩邊都有資料。
   */
  fxWindowFrom: string | null;
  fxWindowTo: string | null;
  /**
   * 由「帳單未標示 ÷ 閘道牌價」反推的 GCP 換匯率，只算對帳子視窗。
   * 分母為零時是 null——沒有除法可做，不要補 0。
   */
  impliedFx: number | null;
  /** 對帳子視窗內的閘道 token 與 Vertex 總 token */
  fxWindowGatewayTokens: number;
  fxWindowVertexTokens: number;
  /** 閘道涵蓋率，只算對帳子視窗。分母為零時 null。 */
  gatewayTokenShare: number | null;
};

const EMPTY_VERTEX_RECON: VertexReconciliation = {
  billThroughDay: null, windowFrom: "", windowTo: "", empty: true,
  billGross: 0, billCredit: 0, billNet: 0, billUnlabeled: 0, direct: [],
  gatewayUsd: 0, gatewayTokens: 0, vertexTokens: 0,
  fxWindowFrom: null, fxWindowTo: null, impliedFx: null,
  fxWindowGatewayTokens: 0, fxWindowVertexTokens: 0, gatewayTokenShare: null,
};

/**
 * 把 Vertex 的三套成本數字放在同一個期間裡對帳。
 *
 * 三套是：GCP 帳單（Google 實際計價）、閘道牌價（LiteLLM 自己算的）、
 * Cloud Monitoring 的 token 計量（專案總量）。2026-08-25 實測的對應關係：
 *
 *   帳單「未標示」 ÷ 閘道牌價 = 32.375（連續四天誤差 0.01%）
 *
 * 也就是說閘道牌價不是帳單的近似值，**它就是帳單的 gross**，
 * 差別只在抵免。而帳單上有標籤的那些 client 就是沒走閘道的直連。
 *
 * 期間的訖日一律被帳單水位裁切：拿補到一半的帳單跟完整的閘道紀錄比，
 * 會得到「閘道比帳單貴」這種假結論。
 */
export async function getVertexReconciliation(
  from: Date,
  to: Date
): Promise<VertexReconciliation> {
  try {
    const client = getPool();
    const fromDay = taipeiDay(from);
    // to 是半開區間的「不含」端（站上通用慣例，見 lib/range.ts），
    // 這個函式底下的查詢用的是 <= 的「含」端，所以要往回一天。
    // 不轉的話八月的視窗會把九月一號也算進來。
    const toDay = taipeiDay(new Date(to.getTime() - 86_400_000));

    const { rows: stateRows } = await client.query(
      `SELECT MAX(day)::text AS through FROM costscale.billing_daily WHERE source = 'vertex'`
    );
    const billThroughDay: string | null = stateRows[0]?.through ?? null;
    if (!billThroughDay) return { ...EMPTY_VERTEX_RECON, windowFrom: fromDay, windowTo: toDay };

    // 訖日取「本期結束」與「帳單補到哪」兩者較小的那個。
    const windowTo = billThroughDay < toDay ? billThroughDay : toDay;
    if (windowTo < fromDay) {
      return { ...EMPTY_VERTEX_RECON, billThroughDay, windowFrom: fromDay, windowTo };
    }

    const [bill, gateway, monitoring, fxWindow] = await Promise.all([
      client.query(
        `SELECT client_id,
                SUM(gross)::float8  AS gross,
                SUM(credit)::float8 AS credit,
                SUM(net)::float8    AS net
           FROM costscale.billing_daily
          WHERE source = 'vertex' AND service = 'Vertex AI'
            AND day >= $1::date AND day <= $2::date
          GROUP BY client_id
          ORDER BY SUM(gross) DESC`,
        [fromDay, windowTo]
      ),
      client.query(
        `SELECT COALESCE(SUM(spend), 0)::float8         AS usd,
                COALESCE(SUM(total_tokens), 0)::bigint  AS tokens
           FROM "LiteLLM_SpendLogs"
          WHERE custom_llm_provider = 'vertex_ai'
            AND api_base LIKE $3
            -- startTime 是 UTC；日期是台北日，所以日界線往前推 8 小時
            AND "startTime" >= ($1::date - interval '8 hours')
            AND "startTime" < ($2::date + 1 - interval '8 hours')`,
        [fromDay, windowTo, MONITORED_VERTEX_API_BASE]
      ),
      client.query(
        `SELECT COALESCE(SUM(tokens), 0)::bigint AS tokens
           FROM costscale.gcp_usage
          WHERE day >= $1::date AND day <= $2::date`,
        [fromDay, windowTo]
      ),
      // 對帳子視窗：只取閘道當天真的有記到 Vertex 花費的日子，
      // 三份資料都在同一組日子上取，反推的匯率與涵蓋率才有意義。
      client.query(
        `WITH gw AS (
           SELECT ("startTime")::date            AS d,
                  SUM(spend)::float8             AS usd,
                  SUM(total_tokens)::bigint      AS tokens
             FROM "LiteLLM_SpendLogs"
            WHERE custom_llm_provider = 'vertex_ai'
              AND api_base LIKE $4
              AND "startTime" >= $1::date AND "startTime" < ($2::date + 1)
            GROUP BY 1
           HAVING SUM(spend) > 0
         ), ul AS (
           SELECT day AS d, SUM(gross)::float8 AS unlabeled
             FROM costscale.billing_daily
            WHERE source = 'vertex' AND service = 'Vertex AI'
              AND client_id = $3
              AND day >= $1::date AND day <= $2::date
            GROUP BY 1
         ), mon AS (
           SELECT day AS d, SUM(tokens)::bigint AS tokens
             FROM costscale.gcp_usage
            WHERE day >= $1::date AND day <= $2::date
            GROUP BY 1
         )
         SELECT MIN(gw.d)::text                        AS from_day,
                MAX(gw.d)::text                        AS to_day,
                COALESCE(SUM(ul.unlabeled), 0)::float8 AS unlabeled,
                COALESCE(SUM(gw.usd), 0)::float8       AS usd,
                COALESCE(SUM(gw.tokens), 0)::bigint    AS gw_tokens,
                COALESCE(SUM(mon.tokens), 0)::bigint   AS mon_tokens
           FROM gw
           JOIN ul  ON ul.d  = gw.d
           LEFT JOIN mon ON mon.d = gw.d`,
        [fromDay, windowTo, BILLING_UNLABELED, MONITORED_VERTEX_API_BASE]
      ),
    ]);

    let billGross = 0, billCredit = 0, billNet = 0, billUnlabeled = 0;
    const direct: { clientId: string; gross: number }[] = [];
    for (const r of bill.rows) {
      const gross = Number(r.gross) || 0;
      billGross += gross;
      billCredit += Number(r.credit) || 0;
      billNet += Number(r.net) || 0;
      if (r.client_id === BILLING_UNLABELED) billUnlabeled += gross;
      else if (gross > 0) direct.push({ clientId: String(r.client_id), gross });
    }

    const gatewayUsd = Number(gateway.rows[0]?.usd) || 0;
    const gatewayTokens = Number(gateway.rows[0]?.tokens) || 0;
    const vertexTokens = Number(monitoring.rows[0]?.tokens) || 0;

    const fx = fxWindow.rows[0];
    const fxUsd = Number(fx?.usd) || 0;
    const fxUnlabeled = Number(fx?.unlabeled) || 0;
    const fxGwTokens = Number(fx?.gw_tokens) || 0;
    const fxMonTokens = Number(fx?.mon_tokens) || 0;

    return {
      billThroughDay,
      windowFrom: fromDay,
      windowTo,
      empty: bill.rows.length === 0,
      billGross, billCredit, billNet, billUnlabeled, direct,
      gatewayUsd, gatewayTokens, vertexTokens,
      fxWindowFrom: fx?.from_day ?? null,
      fxWindowTo: fx?.to_day ?? null,
      impliedFx: fxUsd > 0 ? fxUnlabeled / fxUsd : null,
      fxWindowGatewayTokens: fxGwTokens,
      fxWindowVertexTokens: fxMonTokens,
      gatewayTokenShare: fxMonTokens > 0 ? fxGwTokens / fxMonTokens : null,
    };
  } catch (err) {
    console.warn(
      "[db] getVertexReconciliation failed:",
      err instanceof Error ? err.message : err
    );
    return markLoadFailed({ ...EMPTY_VERTEX_RECON, direct: [] });
  }
}

// ---------------------------------------------------------------------------
// GCP 贈金餘額（2026-10-08，db/init/34）
//
// 帳單匯出只有「每天被抵掉多少」，沒有「還剩多少」，所以用控制台讀到的餘額當錨點往下扣。
// 預估值只會比實際低（沒補記的新贈金不算進來），警示寧可早到不可晚到。
// ---------------------------------------------------------------------------

export type CreditPoolLevel = "ok" | "low" | "empty" | "unknown";

export type CreditPoolStatus = {
  id: number;
  label: string;
  billingSource: string;
  consoleUrl: string | null;
  anchorBalanceTwd: number;
  anchorDay: string;
  warnBelowTwd: number;
  enabled: boolean;
  /** 這個帳單帳戶底下、閘道在用的 GCP 專案 ID（逗號分隔）。模型對照表靠它把專案 ID 換成帳號名稱。 */
  gcpProject: string | null;
  alertedAt: string | null;
  alertError: string | null;
  note: string | null;
  grants: Array<{ id: number; grantedOn: string; amountTwd: number; note: string | null }>;
  grantsTwd: number;
  /** 錨點日起被抵掉的金額（正數）。查詢失敗是 null，**不能當 0**——0 會被讀成「餘額沒動」。 */
  usedTwd: number | null;
  estimateTwd: number | null;
  /** 最近 7 天平均每天被抵掉多少，用來估還能撐幾天。 */
  dailyBurnTwd: number | null;
  daysLeft: number | null;
  /** 帳單資料只到哪一天。預估值是「截至這天」的，不是此刻的。 */
  dataThrough: string | null;
  level: CreditPoolLevel;
};

function creditLevel(estimate: number | null, warn: number): CreditPoolLevel {
  if (estimate === null) return "unknown";
  if (estimate <= 0) return "empty";
  if (estimate <= warn) return "low";
  return "ok";
}

export async function evaluateCreditPools(): Promise<CreditPoolStatus[]> {
  try {
    // 一次查完所有帳號。只算錨點日（含）之後的贈金與帳單。
    // credit 在匯出裡是負數。只認台幣列：錨點餘額是台幣，混進別的幣別會靜默算錯。
    // burn 是帳單資料最近 7 天的台幣抵扣，burn_days 是其中有資料的天數。
    const { rows } = await getPool().query(
      `SELECT p.id, p.label, p.billing_source, p.console_url, p.anchor_balance_twd::float8 anchor,
              to_char(p.anchor_day, 'YYYY-MM-DD') anchor_day, p.warn_below_twd::float8 warn,
              p.enabled, p.gcp_project, p.alerted_at, p.alert_error, p.note,
              g.grants, b.used, b.other_ccy, b.burn, b.burn_days,
              to_char(st.max_usage_day, 'YYYY-MM-DD') data_through
         FROM costscale.credit_pools p
         LEFT JOIN costscale.billing_export_state st ON st.source = p.billing_source
         LEFT JOIN LATERAL (
           SELECT json_agg(json_build_object('id', c.id, 'd', to_char(c.granted_on, 'YYYY-MM-DD'),
                                             'a', c.amount_twd, 'note', c.note)
                           ORDER BY c.granted_on, c.id) AS grants
             FROM costscale.credit_pool_grants c
            WHERE c.pool_id = p.id AND c.granted_on >= p.anchor_day
         ) g ON true
         LEFT JOIN LATERAL (
           SELECT COALESCE(-SUM(d.credit), 0)::float8                AS used,
                  COUNT(*) FILTER (WHERE d.currency <> 'TWD')::int   AS other_ccy,
                  COALESCE(-SUM(d.credit) FILTER (WHERE d.currency = 'TWD' AND d.day > st.max_usage_day - 7), 0)::float8 AS burn,
                  COUNT(DISTINCT d.day) FILTER (WHERE d.currency = 'TWD' AND d.day > st.max_usage_day - 7)::int AS burn_days
             FROM costscale.billing_daily d
            WHERE d.source = p.billing_source AND d.day >= p.anchor_day
         ) b ON true
        ORDER BY p.id`
    );
    const out: CreditPoolStatus[] = [];
    for (const p of rows) {
      const grantRows = ((p.grants ?? []) as { id: number; d: string; a: number; note: string | null }[]).map((g) => ({
        id: g.id,
        grantedOn: g.d,
        amountTwd: Number(g.a),
        note: g.note,
      }));
      const grantsTwd = grantRows.reduce((s, g) => s + g.amountTwd, 0);
      const usedTwd = Number(p.other_ccy ?? 0) > 0 ? null : Number(p.used ?? 0);
      const estimate = usedTwd === null ? null : Number(p.anchor) + grantsTwd - usedTwd;
      // 只取錨點日之後、最近 7 天內有資料的日子，用「實際天數」除——
      // 錨點才剛設的那幾天若硬除以 7，平均會被低估、剩餘天數被高估。
      const burnDays = Number(p.burn_days ?? 0);
      const dailyBurn = burnDays > 0 ? Number(p.burn) / burnDays : null;
      out.push({
        id: p.id,
        label: p.label,
        billingSource: p.billing_source,
        consoleUrl: p.console_url,
        anchorBalanceTwd: Number(p.anchor),
        anchorDay: p.anchor_day,
        warnBelowTwd: Number(p.warn),
        enabled: p.enabled,
        gcpProject: p.gcp_project ?? null,
        alertedAt: p.alerted_at ? new Date(p.alerted_at).toISOString() : null,
        alertError: p.alert_error,
        note: p.note,
        grants: grantRows,
        grantsTwd,
        usedTwd,
        estimateTwd: estimate,
        dailyBurnTwd: dailyBurn,
        daysLeft:
          estimate !== null && dailyBurn && dailyBurn > 0
            ? Math.max(0, Math.floor((estimate - Number(p.warn)) / dailyBurn))
            : null,
        dataThrough: p.data_through ?? null,
        level: creditLevel(estimate, Number(p.warn)),
      });
    }
    return out;
  } catch (err) {
    console.warn("[db] evaluateCreditPools failed:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
}

/** 已經接上的帳單來源。used＝已經有贈金帳號在用它，再登記一次會重複扣。 */
export type CreditSource = { source: string; dataThrough: string | null; used: boolean };

export async function listCreditSources(): Promise<CreditSource[]> {
  try {
    const { rows } = await getPool().query(
      `SELECT st.source, to_char(st.max_usage_day, 'YYYY-MM-DD') AS through,
              EXISTS (SELECT 1 FROM costscale.credit_pools p WHERE p.billing_source = st.source) AS used
         FROM costscale.billing_export_state st
        ORDER BY st.source`
    );
    return rows.map((r) => ({ source: String(r.source), dataThrough: r.through ?? null, used: r.used === true }));
  } catch (err) {
    console.warn("[db] listCreditSources failed:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
}

/**
 * 登記一個贈金帳號，從今天（台北）的餘額開始算。
 * 一個帳單來源只能有一個帳號：同一份帳單的抵免額會被兩邊各扣一次。
 */
export async function createCreditPool(input: {
  label: string;
  billingSource: string;
  consoleUrl: string | null;
  balanceTwd: number;
  warnBelowTwd: number;
}): Promise<"ok" | "taken" | "no-source" | "failed"> {
  let client: import("pg").PoolClient | null = null;
  try {
    client = await getPool().connect();
    await client.query("BEGIN");
    // 連按兩次時，後到的要等前一個寫完再檢查
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('costscale-credit-pools', 0))");
    const { rows } = await client.query(
      `SELECT EXISTS (SELECT 1 FROM costscale.billing_export_state WHERE source = $1) AS known,
              EXISTS (SELECT 1 FROM costscale.credit_pools WHERE billing_source = $1) AS taken`,
      [input.billingSource]
    );
    const problem = rows[0]?.taken ? "taken" : rows[0]?.known ? null : "no-source";
    if (problem) {
      await client.query("ROLLBACK");
      return problem;
    }
    await client.query(
      `INSERT INTO costscale.credit_pools
              (label, billing_source, console_url, anchor_balance_twd, anchor_day, warn_below_twd)
       VALUES ($1, $2, $3, $4, $5::date, $6)`,
      [input.label, input.billingSource, input.consoleUrl, input.balanceTwd, taipeiDay(new Date()), input.warnBelowTwd]
    );
    await client.query("COMMIT");
    return "ok";
  } catch (err) {
    await client?.query("ROLLBACK").catch(() => {});
    console.warn("[db] createCreditPool failed:", err instanceof Error ? err.message : err);
    return "failed";
  } finally {
    client?.release();
  }
}

/** 校正：照控制台讀到的餘額重設錨點。錨點日＝今天（台北），清掉已寄過的警示。 */
export async function calibrateCreditPool(
  id: number,
  balanceTwd: number,
  warnBelowTwd?: number
): Promise<boolean> {
  try {
    const result = await getPool().query(
      `UPDATE costscale.credit_pools
          SET anchor_balance_twd = $2, anchor_day = $3::date,
              warn_below_twd = COALESCE($4, warn_below_twd),
              alerted_at = NULL, alert_error = NULL, updated_at = now()
        WHERE id = $1`,
      [id, balanceTwd, taipeiDay(new Date()), warnBelowTwd ?? null]
    );
    return (result.rowCount ?? 0) > 0;
  } catch (err) {
    console.warn("[db] calibrateCreditPool failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

export async function setCreditPoolWarn(id: number, warnBelowTwd: number): Promise<boolean> {
  try {
    const result = await getPool().query(
      `UPDATE costscale.credit_pools
          SET warn_below_twd = $2, alerted_at = NULL, alert_error = NULL, updated_at = now()
        WHERE id = $1`,
      [id, warnBelowTwd]
    );
    return (result.rowCount ?? 0) > 0;
  } catch (err) {
    console.warn("[db] setCreditPoolWarn failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * 停用或重新啟用一個贈金帳號的提醒（2026-11-20）。
 *
 * 起因：換帳號之後，舊帳號的餘額不會回升，紅色橫幅就永遠掛著。
 * 使用者回饋：「都正常了，為何那條還要顯示」。停用只關掉橫幅與寄信，這一列與歷史數字都留著。
 * 重新啟用時清掉 alerted_at，仍低於警示線的話下一輪檢查會再通知一次。
 */
export async function setCreditPoolEnabled(id: number, enabled: boolean): Promise<boolean> {
  try {
    const result = await getPool().query(
      `UPDATE costscale.credit_pools
          SET enabled = $2,
              alerted_at = CASE WHEN $2 THEN NULL ELSE alerted_at END,
              alert_error = CASE WHEN $2 THEN NULL ELSE alert_error END,
              updated_at = now()
        WHERE id = $1`,
      [id, enabled]
    );
    return (result.rowCount ?? 0) > 0;
  } catch (err) {
    console.warn("[db] setCreditPoolEnabled failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

/** GCP 專案 ID → 贈金帳號名稱。模型對照表用來把專案 ID 換成人看得懂的帳號。 */
export async function listCreditPoolProjects(): Promise<Record<string, string>> {
  try {
    const { rows } = await getPool().query(
      `SELECT label, gcp_project FROM costscale.credit_pools WHERE gcp_project IS NOT NULL ORDER BY id`
    );
    const out: Record<string, string> = {};
    for (const r of rows) {
      for (const p of String(r.gcp_project).split(",").map((s) => s.trim()).filter(Boolean)) out[p] = r.label;
    }
    return out;
  } catch (err) {
    console.warn("[db] listCreditPoolProjects failed:", err instanceof Error ? err.message : err);
    return markLoadFailed({});
  }
}

/**
 * 每個模型名稱最近 N 天經閘道的成功與失敗次數。
 *
 * 模型對照表要這個：設定檔寫了不代表打得通（2026-11-20 實測，免費金鑰的
 * gemini-3.8-flash 還在官方清單裡，但連打 20 次沒有一次成功）。查詢失敗回 null，不能當 0。
 */
export async function countCallsByModelGroup(
  days = 7
): Promise<Record<string, { ok: number; fail: number }> | null> {
  try {
    const { rows } = await getPool().query(
      `SELECT model_group,
              COUNT(*) FILTER (WHERE status = 'success')::int AS ok,
              COUNT(*) FILTER (WHERE status IS DISTINCT FROM 'success')::int AS fail
         FROM "LiteLLM_SpendLogs"
        WHERE "startTime" >= now() - ($1 || ' days')::interval
          AND model_group IS NOT NULL AND model_group <> ''
        GROUP BY model_group`,
      [String(days)]
    );
    const out: Record<string, { ok: number; fail: number }> = {};
    for (const r of rows) out[r.model_group] = { ok: Number(r.ok), fail: Number(r.fail) };
    return out;
  } catch (err) {
    console.warn("[db] countCallsByModelGroup failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** 補記一筆新發的贈金。餘額變多了，已寄過的警示要清掉，跌破時才會再通知。 */
export async function addCreditGrant(
  poolId: number,
  grantedOn: string,
  amountTwd: number,
  note?: string
): Promise<boolean> {
  // 交易要在同一條連線上：直接對 Pool 下 BEGIN／COMMIT，每句可能落在不同連線。
  let client: import("pg").PoolClient | null = null;
  try {
    client = await getPool().connect();
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO costscale.credit_pool_grants (pool_id, granted_on, amount_twd, note)
       VALUES ($1, $2::date, $3, $4)`,
      [poolId, grantedOn, amountTwd, note ?? null]
    );
    await client.query(
      `UPDATE costscale.credit_pools SET alerted_at = NULL, alert_error = NULL, updated_at = now()
        WHERE id = $1`,
      [poolId]
    );
    await client.query("COMMIT");
    return true;
  } catch (err) {
    await client?.query("ROLLBACK").catch(() => {});
    console.warn("[db] addCreditGrant failed:", err instanceof Error ? err.message : err);
    return false;
  } finally {
    client?.release();
  }
}

/** 占位期間的 alert_error。這張表沒有獨立的寄出時間，只能靠它和「已寄出」（null）區分。 */
const CREDIT_ALERT_SENDING = "通知寄送中，還沒有結果";

/**
 * 寄贈金通知前先占位，做法同 budgets.ts 的 recordAlert。
 * claimed 是 false 代表已經通知過，或另一次檢查正在寄。
 */
export async function claimCreditPoolAlert(
  id: number,
  retry: boolean
): Promise<{ claimed: boolean; error: string | null }> {
  try {
    const { rows } = await getPool().query(
      `UPDATE costscale.credit_pools SET alerted_at = now(), alert_error = $2
        WHERE id = $1
          AND (alerted_at IS NULL
               OR ($3::boolean AND alert_error IS NOT NULL
                   AND (alert_error <> $2 OR alerted_at < now() - $4::interval)))
        RETURNING id`,
      [id, CREDIT_ALERT_SENDING, retry, MAIL_CLAIM_TIMEOUT]
    );
    return { claimed: rows.length > 0, error: null };
  } catch (err) {
    return { claimed: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 記下寄信結果：沒有 error＝已通知；有 error＝下一輪可以再寄。寫不進去回 false。 */
export async function markCreditPoolAlerted(id: number, error?: string): Promise<boolean> {
  try {
    await getPool().query(
      `UPDATE costscale.credit_pools SET alerted_at = now(), alert_error = $2 WHERE id = $1`,
      [id, error ?? null]
    );
    return true;
  } catch (err) {
    console.warn("[db] markCreditPoolAlerted failed:", err instanceof Error ? err.message : err);
    return false;
  }
}
