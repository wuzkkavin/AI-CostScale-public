/** 訂閱划不划算：單位成本比較與訂閱省下的金額。 */
import { isLoadFailed, markLoadFailed } from "@/lib/load-state";
import { ANTHROPIC_PRICES, OPENAI_PRICES, toApiEquivalent, type ModelPrice, type UsageRow } from "@/lib/pricing";
import { taipeiDay } from "@/lib/range";
import { getPool } from "./core";
import { getSettings } from "./settings";
import { monthlyTwdOf } from "./subscriptions";

// ── 單位成本比較（2026-08-25，D-3）────────────────────────────────────

/**
 * 訂閱與付費 API 的每百萬 token 等效成本。
 *
 * 這是整套軟體最終要回答的問題：**訂閱划不划算**。
 * 在此之前系統只知道「API 花了多少錢」與「訂閱月費多少」，
 * 兩者單位不同（金額 vs 金額），沒有共同的分母，所以無法比較。
 *
 * 三個必須講清楚的限制，不要在介面上藏起來：
 *
 * 1. **兩條訂閱各自有不同的 token 來源，不要只看一張表。**
 *    Codex 走 `cli_session_usage`（收集器讀 session 檔）；
 *    Claude Code 走 `otel_usage`（遙測，每次推論回報一筆）。
 *    2026-08-25 第一版只查了 `cli_session_usage`，就下結論說
 *    「Claude 只有百分比、沒有 token」——**那是看錯表**。
 *    ratelimit 表頭那條確實只有百分比，但遙測那條有完整 token 數。
 *    Google One 才是真的沒有：它根本不是 AI 訂閱。
 * 2. **token 數含大量快取讀取。** 實測某一輪 94.6% 是 cached input。
 *    API 那側快取讀取也比較便宜，所以這個比較偏樂觀——
 *    它回答的是「同樣的 token 量」，不是「同樣的錢買到的價值」。
 * 3. **視窗是資料實際涵蓋的期間**，不是日曆月。session 的 token 是
 *    累計值、會跨月，硬切成「本月」會重複計算。所以改成用整個資料視窗，
 *    月費按視窗天數等比例折算。視窗會顯示在介面上。
 */
export type UnitCostRow = {
  label: string;
  /**
   * 這一列自己的資料視窗（2026-09-07 加）。
   *
   * 原本全部共用一個「整張 cli_session_usage 的 min/max」。
   * 加進 Claude Code 的本機紀錄之後那個視窗從 2026-07-29 往前拉到 05-29，
   * 而 Codex 的 token 沒有變——月費按天數折算的結果是
   * **Codex 的單位成本被灌水 2.5 倍**，而且畫面上看不出來。
   *
   * 每一條訂閱各自量各自的涵蓋期間才是對的語意，
   * 閘道那一列本來就這樣做（它把自己的視窗寫在 note 裡）。
   */
  windowFrom: string | null;
  windowTo: string | null;
  windowDays: number;
  /** 該期間的成本（TWD） */
  costTwd: number;
  /** 該期間的 token 數；null 表示量不到 */
  tokens: number | null;
  /** 每百萬 token 的台幣成本；null 表示算不出來 */
  twdPerMTok: number | null;
  /** 算不出來時的原因，或需要提醒的限制 */
  note: string | null;
  /**
   * 其中屬於「快取讀取」的 token（2026-08-27）。
   * 兩條訂閱通道的 token 有九成以上是這種，而快取讀取代表的是
   * 「同一段內容被重複送進模型」，不是新產出的工作量。
   * 只看含快取的總量會把單位成本壓得非常低——那個數字沒有錯，
   * 但它回答的不是「這個訂閱幫我做了多少事」。
   */
  cachedTokens: number | null;
  /** 扣掉快取讀取之後的 token（新內容）。 */
  freshTokens: number | null;
  /** 只用新內容 token 算的每百萬成本，是同一件事的悲觀邊界。 */
  twdPerMTokFresh: number | null;
};

export type UnitEconomics = {
  windowFrom: string | null;
  windowTo: string | null;
  windowDays: number;
  rows: UnitCostRow[];
};

/**
 * 訂閱服務名稱 → `cli_session_usage.source`。
 * 只列真的量得到 token 的。故意做成明表而不是猜字串比對：
 * 猜錯的話會把某個訂閱的成本除到別人的 token 上，而且沒有人看得出來。
 */
const SUB_TOKEN_SOURCE: Record<string, { table: "cli" | "otel"; source: string }> = {
  ChatGPT: { table: "cli", source: "codex-cli" },
  // 2026-09-07 從 otel 換成本機會話紀錄。**遙測那條漏掉六成。**
  // 同一個時間視窗實測（08-20 起）：遙測 67.2 億、本機紀錄 170.7 億，
  // 本機是遙測的 2.54 倍；而遙測開通之前（05-29 至 08-19）的 266.6 億完全沒有。
  // 漏的痕跡：claude-fable-5 在本機同期有 5.63 億 token，
  // 而 otel_usage 裡連這個模型都沒出現過——整批 session 沒回報。
  // 推測是那些 session 啟動時沒帶到 OTLP 環境變數（**假設**，未查證）。
  // 本機紀錄不依賴任何環境變數有沒有設對，是第一手資料。
  Claude: { table: "cli", source: "claude-code-local" },
};

export async function getUnitEconomics(fxRate: number): Promise<UnitEconomics> {
  const empty: UnitEconomics = { windowFrom: null, windowTo: null, windowDays: 0, rows: [] };
  try {
    const client = getPool();

    // 資料視窗：CLI session 實際涵蓋的期間。
    //
    // **兩端要帶時分、天數要含小數。**（2026-08-26 修）原本印兩個日期
    // 「2026-07-28 至 2026-08-26」再配 EXTRACT(DAY ...) 的 28 天，
    // 讀的人數日期會得到 30，跟旁邊的 28 對不起來——實際跨距是
    // 28 天 15 小時 41 分，日期部分被整數截掉了。截掉的那 0.65 天
    // 還會讓下面的期間成本低估約 2%，因為月費是按天數等比例折算的。
    //
    // 時區用台北，與站上其他顯示一致（免費額度那格也是台北日界線）。
    // startedAt 是原始 timestamptz，底下兩個查詢直接拿它當下界，
    // 不要再截成日期——截了就會跟這裡顯示的視窗差半天到一天。
    const { rows: win } = await client.query<{
      f: string | null; t: string | null; d: string; fts: string | null; fday: string | null;
    }>(
      `SELECT to_char(min(started_at)    AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') AS f,
              to_char(max(last_event_at) AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') AS t,
              GREATEST(0.01, EXTRACT(EPOCH FROM max(last_event_at) - min(started_at)) / 86400)::text AS d,
              min(started_at)::text AS fts,
              to_char(min(started_at) AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD') AS fday
         FROM costscale.cli_session_usage`
    );
    const windowFrom = win[0]?.f ?? null;
    const windowTo = win[0]?.t ?? null;
    const windowDays = Number(win[0]?.d ?? 0) || 0;
    const windowStartTs = win[0]?.fts ?? null;
    const windowStartDay = win[0]?.fday ?? null;
    if (!windowFrom || !windowStartTs || !windowStartDay || windowDays <= 0) return empty;

    const { rows: byCli } = await client.query<{ source: string; tokens: string; cached: string }>(
      `SELECT source,
              COALESCE(sum(total_tokens), 0)::text        AS tokens,
              COALESCE(sum(cached_input_tokens), 0)::text AS cached
         FROM costscale.cli_session_usage GROUP BY source`
    );
    // 遙測那側只取視窗內的事件——otel_usage 是逐筆事件（有 received_at），
    // 不像 cli_session_usage 是累計快照，所以這裡可以、也應該用時間切。
    const { rows: byOtel } = await client.query<{ source: string; tokens: string; cached: string }>(
      `SELECT source,
              COALESCE(sum(input_tokens + output_tokens + cache_read + cache_write), 0)::text AS tokens,
              COALESCE(sum(cache_read), 0)::text AS cached
         FROM costscale.otel_usage
        WHERE received_at >= $1::timestamptz
        GROUP BY source`,
      [windowStartTs]
    );
    const cliTokens = new Map(
      byCli.map((r) => [r.source, { total: Number(r.tokens), cached: Number(r.cached) }])
    );
    const otelTokens = new Map(
      byOtel.map((r) => [r.source, { total: Number(r.tokens), cached: Number(r.cached) }])
    );

    // 每個來源自己的資料視窗（2026-09-07）。
    // 兩張表分開量：cli 看 started_at／last_event_at，otel 看 received_at。
    // 天數帶小數，理由同上面那段（整數會跟顯示的日期對不起來）。
    type Win = { from: string; to: string; days: number };
    const srcWindow = new Map<string, Win>();
    const winSql = (table: string, startCol: string, endCol: string) =>
      `SELECT source,
              to_char(min(${startCol}) AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') AS f,
              to_char(max(${endCol})   AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') AS t,
              GREATEST(0.01, EXTRACT(EPOCH FROM max(${endCol}) - min(${startCol})) / 86400)::text AS d
         FROM ${table} GROUP BY source`;
    for (const [table, sc, ec, prefix] of [
      ["costscale.cli_session_usage", "started_at", "last_event_at", "cli"],
      ["costscale.otel_usage", "received_at", "received_at", "otel"],
    ] as const) {
      const { rows: ws } = await client.query<{ source: string; f: string; t: string; d: string }>(
        winSql(table, sc, ec)
      );
      for (const w of ws) {
        srcWindow.set(`${prefix}:${w.source}`, {
          from: w.f,
          to: w.t,
          days: Number(w.d) || 0,
        });
      }
    }

    const settings = await getSettings();
    const markupPct = Number(settings.fx_markup_pct) || 0;
    const { rows: subs } = await client.query<{
      service: string; fee: string; tax_pct: string; currency: string;
      billing_cycle: string; overseas: boolean | null;
    }>(
      `SELECT service, fee, tax_pct, currency, billing_cycle, overseas
         FROM costscale.subscriptions WHERE status = 'active' ORDER BY id`
    );

    const rows: UnitCostRow[] = [];
    for (const sub of subs) {
      // 入稅、折月、換匯、加國外交易服務費全在 monthlyTwdOf 裡（db/init/30、32）。
      const monthlyTwd = monthlyTwdOf({
        fee: Number(sub.fee) || 0,
        taxPct: Number(sub.tax_pct) || 0,
        cycle: String(sub.billing_cycle),
        currency: String(sub.currency),
        overseas: sub.overseas,
        fxWithMarkup: fxRate,
        markupPct,
      });

      const mapping = SUB_TOKEN_SOURCE[sub.service];
      const win = mapping ? srcWindow.get(`${mapping.table}:${mapping.source}`) ?? null : null;
      // 月費按「這條訂閱自己的資料視窗」折算，30 天為一個月。
      //
      // **量不到 token 的訂閱不折算，直接列月費。**
      // 它沒有資料來源，套任何視窗都是任意的——原本退回整體視窗，
      // 而整體視窗會隨著別條訂閱的資料範圍變動：9/7 加進 Claude 的本機紀錄之後
      // 從 38 天變成 101 天，Google One 的「該期間成本」就跟著從約 360 變成 912，
      // 而它本身什麼都沒變。列月費至少是一個有定義的數字。
      const hasWindow = win !== null;
      const rowFrom = hasWindow ? win.from : null;
      const rowTo = hasWindow ? win.to : null;
      const rowDays = hasWindow ? win.days : 0;
      const costTwd = hasWindow ? (monthlyTwd * rowDays) / 30 : monthlyTwd;

      const usage = mapping
        ? (mapping.table === "cli" ? cliTokens : otelTokens).get(mapping.source) ?? null
        : null;
      const tokens = usage ? usage.total : null;
      if (tokens && tokens > 0) {
        // 快取讀取不是新產出的工作量，扣掉之後才是「這個訂閱實際幫我做了多少事」。
        // 兩個數字都給：含快取的是樂觀邊界、只算新內容的是悲觀邊界，
        // 真實價值在兩者之間。只給一個的話，給哪一個都是在替使用者做結論。
        const cachedTokens = usage ? usage.cached : 0;
        const freshTokens = Math.max(0, tokens - cachedTokens);
        rows.push({
          label: sub.service,
          windowFrom: rowFrom,
          windowTo: rowTo,
          windowDays: rowDays,
          costTwd,
          tokens,
          twdPerMTok: (costTwd / tokens) * 1_000_000,
          note: "token 含大量快取讀取，比較偏樂觀",
          cachedTokens,
          freshTokens,
          twdPerMTokFresh: freshTokens > 0 ? (costTwd / freshTokens) * 1_000_000 : null,
        });
      } else {
        rows.push({
          label: sub.service,
          windowFrom: rowFrom,
          windowTo: rowTo,
          windowDays: rowDays,
          costTwd,
          tokens: null,
          twdPerMTok: null,
          note: mapping
            ? "這個視窗內沒有量到 token"
            : "不是 AI 訂閱，沒有 token 可歸戶；這一列列的是月費原價，沒有按天數折算",
          cachedTokens: null,
          freshTokens: null,
          twdPerMTokFresh: null,
        });
      }
    }

    // 對照組：閘道的模型計價。
    //
    // **這一列用它自己的視窗**，不是上面那個。閘道 2026-08-18 才開始記錄，
    // 硬套訂閱的視窗會變成「拿 7 天的花費配 26 天的標籤」——
    // 單價本身還是對的（分子分母同一批資料），但期間成本那一欄會低估。
    // 2026-08-25 第一版就是這樣錯的，使用者拿 GCP 帳單一對就對不上。
    //
    // 走訂閱的（sub- 開頭）不算：花費記 0、token 卻很多，算進來會把閘道單價壓低，
    // 而且同一批 token 已經算在上面訂閱那幾列（2026-12-24）。
    const { rows: gw } = await client.query<{
      spend: string; tokens: string; f: string | null; t: string | null; bill_from: string | null;
    }>(
      `SELECT COALESCE(sum("spend"), 0)::text AS spend,
              COALESCE(sum("total_tokens"), 0)::text AS tokens,
              to_char(min("startTime") + interval '8 hours', 'YYYY-MM-DD') AS f,
              to_char(max("startTime") + interval '8 hours', 'YYYY-MM-DD') AS t,
              to_char(min("startTime"), 'YYYY-MM-DD') AS bill_from
         FROM "LiteLLM_SpendLogs"
        WHERE COALESCE(model_group, '') NOT LIKE 'sub-%'`
    );
    const gwTokens = Number(gw[0]?.tokens ?? 0);
    const gwCostTwd = Number(gw[0]?.spend ?? 0) * fxRate;
    const gwWindow = gw[0]?.f ? `${gw[0].f} 起` : "無資料";

    // GCP 帳單的實付淨額。**牌價不等於帳單**——目前 Vertex 全額被試用抵免，
    // 實付是 0，所以「訂閱比 API 便宜幾倍」在現在的計費狀態下是誤導。
    // 這件事必須顯示，不能只給一個看起來很划算的倍數。
    // 「同期」要對的是**閘道自己的視窗**，不是訂閱那個。（2026-09-07 修）
    // 原本用整體視窗的起日，而整體視窗 9/7 加進 Claude 本機紀錄之後往前拉到 05-29，
    // 那會把閘道開始記錄（08-18）之前的 GCP 帳單也加進來，
    // 而註解裡寫的是「同期」——數字與說明會對不起來。
    // 畫面上的起訖是台北日；billing_daily.day 是 Google 帳單的 UTC 日，比對要用 UTC 日。
    const billFromDay = gw[0]?.bill_from ?? windowStartDay;
    const { rows: bill } = await client.query<{ gross: string; net: string }>(
      `SELECT COALESCE(sum(gross), 0)::text AS gross, COALESCE(sum(net), 0)::text AS net
         FROM costscale.billing_daily WHERE day >= $1::date`,
      [billFromDay]
    );
    const billGross = Number(bill[0]?.gross ?? 0);
    const billNet = Number(bill[0]?.net ?? 0);

    rows.push({
      label: "閘道模型牌價（對照）",
      windowFrom: gw[0]?.f ?? null,
      windowTo: gw[0]?.t ?? null,
      windowDays: 0, // 這一列的成本是實際加總，不按天數折算，所以天數不參與計算
      costTwd: gwCostTwd,
      tokens: gwTokens || null,
      twdPerMTok: gwTokens > 0 ? (gwCostTwd / gwTokens) * 1_000_000 : null,
      note:
        gwTokens > 0
          ? `${gwWindow} · 這是閘道的牌價，不是帳單；同期 GCP 實付 NT$${billNet.toFixed(0)}（原價 NT$${billGross.toFixed(0)}，差額是抵免）`
          : "沒有經閘道的付費用量",
      // 閘道這側沒有快取可扣：LiteLLM 自己的回應快取沒有啟用，
      // 上游也沒有回報 prompt cache（2026-08-27 實查 552 筆，
      // cache_hit 全是 False 或空，additional_usage_values 裡的
      // cached_tokens 與 cache_read_input_tokens 也都是 null）。
      // 所以這一列的樂觀值與悲觀值是同一個數字，不是漏算。
      cachedTokens: 0,
      freshTokens: gwTokens || null,
      twdPerMTokFresh: gwTokens > 0 ? (gwCostTwd / gwTokens) * 1_000_000 : null,
    });

    const result: UnitEconomics = { windowFrom, windowTo, windowDays, rows };
    return isLoadFailed(settings) ? markLoadFailed(result) : result;
  } catch (err) {
    console.warn("[db] getUnitEconomics failed:", err instanceof Error ? err.message : err);
    return markLoadFailed(empty);
  }
}

/**
 * 「訂閱省下多少」（2026-08-29）。
 *
 * 「快取的實際影響」回答的是單價，不是金額。真正的「省了多少」要拿
 * **實際用掉的 token × 官方 API 價目 − 訂閱月費**，而那需要一個比價基準，
 * 基準由使用者指定：Claude 一律 Opus 5、ChatGPT 是 terra 與 luna。
 *
 * 三個刻意的取捨，都寫在面板頁尾：
 *   1. OpenAI 用短脈絡價目（長脈絡是兩倍）——往低估的方向錯比較安全。
 *      Claude 4.6 之後官方整個 1M 上下文都是標準價，沒有這個問題（2026-09-10 讀官方頁）。
 *   2. 對不到型號的按使用者指定的一支補算，並把補了多少 token 顯示出來
 *      （2026-08-29 以前是給上下界，設計決定改成單一數字）。
 *   3. Codex 的 `input_tokens` 已含 `cached_input_tokens`，要相減，
 *      不然快取那一段會被按全價算兩次。
 */
export type SubscriptionSaving = {
  provider: string;
  /** 這期實際用掉的 token，含快取重讀。收不到用量時是 0。 */
  tokens: number;
  /**
   * 有月費但拿不到 token 的訂閱（例如 Google One／Gemini）。
   *
   * **這種一定要列出來，不能因為算不出來就整列消失。** 
   * 第一版把 Gemini 靜靜濾掉了，
   * 而合計的「省下」把它的月費也一起省略，等於高估。
   * 合計的月費含全部訂閱，省下＝有資料的 API 換算 − 全部月費，
   * 算出來偏保守；偏保守可以接受，靜靜漏掉不行。
   * 合計與結論由 lib/subs-value.ts 的 compareSubscriptions 計算，總覽與大屏共用；
   * 登記了 Claude 或 ChatGPT 但這段期間沒有用量的，這裡不會回傳，由那一支補上。
   */
  noDataReason: string | null;
  /** 若走 API 需付，台幣。 */
  apiTwd: number;
  /** 這期的訂閱月費，台幣。 */
  feeTwd: number;
  /** 型號對不到價目、按 fallback 補算的 token 量。 */
  fallbackTokens: number;
  /** 補算時用的是哪一支型號。 */
  fallbackPricedAs: string | null;
  models: string[];
};

export async function getSubscriptionSavings(
  from: Date,
  to: Date,
  fxRate: number
): Promise<SubscriptionSaving[]> {
  try {
    const client = getPool();
    const [otel, cli] = await Promise.all([
      // Claude Code 2026-09-07 從 otel_usage 換成本機會話紀錄（同 SUB_TOKEN_SOURCE）。
      // 遙測那條同期只收到約四成，兩個面板若各讀各的會互相打架。
      //
      // **這裡不要抄下面 Codex 那段的相減。** Codex 的 input_tokens 含 cached，
      // 要減掉才不會把快取按全價算兩次；Claude 的 input_tokens 與
      // cache_read_input_tokens 是**分開回報**的，減了會把新輸入算成負的。
      client.query(
        `SELECT model,
                COALESCE(SUM(input_tokens),0)        AS input,
                COALESCE(SUM(output_tokens),0)       AS output,
                COALESCE(SUM(cached_input_tokens),0) AS cache_read,
                COALESCE(SUM(cache_write_tokens),0)  AS cache_write,
                COALESCE(SUM(cache_write_1h_tokens),0) AS cache_write_1h
           FROM costscale.cli_session_usage
          WHERE source = 'claude-code-local' AND last_event_at >= $1 AND last_event_at < $2
          GROUP BY model`,
        [from, to]
      ),
      client.query(
        `SELECT model,
                COALESCE(SUM(input_tokens),0)        AS input_total,
                COALESCE(SUM(cached_input_tokens),0) AS cached,
                COALESCE(SUM(cache_write_tokens),0)  AS cache_write,
                COALESCE(SUM(output_tokens),0)       AS output
           FROM costscale.cli_session_usage
          WHERE source = 'codex-cli' AND last_event_at >= $1 AND last_event_at < $2
          GROUP BY model`,
        [from, to]
      ),
    ]);

    const claudeRows: UsageRow[] = otel.rows
      .map((r) => ({
        model: r.model as string | null,
        input: Number(r.input),
        output: Number(r.output),
        cacheRead: Number(r.cache_read),
        cacheWrite: Number(r.cache_write),
        // 寫入總數裡屬於 1 小時快取的部分，計價時按 2 倍輸入價（見 pricing.ts costOf）。
        cacheWrite1h: Number(r.cache_write_1h),
      }))
      .filter((r) => r.input + r.output + r.cacheRead + r.cacheWrite > 0);

    const codexRows: UsageRow[] = cli.rows
      .map((r) => ({
        model: r.model as string | null,
        // input_tokens 含 cached_input_tokens，相減才是「按全價計的新輸入」。
        input: Math.max(0, Number(r.input_total) - Number(r.cached)),
        output: Number(r.output),
        cacheRead: Number(r.cached),
        cacheWrite: Number(r.cache_write),
      }))
      .filter((r) => r.input + r.output + r.cacheRead + r.cacheWrite > 0);

    const settings = await getSettings();
    const markupPct = Number(settings.fx_markup_pct) || 0;
    const subs = await client.query(
      `SELECT service, fee, tax_pct, currency, billing_cycle, overseas
         FROM costscale.subscriptions WHERE status = 'active'`
    );

    // 這段期間**實際凍結**的扣款（2026-09-21）。
    //
    // 在這之前這裡一律用「現在的月費」去算任何月份，所以改一次價，
    // 回頭看上個月的比較也會跟著用新價（使用者問升級會不會影響舊金額時查出來的）。
    // 月費會變——升級、降級、漲價——而 subscription_charges 存的是
    // 當時真的扣了多少，那才是「那個月的成本」。
    //
    // 人工補的差額（source = 'manual'）一起算進來：它同樣是真的付出去的錢。
    // 扣款日是台北日，起訖也要換成台北日。台北月初是前一天 16:00Z，直接取日期的話，
    // 前月最後一天的扣款會算進這個月，這個月最後一天的反而漏掉。
    const fromDay = taipeiDay(from);
    const toDay = taipeiDay(to);
    const charged = await client.query(
      `SELECT s.service, COALESCE(SUM(c.amount_twd), 0) AS twd, COUNT(*) AS n
         FROM costscale.subscription_charges c
         JOIN costscale.subscriptions s ON s.id = c.sub_id
        WHERE c.charged_on >= $1::date AND c.charged_on < $2::date
        GROUP BY s.service`,
      [fromDay, toDay]
    );
    const chargedOf = new Map<string, number>();
    for (const r of charged.rows) chargedOf.set(String(r.service), Number(r.twd) || 0);

    // 區間內沒有扣款紀錄時要用的「當時方案價」（2026-09-21）。
    //
    // 在這之前這裡退回的是 **subscriptions.fee，也就是現在的月費**。
    // 那代表升級之後回頭看「最近七天」或任何不含扣款日的區間，
    // 升級前的日子會被用升級後的價格解釋——跟上面那段剛修掉的問題是同一個，
    // 只是躲在 else 分支裡，所以 2026-09-21 那一輪沒有一起修到。
    //
    // 取的是**區間開始之前最近一筆自動扣款**的 fee。三個刻意的選擇：
    //   1. 只看 source = 'auto'。人工補的是升級差額、漏記的一筆，
    //      金額不是月費；拿它當月費會讓那段期間的成本暴增。
    //   2. 比的是 from 不是 to。要的是「這段期間開始時，方案價是多少」。
    //   3. 幣別與週期用快照那筆的，但**匯率用現在的**——這是一個未發生扣款的
    //      估算區間，估算本來就該用最新匯率（與這個面板一直以來的行為相同）。
    const lastAuto = await client.query(
      `SELECT DISTINCT ON (s.service)
              s.service, c.fee, c.tax_pct, c.currency, s.billing_cycle, s.overseas
         FROM costscale.subscription_charges c
         JOIN costscale.subscriptions s ON s.id = c.sub_id
        WHERE c.source = 'auto' AND c.charged_on < $1::date
        ORDER BY s.service, c.charged_on DESC`,
      [fromDay]
    );
    const lastAutoOf = new Map<
      string,
      { fee: number; taxPct: number; currency: string; cycle: string; overseas: boolean | null }
    >();
    for (const r of lastAuto.rows) {
      lastAutoOf.set(String(r.service), {
        fee: Number(r.fee) || 0,
        // 稅率也要取快照那筆的。稅率會變，用現在的去算舊區間是同一個病。
        taxPct: Number(r.tax_pct) || 0,
        currency: String(r.currency),
        cycle: String(r.billing_cycle),
        // overseas 取現況：它是「這個商家在不在海外」，不會像價格那樣逐期變動。
        overseas: r.overseas as boolean | null,
      });
    }

    const feeOf = (service: string): number => {
      // 這段期間有實際扣款紀錄就用它——那是當時真的付的錢。
      const actual = chargedOf.get(service);
      if (actual !== undefined && actual > 0) return actual;
      // 沒有扣款紀錄：用這段期間開始前最近一筆自動扣款的方案價。
      // 月費一樣不按日拆，給的是整月月費——這一點沒有改。
      const snap = lastAutoOf.get(service);
      if (snap && snap.fee > 0) {
        return monthlyTwdOf({
          fee: snap.fee,
          taxPct: snap.taxPct,
          cycle: snap.cycle,
          currency: snap.currency,
          overseas: snap.overseas,
          fxWithMarkup: fxRate,
          markupPct,
        });
      }
      // 連一筆自動扣款都還沒有（剛登記、還沒到第一個扣款日）才退回現在的月費。
      const row = subs.rows.find((s) => String(s.service) === service);
      if (!row) return 0;
      return monthlyTwdOf({
        fee: Number(row.fee) || 0,
        taxPct: Number(row.tax_pct) || 0,
        cycle: String(row.billing_cycle),
        currency: String(row.currency),
        overseas: row.overseas as boolean | null,
        fxWithMarkup: fxRate,
        markupPct,
      });
    };

    const build = (
      provider: string,
      service: string,
      table: Record<string, ModelPrice>,
      rows: UsageRow[],
      fallbackKey: string
    ): SubscriptionSaving => {
      const eq = toApiEquivalent(table, rows, fallbackKey);
      const tokens = rows.reduce((s, r) => s + r.input + r.output + r.cacheRead + r.cacheWrite, 0);
      return {
        provider,
        tokens,
        noDataReason: null,
        apiTwd: (eq.known + eq.fallback) * fxRate,
        feeTwd: feeOf(service),
        fallbackTokens: eq.fallbackTokens,
        fallbackPricedAs: eq.fallbackPricedAs,
        models: [...new Set(rows.map((r) => r.model).filter((m): m is string => !!m))],
      };
    };

    // 補算未知型號用哪一支，由使用者指定（2026-08-29）：
    // Claude 一律 Opus 5；Codex 那些缺 model 欄的 session 按地球 terra 算。
    const measured = [
      build("Claude Code", "Claude", ANTHROPIC_PRICES, claudeRows, "claude-opus-5"),
      build("Codex", "ChatGPT", OPENAI_PRICES, codexRows, "gpt-5.6-terra"),
    ].filter((r) => r.tokens > 0);

    // 有月費但收不到 token 用量的訂閱。理由逐一寫出來——「沒有數字」與
    // 「數字是零」是兩件事，混在一起會讓人以為那個訂閱沒在用。
    const MEASURED_SERVICES = new Set(["Claude", "ChatGPT"]);
    const NO_DATA_REASON: Record<string, string> = {
      "Google One":
        "拿不到 Gemini 的 token 數：Antigravity 只回報額度百分比，網頁版沒有用量紀錄",
    };
    const unmeasured: SubscriptionSaving[] = subs.rows
      .filter((r) => !MEASURED_SERVICES.has(String(r.service)))
      .map((r) => ({
        provider: String(r.service),
        tokens: 0,
        noDataReason:
          NO_DATA_REASON[String(r.service)] ?? "這個訂閱沒有 token 遙測，換算不出 API 等值",
        apiTwd: 0,
        feeTwd: feeOf(String(r.service)),
        fallbackTokens: 0,
        fallbackPricedAs: null,
        models: [],
      }))
      .filter((r) => r.feeTwd > 0);

    const savings = [...measured, ...unmeasured];
    return isLoadFailed(settings) ? markLoadFailed(savings) : savings;
  } catch (err) {
    console.warn("[db] getSubscriptionSavings failed:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
}
