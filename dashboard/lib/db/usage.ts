/** 閘道用量彙總：總覽、專案花費、期間比較、匯出、未歸戶、軟體 × 模型。 */
import { markLoadFailed } from "@/lib/load-state";
import { perRequest } from "@/lib/request-cache";
import { taipeiDay } from "@/lib/range";
import { compareRanges } from "@/lib/usage-compare";
import { APP_VKEYS_SQL, getPool } from "./core";

export type UsageByModel = {
  model: string;
  spend: number;
  tokens: number;
};

export type UsageByApiKey = {
  apiKey: string;
  spend: number;
  tokens: number;
};

export type UsageSummary = {
  totalSpend: number;
  totalTokens: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheTokens: number;
  byModel: UsageByModel[];
  byApiKey: UsageByApiKey[];
  daily: { date: string; spend: number }[];
  available: boolean;
};

const emptySummary = (): UsageSummary => ({
  totalSpend: 0,
  totalTokens: 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalCacheTokens: 0,
  byModel: [],
  byApiKey: [],
  daily: [],
  available: false,
});

/**
 * 從 LiteLLM 自建的 "LiteLLM_SpendLogs" 表彙總日期範圍內的花費與 token。
 * 這張表由 LiteLLM 自己建立，Phase 1 環境下很可能還不存在（LiteLLM 容器
 * 沒起過、或還沒打過任何請求），也可能整個資料庫都連不上——任何錯誤一律
 * 降級為空集合結構，只 console.warn，不拋出。
 *
 * 加總在資料庫做完才拿回來：一次掃描同時算出總計、各模型、各金鑰、各日四組，
 * 不把整段期間的請求逐筆拉回來。
 */
export function getUsageSummary(from: Date, to: Date): Promise<UsageSummary> {
  return usageSummary(from.getTime(), to.getTime());
}

const usageSummary = perRequest(async (from: number, to: number): Promise<UsageSummary> => {
  try {
    const client = getPool();
    const result = await client.query(
      // 每日分桶用台北日（2026-09-12 起「本月」改台北時間，日界線一起改）；startTime 是 UTC，加 8 小時。
      // 花費相同的（免費模型都是 0）照最早出現的時間排，順序才不會每次重新整理都不一樣。
      `SELECT CASE WHEN GROUPING(model) = 0 THEN 'model'
                   WHEN GROUPING(api_key) = 0 THEN 'key'
                   WHEN GROUPING(day) = 0 THEN 'day'
                   ELSE 'total' END             AS grp,
              COALESCE(model, api_key, day)     AS name,
              COALESCE(SUM(spend), 0)::float8   AS spend,
              COALESCE(SUM(total_tokens), 0)      AS total_tokens,
              COALESCE(SUM(prompt_tokens), 0)     AS prompt_tokens,
              COALESCE(SUM(completion_tokens), 0) AS completion_tokens
         FROM (
           SELECT COALESCE(NULLIF("model", ''), '(未知模型)')   AS model,
                  COALESCE(NULLIF("api_key", ''), '(未知金鑰)') AS api_key,
                  to_char("startTime" + interval '8 hours', 'YYYY-MM-DD') AS day,
                  NULLIF("spend", 'NaN')::float8 AS spend,
                  "total_tokens" AS total_tokens,
                  "prompt_tokens" AS prompt_tokens,
                  "completion_tokens" AS completion_tokens,
                  "startTime" AS started
             FROM "LiteLLM_SpendLogs"
            WHERE "startTime" >= $1 AND "startTime" < $2
         ) logs
        GROUP BY GROUPING SETS ((model), (api_key), (day), ())
        ORDER BY MIN(started), name`,
      [new Date(from).toISOString(), new Date(to).toISOString()]
    );

    const summary: UsageSummary = { ...emptySummary(), available: true };
    for (const row of result.rows) {
      const spend = Number(row.spend) || 0;
      const tokens = Number(row.total_tokens) || 0;
      if (row.grp === "model") summary.byModel.push({ model: row.name, spend, tokens });
      else if (row.grp === "key") summary.byApiKey.push({ apiKey: row.name, spend, tokens });
      else if (row.grp === "day") summary.daily.push({ date: row.name, spend });
      else {
        summary.totalSpend = spend;
        summary.totalTokens = tokens;
        summary.totalInputTokens = Number(row.prompt_tokens) || 0;
        summary.totalOutputTokens = Number(row.completion_tokens) || 0;
      }
    }
    summary.byModel.sort((a, b) => b.spend - a.spend);
    summary.byApiKey.sort((a, b) => b.spend - a.spend);
    summary.daily.sort((a, b) => a.date.localeCompare(b.date));
    return summary;
  } catch (err) {
    console.warn(
      "[db] getUsageSummary failed, degrading to empty result:",
      err instanceof Error ? err.message : err
    );
    return markLoadFailed(emptySummary());
  }
});

export type SubscriptionCallRow = { apiKey: string; model: string; calls: number; tokens: number };

/**
 * 軟體經過閘道、走訂閱（`sub-` 開頭的模型）的成功次數與 token，依金鑰與模型分。
 * 訂閱的花費記成 0，照金額排的清單看不到它，所以另外查。
 */
export async function getSubscriptionCalls(from: Date, to: Date): Promise<SubscriptionCallRow[]> {
  try {
    const { rows } = await getPool().query(
      `SELECT COALESCE(NULLIF(api_key, ''), '(未知金鑰)') AS api_key, model_group,
              COUNT(*) AS calls, COALESCE(SUM(total_tokens), 0) AS tokens
         FROM "LiteLLM_SpendLogs"
        WHERE "startTime" >= $1 AND "startTime" < $2
          AND model_group LIKE 'sub-%' AND status IS DISTINCT FROM 'failure'
        GROUP BY 1, 2
        ORDER BY 4 DESC, 1, 2`,
      [from.toISOString(), to.toISOString()]
    );
    return rows.map((r) => ({
      apiKey: String(r.api_key),
      model: String(r.model_group),
      calls: Number(r.calls) || 0,
      tokens: Number(r.tokens) || 0,
    }));
  } catch (err) {
    console.warn("[db] getSubscriptionCalls failed:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
}

export type ProjectSpendRow = {
  /** CostScale 這邊的名字，等於虛擬金鑰別名。 */
  app: string;
  /** App Hub 看板上的專案名。沒填就是 null，看板無從對應。 */
  boardProjectName: string | null;
  /** 經閘道的花費，逐筆精確，含所有供應商（Google、Groq、OpenRouter、訂閱）。 */
  gatewayUsd: number;
  gatewayTwd: number;
  gatewayTokens: number;
  /** GCP 帳單側。沒填任何標籤就是 null，代表無從歸戶，不是零。多個標籤已加總。 */
  billingGrossTwd: number | null;
  billingNetTwd: number | null;
};

/**
 * 每個軟體的本期花費，供 App Hub 的專案卡使用。
 *
 * **兩個數字不可相加。** 這是這支函式最容易被誤用的地方：
 *   gateway 是「經閘道的所有請求」，含 Google 也含 Groq、OpenRouter、訂閱
 *   billing 是「Google 實際收的錢」，含經閘道的也含專案直連 Vertex 的
 * 兩者在「經閘道打 Google」這一段是重疊的，相加會把那段算兩次。
 * 所以回傳時分開兩欄，呼叫端要自己決定顯示哪一個，不提供合計。
 *
 * billing 欄位為 null 與為 0 的意思不同：null 是「沒填對應，無從歸戶」，
 * 0 是「有對應但這期沒有費用」。介面不可把兩者都畫成 0。
 */
export async function getSpendByProject(
  from: Date,
  to: Date,
  fx: number
): Promise<ProjectSpendRow[]> {
  try {
    const client = getPool();
    const [apps, gateway, billing] = await Promise.all([
      client.query(
        `SELECT name, vkey_id, retired_vkey_ids, board_project_name, billing_client_ids
           FROM costscale.apps WHERE status = 'active' ORDER BY name`
      ),
      client.query(
        `SELECT "api_key" k, COALESCE(SUM("spend"),0)::float8 s,
                COALESCE(SUM("total_tokens"),0)::bigint t
           FROM "LiteLLM_SpendLogs"
          WHERE "startTime" >= $1 AND "startTime" < $2
          GROUP BY "api_key"`,
        [from.toISOString(), to.toISOString()]
      ),
      client.query(
        `SELECT client_id, SUM(gross)::float8 g, SUM(net)::float8 n
           FROM costscale.billing_daily WHERE day >= $1 AND day < $2
          GROUP BY client_id`,
        [taipeiDay(from), taipeiDay(to)]
      ),
    ]);

    const byKey = new Map(gateway.rows.map((r) => [r.k, r]));
    const byClient = new Map(billing.rows.map((r) => [r.client_id, r]));

    return apps.rows.map((a) => {
      // 現用金鑰 ＋ 換掉的舊金鑰都要算進來。只算現用的話，
      // 一換金鑰這個軟體過去的花費就整批掉進「未歸戶」——
      // 數字不會消失，但會歸錯地方，而且沒有任何錯誤訊息（2026-08-26）。
      const keys: string[] = [a.vkey_id, ...(a.retired_vkey_ids ?? [])].filter(
        (k): k is string => typeof k === "string" && k.length > 0
      );
      let usd = 0;
      let tokens = 0;
      for (const k of keys) {
        const row = byKey.get(k);
        usd += Number(row?.s) || 0;
        tokens += Number(row?.t) || 0;
      }
      // 一個軟體可能有多個歷史帳單標籤（改過名的專案，舊標籤留在歷史帳單裡），
      // 所以要把所有標籤的金額加起來，不是取第一個。
      const labels: string[] = a.billing_client_ids ?? [];
      const hasLabels = labels.length > 0;
      let gross = 0;
      let net = 0;
      for (const label of labels) {
        const b = byClient.get(label);
        gross += Number(b?.g) || 0;
        net += Number(b?.n) || 0;
      }
      return {
        app: a.name,
        boardProjectName: a.board_project_name,
        gatewayUsd: usd,
        gatewayTwd: usd * fx,
        gatewayTokens: tokens,
        billingGrossTwd: hasLabels ? gross : null,
        billingNetTwd: hasLabels ? net : null,
      };
    });
  } catch (err) {
    console.warn(
      "[db] getSpendByProject failed, degrading to empty list:",
      err instanceof Error ? err.message : err
    );
    return markLoadFailed([]);
  }
}

// ── 期間比較與月底推估（2026-08-25，D-4／D-5）────────────────────────

/**
 * 跟上一期比，以及本月推估。
 *
 * 為什麼需要：原本所有統計格都是絕對值。
 * **成本管理最重要的訊號是變化，不是水位**——
 * 「本月 NT$1,234」沒有「上月 NT$890、＋38%」有用，
 * 而預算告警是撞到門檻才響，撞之前沒有任何軌跡。
 *
 * 推估只在「查詢區間包含今天」時才給。看的是已經結束的月份時，
 * 推估沒有意義，硬要給只會讓人以為那是預測。
 *
 * 推估法是**已發生天數的線性外推**，不是移動平均或迴歸：
 * 用量的形狀受工作日與專案節奏影響，樣本又只有一個月，
 * 套複雜模型只會得到一個看起來比較精緻但一樣不準的數字。
 * 線性外推至少講得清楚它假設了什麼。
 */
export type SpendTrend = {
  currentTwd: number;
  previousTwd: number;
  /** 相對上一期的變化百分比；上一期為 0 時給 null（除以零沒有意義）。 */
  deltaPct: number | null;
  /** 區間已經過的天數與總天數。 */
  daysElapsed: number;
  daysTotal: number;
  /** 依已發生天數線性外推的區間總額；區間不含今天時為 null。 */
  projectedTwd: number | null;
  /** 跟哪一段比的說明文字；查詢失敗時是空字串。 */
  compareLabel: string;
};

export async function getSpendTrend(
  from: Date,
  to: Date,
  fxRate: number
): Promise<SpendTrend> {
  const empty: SpendTrend = {
    currentTwd: 0, previousTwd: 0, deltaPct: null,
    daysElapsed: 0, daysTotal: 0, projectedTwd: null, compareLabel: "",
  };
  try {
    const client = getPool();
    const spanMs = to.getTime() - from.getTime();
    const compare = compareRanges(from, to, new Date());

    const sumSpend = async (a: Date, b: Date): Promise<number> => {
      const { rows } = await client.query<{ spend: string }>(
        `SELECT COALESCE(sum("spend"), 0)::text AS spend
           FROM "LiteLLM_SpendLogs"
          WHERE "startTime" >= $1 AND "startTime" < $2`,
        // startTime 不帶時區、內容是 UTC：傳日期物件會變成 node 當地的時刻，要先轉成 UTC 字串。
        [a.toISOString(), b.toISOString()]
      );
      return Number(rows[0]?.spend ?? 0) * fxRate;
    };

    const currentTwd = await sumSpend(compare.current.from, compare.current.to);
    const previousTwd = await sumSpend(compare.previous.from, compare.previous.to);
    const deltaPct =
      previousTwd > 0 ? ((currentTwd - previousTwd) / previousTwd) * 100 : null;

    const dayMs = 86_400_000;
    const daysTotal = Math.max(1, Math.round(spanMs / dayMs));
    const now = Date.now();
    const includesToday = now >= from.getTime() && now < to.getTime();
    const daysElapsed = includesToday
      ? Math.max(1, Math.ceil((now - from.getTime()) / dayMs))
      : daysTotal;
    const projectedTwd =
      includesToday && daysElapsed > 0
        ? (currentTwd / daysElapsed) * daysTotal
        : null;

    return {
      currentTwd, previousTwd, deltaPct, daysElapsed, daysTotal, projectedTwd,
      compareLabel: compare.label,
    };
  } catch (err) {
    console.warn("[db] getSpendTrend failed:", err instanceof Error ? err.message : err);
    return markLoadFailed(empty);
  }
}

// ── Phase 4：報表匯出 ───────────────────────────────────────────────

export type UsageExportRow = {
  day: string;
  source: string;
  app: string;
  model: string;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  spend_usd: number;
  cost_basis: string;
};

/**
 * 匯出用的逐日明細，合併兩個來源。
 *
 * 兩者的金額性質不同，所以另立 cost_basis 欄標明，不要讓讀報表的人
 * 把估算值當成實際帳單金額加總。
 */
export async function getUsageExportRows(from: Date, to: Date): Promise<UsageExportRow[]> {
  // 閘道改打到「監控專案以外」的那一天（YYYY-MM-DD）。多數安裝只有一個專案，不必設，
  // 監控量一律含經閘道；有換過專案才設，從那天起監控量就不含閘道。
  const movedDay = process.env.VERTEX_GATEWAY_MOVED_DAY?.trim() ?? "";
  const moved = /^\d{4}-\d{2}-\d{2}$/.test(movedDay) ? movedDay : null;
  const out: UsageExportRow[] = [];
  const client = getPool();

  try {
    const { rows } = await client.query(
      // startTime 是 UTC，加 8 小時才是台北日，跟畫面上其他數字一致。
      // 一把金鑰只對到一個軟體，避免 JOIN 後同一筆請求被加總兩次。
      `WITH keymap AS (
         SELECT DISTINCT ON (k) k AS api_key, a.name
           FROM costscale.apps a, unnest(${APP_VKEYS_SQL}) AS k
          WHERE k IS NOT NULL
          ORDER BY k, a.id
       )
       SELECT to_char(s."startTime" + interval '8 hours', 'YYYY-MM-DD') AS day,
              COALESCE(a.name, ${KEY_ALIAS_SQL}, '(未對應)') AS app,
              COALESCE(NULLIF(s.model, ''), '(未知模型)') AS model,
              COUNT(*)::int                             AS calls,
              COALESCE(SUM(s.prompt_tokens), 0)::bigint     AS input_tokens,
              COALESCE(SUM(s.completion_tokens), 0)::bigint AS output_tokens,
              COALESCE(SUM(s.total_tokens), 0)::bigint      AS total_tokens,
              COALESCE(SUM(s.spend), 0)::float8             AS spend_usd
         FROM "LiteLLM_SpendLogs" s
         LEFT JOIN keymap a ON a.api_key = s.api_key
        WHERE s."startTime" >= $1 AND s."startTime" < $2
        GROUP BY 1, 2, 3
        ORDER BY 1, 2, 3`,
      [from.toISOString(), to.toISOString()]
    );
    for (const r of rows) {
      out.push({
        day: r.day,
        source: "閘道",
        app: r.app,
        model: r.model,
        calls: Number(r.calls),
        input_tokens: Number(r.input_tokens),
        output_tokens: Number(r.output_tokens),
        total_tokens: Number(r.total_tokens),
        spend_usd: Number(r.spend_usd),
        cost_basis: "閘道實際計價",
      });
    }
  } catch (err) {
    console.warn("[db] export gateway rows failed:", err instanceof Error ? err.message : err);
    markLoadFailed(out);
  }

  try {
    const { rows } = await client.query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day,
              model,
              SUM(invocations)::bigint   AS calls,
              SUM(input_tokens)::bigint  AS input_tokens,
              SUM(output_tokens)::bigint AS output_tokens,
              SUM(tokens)::bigint        AS total_tokens,
              SUM(est_cost)::float8      AS spend_usd
         FROM costscale.gcp_usage
        WHERE day >= $1::date AND day < $2::date
        GROUP BY 1, 2
        ORDER BY 1, 2`,
      [taipeiDay(from), taipeiDay(to)]
    );
    for (const r of rows) {
      out.push({
        day: r.day,
        source: "Vertex 用量",
        // GCP 監控只到模型層級，分不出哪個軟體。留空會被誤讀成漏資料，寫明原因。
        app: !moved || r.day < moved ? "(專案總量，含經閘道，未分軟體)" : "(專案總量，不含閘道，未分軟體)",
        model: r.model,
        calls: Number(r.calls),
        input_tokens: Number(r.input_tokens),
        output_tokens: Number(r.output_tokens),
        total_tokens: Number(r.total_tokens),
        spend_usd: Number(r.spend_usd),
        cost_basis: "依價目表估算",
      });
    }
  } catch (err) {
    console.warn("[db] export gcp rows failed:", err instanceof Error ? err.message : err);
    markLoadFailed(out);
  }

  out.sort((a, b) => a.day.localeCompare(b.day) || a.source.localeCompare(b.source));
  return out;
}

// ── 未歸戶的閘道用量（2026-08-23）───────────────────────────────────
//
// 為什麼要有這一段：getSpendByProject 只走 apps 那張表，任何對不回軟體的
// 請求都被靜靜丟掉。介面上看起來「四個軟體的用量就是全部」，其實不是——
// 實測全期間有 286 次、684,646 tokens 落在四個軟體之外。
// 那些不是漏記的正式流量（是開發驗證），但**看不見**這件事本身就是缺陷：
// 下次真的有東西在偷打，一樣不會有人發現。
//
// 閘道是金鑰認證的，所以身分不是 IP 而是金鑰。已撤銷的金鑰在 /key/list 上
// 早就不存在，但別名還留在 SpendLogs 的 metadata 裡，仍然指認得出來。

/**
 * 金鑰別名。閘道的健康檢查（含「金鑰與模型」頁的「測試」）會用自己的內部別名記帳，
 * 它不是發出去又撤銷的金鑰，當成沒有別名，跟管理金鑰歸在同一類。
 */
const KEY_ALIAS_SQL = `NULLIF(s.metadata->>'user_api_key_alias', 'litellm-internal-health-check')`;

export type UnattributedKeyRow = {
  /** 金鑰別名。null 代表 master key（它沒有別名）。 */
  alias: string | null;
  calls: number;
  tokens: number;
  usd: number;
  lastAt: Date | null;
};

export type UnattributedUsage = {
  /** master key 直接打的。 */
  masterKey: { calls: number; tokens: number; usd: number; lastAt: Date | null };
  /** 曾經發出、現在已撤銷的金鑰，依 token 由多到少。 */
  retired: UnattributedKeyRow[];
  totalCalls: number;
  totalTokens: number;
  totalUsd: number;
};

const emptyUnattributed = (): UnattributedUsage => ({
  masterKey: { calls: 0, tokens: 0, usd: 0, lastAt: null },
  retired: [],
  totalCalls: 0,
  totalTokens: 0,
  totalUsd: 0,
});

export async function getUnattributedUsage(from: Date, to: Date): Promise<UnattributedUsage> {
  try {
    const client = getPool();
    const { rows } = await client.query(
      `SELECT ${KEY_ALIAS_SQL} AS alias,
              count(*)::int                            AS calls,
              COALESCE(SUM(s.total_tokens), 0)::bigint AS tokens,
              COALESCE(SUM(s.spend), 0)::float8        AS usd,
              (MAX(s."startTime") AT TIME ZONE 'UTC')  AS last_at
         FROM "LiteLLM_SpendLogs" s
         LEFT JOIN costscale.apps a
                ON s.api_key = ANY(${APP_VKEYS_SQL})
        WHERE a.id IS NULL
          AND s."startTime" >= $1 AND s."startTime" < $2
        GROUP BY 1
        ORDER BY tokens DESC`,
      [from.toISOString(), to.toISOString()]
    );

    const out = emptyUnattributed();
    for (const r of rows) {
      const calls = Number(r.calls) || 0;
      const tokens = Number(r.tokens) || 0;
      const usd = Number(r.usd) || 0;
      const lastAt = r.last_at ? new Date(r.last_at as string) : null;
      out.totalCalls += calls;
      out.totalTokens += tokens;
      out.totalUsd += usd;
      if (r.alias == null) {
        out.masterKey = { calls, tokens, usd, lastAt };
      } else {
        out.retired.push({ alias: String(r.alias), calls, tokens, usd, lastAt });
      }
    }
    return out;
  } catch (err) {
    console.warn("[db] getUnattributedUsage failed:", err instanceof Error ? err.message : err);
    return markLoadFailed(emptyUnattributed());
  }
}

/**
 * 每個部署名最近 N 天經閘道被呼叫幾次（2026-10-21）。
 * 給「模型快停用」橫幅用：沒人在用的模型到期，處理方式是移除部署，而不是趕著換模型。
 * 查詢失敗回 null，**不能回空物件**——空物件會被讀成「全部 0 次、可以放心移除」。
 */
export async function countRecentCalls(
  modelNames: string[],
  days = 30
): Promise<Record<string, number> | null> {
  if (modelNames.length === 0) return {};
  try {
    const { rows } = await getPool().query(
      `SELECT model_group, COUNT(*)::int AS n
         FROM "LiteLLM_SpendLogs"
        WHERE model_group = ANY($1)
          AND "startTime" >= now() - ($2 || ' days')::interval
        GROUP BY model_group`,
      [modelNames, String(days)]
    );
    const out: Record<string, number> = Object.fromEntries(modelNames.map((m) => [m, 0]));
    for (const r of rows) out[r.model_group] = Number(r.n);
    return out;
  } catch (err) {
    console.warn("[db] countRecentCalls failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

// ── 軟體 × 模型 用量（換模型試算、思考 token 佔比共用） ─────────────────

export type AppModelUsageRow = {
  appId: number;
  appName: string;
  /** 實際打到的底層模型，例如 vertex_ai/gemini-3.1-flash-lite */
  model: string;
  /** 部署名（model_group），例如 gemini-lite-paid；沒有記到部署名的舊紀錄為空字串 */
  modelGroup: string;
  calls: number;
  promptTokens: number;
  /** 快取命中的輸入 token（已包含在 promptTokens 內） */
  cachedPromptTokens: number;
  /** 已包含思考 token */
  completionTokens: number;
  reasoningTokens: number;
  /** 紀錄裡有 reasoning_tokens 這個鍵的列數；0 代表這個模型沒有回報思考量 */
  reasoningReportedCalls: number;
  spendUsd: number;
  /** 閘道記下的思考費用；沒有就是 0 */
  reasoningCostUsd: number;
};

export type AppModelUsage = {
  days: number;
  rows: AppModelUsageRow[];
  /** 查詢失敗。失敗時 rows 是空的，**不能**讀成「這段期間沒有用量」。 */
  error: string | null;
};

/**
 * 每個啟用中的軟體（含舊金鑰）在過去 N 天，依「實際模型 × 部署名」彙總的用量。
 * 只讀 SpendLogs；有花費或有 token 的列才回傳。
 */
export async function getAppModelUsage(days = 30): Promise<AppModelUsage> {
  const d = Number.isFinite(days) && days > 0 ? Math.min(Math.floor(days), 366) : 30;
  try {
    const { rows } = await getPool().query(
      `WITH keys AS (
         SELECT a.id, a.name, k AS api_key
           FROM costscale.apps a,
                unnest(${APP_VKEYS_SQL}) AS k
          WHERE a.status = 'active' AND a.vkey_id IS NOT NULL
       )
       SELECT keys.id, keys.name, s.model, COALESCE(s.model_group, '') AS model_group,
              COUNT(*)::int AS calls,
              COALESCE(SUM(s.prompt_tokens), 0)::float8 AS prompt_tokens,
              COALESCE(SUM(COALESCE((s.metadata->'usage_object'->'prompt_tokens_details'->>'cached_tokens')::bigint, 0)), 0)::float8 AS cached_tokens,
              COALESCE(SUM(s.completion_tokens), 0)::float8 AS completion_tokens,
              COALESCE(SUM(COALESCE((s.metadata->'usage_object'->'completion_tokens_details'->>'reasoning_tokens')::bigint, 0)), 0)::float8 AS reasoning_tokens,
              COUNT(*) FILTER (WHERE s.metadata->'usage_object'->'completion_tokens_details' ? 'reasoning_tokens')::int AS reasoning_calls,
              COALESCE(SUM(s.spend), 0)::float8 AS spend_usd,
              COALESCE(SUM(COALESCE((s.metadata->'cost_breakdown'->>'reasoning_cost')::float8, 0)), 0)::float8 AS reasoning_cost_usd
         FROM "LiteLLM_SpendLogs" s
         JOIN keys ON keys.api_key = s.api_key
        WHERE s."startTime" >= now() - make_interval(days => $1::int)
        GROUP BY keys.id, keys.name, s.model, COALESCE(s.model_group, '')
        ORDER BY keys.name, spend_usd DESC`,
      [d]
    );
    return {
      days: d,
      error: null,
      rows: rows.map((r) => ({
        appId: Number(r.id),
        appName: r.name,
        model: r.model ?? "",
        modelGroup: r.model_group,
        calls: Number(r.calls),
        promptTokens: Number(r.prompt_tokens),
        cachedPromptTokens: Number(r.cached_tokens),
        completionTokens: Number(r.completion_tokens),
        reasoningTokens: Number(r.reasoning_tokens),
        reasoningReportedCalls: Number(r.reasoning_calls),
        spendUsd: Number(r.spend_usd),
        reasoningCostUsd: Number(r.reasoning_cost_usd),
      })),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[db] getAppModelUsage failed:", message);
    return markLoadFailed({ days: d, rows: [], error: message });
  }
}
