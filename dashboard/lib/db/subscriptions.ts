/** 訂閱帳號與扣款紀錄、訂閱費換算。 */
import { isLoadFailed, markLoadFailed } from "@/lib/load-state";
import { getPool } from "./core";
import { getFxRate } from "./settings";

export type SubscriptionRow = {
  id: number;
  service: string;
  plan: string | null;
  /**
   * 該計費週期的**未稅牌價**。月繳是月費、年繳是年費——看 billing_cycle 才知道是哪個。
   *
   * **這不是實付金額。** 實付＝fee ×(1 + tax_pct/100)，見 db/init/30。
   */
  fee: string;
  /** 加在 fee 上面的稅率（%）。台灣 VAT 是 5。0＝牌價就是實付。 */
  tax_pct: string;
  currency: string;
  billing_cycle: "monthly" | "yearly";
  billing_day: number;
  /** 年繳的扣款月份（1-12）。月繳為 null。 */
  billing_month: number | null;
  status: string;
  note: string | null;
  /**
   * 要回來檢查一次的日期（降級、退訂、方案到期）。null＝不用複查。
   * 臨時升級一定要設：排程在扣款日當天用當下的 fee 凍結，改晚了就凍成錯的金額。
   */
  review_at: string | null;
  /**
   * 刷卡時算不算海外交易（決定收不收國外交易服務費）。
   * true＝已確認、false＝已確認是本地、**null＝還沒確認**。
   * 非台幣計價必然是 true；台幣計價要看收單商家（OpenAI 以台幣計價但照樣收）。
   */
  overseas: boolean | null;
};

/**
 * 清單、新增、更新回傳的欄位要一致，一律用這份，不要寫 `*`：前端拿新增或更新的回傳值直接蓋掉清單那一列。
 *
 * 欄位是逐一列出的——**新增欄位一定要回來加這裡**，
 * 漏掉不會報錯，只會讓畫面拿到 undefined 然後被 `|| 0` 靜靜當成沒有值。
 * 2026-09-21 加 tax_pct 時就漏了一次：稅率填了 5，畫面照樣算成未稅。
 *
 * review_at 是 DATE，在 SQL 就轉成字串。讓 pg 驅動轉成 JS Date 再序列化，
 * 會變成 2026-10-20T00:00:00.000Z 那種帶時區的值，
 * 前端 <input type="date"> 吃不了，而且跨時區會差一天（同 charged_on 的處理）。
 */
const SUBSCRIPTION_COLUMNS = `id, service, plan, fee, tax_pct, currency, billing_cycle, billing_day,
              billing_month, status, note, overseas,
              to_char(review_at, 'YYYY-MM-DD') AS review_at`;

export async function listSubscriptions(): Promise<SubscriptionRow[]> {
  try {
    const client = getPool();
    const result = await client.query<SubscriptionRow>(
      `SELECT ${SUBSCRIPTION_COLUMNS}
       FROM costscale.subscriptions
       ORDER BY id ASC`
    );
    return result.rows;
  } catch (err) {
    console.warn("[db] listSubscriptions failed, degrading to empty list:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
}

/** 已發生的訂閱扣款。金額與匯率都是扣款當下的快照，不隨現在的匯率浮動。 */
export type SubscriptionChargeRow = {
  id: number;
  sub_id: number;
  service: string;
  charged_on: string;
  fee: string;
  currency: string;
  /** 扣款當天的牌告匯率快照。幣別為 TWD 時是 1。 */
  fx_rate: string;
  fx_source: string;
  /** 信用卡外幣交易手續費率（%）。TWD 時是 0。 */
  markup_pct: string;
  amount_twd: string;
  /** 'auto'＝排程在扣款日凍結的；'manual'＝人工補的（升級差額之類）。 */
  source: string;
  /** 人工補這筆的理由。自動入帳是 null。 */
  note: string | null;
  /**
   * 扣款當下的方案名快照（例：5x、20x）。null＝這筆產生時還沒有這一欄。
   *
   * **不要改用 subscriptions.plan 取代它**：那是現況值，升級之後回頭看，
   * 舊扣款會顯示成新方案（2026-09-21 Claude 5x→20x 當場踩到）。
   */
  plan: string | null;
  /**
   * 扣款當下的稅率快照（%）。台幣預期＝fee ×(1+tax_pct/100)× fx_rate ×(1+markup_pct/100)。
   * source='manual' 一律 0：人工補的金額填的是實際被扣的錢，已經含稅。
   */
  tax_pct: string;
  /** 信用卡帳單上的實際入帳金額，人工填。null 表示尚未對帳。 */
  actual_twd: string | null;
  reconciled_at: string | null;
};

/**
 * 扣款歷史（2026-08-24）。
 *
 * 這張表從 2026-08-21 建好之後就沒有任何地方在讀——`scripts/fetch-fx.py` 每天寫，
 * 但介面上的台幣金額一直是 `fee × 目前匯率` 當場算的。當場算對「未發生的預估」
 * 是正確的，可是 `db/init/12-fx-rates.sql` 當初要修的問題是**已發生的金額**
 * 會被新匯率改寫；快照存了卻沒拿出來用，那個問題等於沒修完。
 *
 * 所以這裡只做一件事：把凍結的值原樣讀出來。
 * **不要在這裡用現在的匯率重算任何東西**，那會把凍結的意義抵消掉。
 */
/**
 * 填入（或清除）某一筆扣款的實際入帳金額（2026-08-25，D-2）。
 *
 * 只動 actual_twd 與 reconciled_at。**凍結的那五欄一概不碰**——
 * 對帳的意義是「拿實際去比對當初凍結的預期」，
 * 一旦讓對帳反過來改寫預期值，就沒有東西可以比了。
 *
 * 傳 null 表示取消對帳（填錯時要退得回去）。
 */
export async function setChargeActual(
  id: number,
  actualTwd: number | null
): Promise<SubscriptionChargeRow | null> {
  try {
    const client = getPool();
    const { rows } = await client.query<SubscriptionChargeRow>(
      `UPDATE costscale.subscription_charges
          SET actual_twd = $2,
              reconciled_at = CASE WHEN $2::numeric IS NULL THEN NULL ELSE now() END
        WHERE id = $1
      RETURNING id, sub_id, '' AS service,
                to_char(charged_on, 'YYYY-MM-DD') AS charged_on,
                fee, currency, fx_rate, fx_source, markup_pct, amount_twd,
                actual_twd, reconciled_at`,
      [id, actualTwd]
    );
    return rows[0] ?? null;
  } catch (err) {
    console.warn("[db] setChargeActual failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * 人工補一筆訂閱扣款（2026-09-21）。
 *
 * 使用者的情境：「升級是補差額…這個月想從 5X 升級成 10X」。
 * 排程只在 billing_day 凍結固定月費，升級當下補的那筆差額沒有地方記，
 * 帳面就會少掉一筆真的付出去的錢。
 *
 * 算法**與排程完全相同**（fee × 匯率 × (1 + 手續費率)），差別只有三點：
 *   1. source 記 'manual'，看得出這筆是事後補的。
 *   2. fx_source 前面加 manual:，因為補的時候用的是「今天」的匯率，
 *      不是扣款當天的——隔了幾天就會有差，不標示的話沒人知道。
 *   3. 幣別是台幣時不換匯也不加手續費，跟排程一致。
 *
 * 這支**不做 upsert**。人工補的就是一筆新紀錄，重複按兩次會有兩筆，
 * 那是操作者要負責的事；自動去猜「這筆是不是重複」反而會吃掉合法的第二筆。
 */
export const FX_UNREADABLE = "暫時讀不到匯率，請稍後再試";

export async function addManualCharge(params: {
  subId: number;
  chargedOn: string;
  fee: number;
  currency: string;
  note: string | null;
}): Promise<SubscriptionChargeRow> {
  const client = getPool();
  const fx = await getFxRate();
  const isTwd = params.currency.toUpperCase() === "TWD";
  // 扣款紀錄寫下去匯率就凍結了，讀不到時不能拿退回值頂替。匯率表本來就沒資料不算讀不到。
  if (!isTwd && isLoadFailed(fx)) throw new Error(FX_UNREADABLE);
  const rate = isTwd ? 1 : fx.baseRate;
  const markup = isTwd ? 0 : fx.markupPct;
  // **這裡不入稅，tax_pct 寫 0**（2026-09-21，db/init/30）。
  // 人工補的金額填的是「信用卡實際被扣多少」——發票上的應付金額本來就含稅了
  // （Anthropic 那張：小計 151.06 ＋ VAT 7.55 ＝ 158.61，使用者填的是 158.61）。
  // 再乘一次 tax_pct 會重複計稅。自動凍結那條路不同：它從牌價出發，所以要入稅。
  const amount = params.fee * rate * (1 + markup / 100);

  const result = await client.query<SubscriptionChargeRow>(
    // plan 取的是**寫入當下**訂閱列上的方案名（db/init/29）。
    // 所以升級的正確操作順序是「先把訂閱改成新方案，再補這筆差額」——
    // 反過來做，差額會被標成舊方案。
    `INSERT INTO costscale.subscription_charges
       (sub_id, charged_on, fee, currency, fx_rate, fx_source, markup_pct, amount_twd, source, note, plan, tax_pct)
     VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, 'manual', $9,
             (SELECT plan FROM costscale.subscriptions WHERE id = $1), 0)
     RETURNING id, sub_id, to_char(charged_on, 'YYYY-MM-DD') AS charged_on,
               fee, currency, fx_rate, fx_source, markup_pct, amount_twd,
               source, note, plan, tax_pct, actual_twd, reconciled_at,
               (SELECT service FROM costscale.subscriptions WHERE id = sub_id) AS service`,
    [
      params.subId,
      params.chargedOn,
      params.fee.toFixed(6),
      params.currency.toUpperCase(),
      rate.toFixed(6),
      isTwd ? "n/a" : `manual:${fx.source}`,
      markup.toFixed(3),
      amount.toFixed(2),
      params.note,
    ]
  );
  return result.rows[0];
}

/**
 * 刪掉一筆**人工補的**扣款（2026-09-21）。
 *
 * 只能刪 source='manual'。排程凍結的那些是「已經發生的事」的紀錄，
 * 刪掉等於竄改帳——要調整實際金額請用「實際入帳」那一欄做對帳，那才是設計給人改的地方。
 *
 * 刻意不做「就地編輯」：這是一筆財務紀錄，改錯了沒有痕跡。
 * 填錯就刪掉重補一筆，時間序上看得出來發生過什麼。
 */
export async function deleteManualCharge(id: number): Promise<SubscriptionChargeRow | null> {
  const client = getPool();
  const result = await client.query<SubscriptionChargeRow>(
    `DELETE FROM costscale.subscription_charges
      WHERE id = $1 AND source = 'manual'
      RETURNING id, sub_id, to_char(charged_on, 'YYYY-MM-DD') AS charged_on,
                fee, currency, fx_rate, fx_source, markup_pct, amount_twd,
                source, note, plan, tax_pct, actual_twd, reconciled_at,
                (SELECT service FROM costscale.subscriptions WHERE id = sub_id) AS service`,
    [id]
  );
  return result.rows[0] ?? null;
}

export async function listSubscriptionCharges(limit = 60): Promise<SubscriptionChargeRow[]> {
  try {
    const client = getPool();
    const result = await client.query<SubscriptionChargeRow>(
      // charged_on 在資料庫是 DATE，但 pg 驅動會把它轉成 JS Date，
      // 再經 JSON 序列化就變成 2026-07-28T00:00:00.000Z 那種完整時間戳，
      // 畫面上就多出一截沒有意義的 00:00:00（2026-08-24 在正式站上看到）。
      // 這是一個「本來就沒有時間」的欄位，所以在 SQL 裡就轉成字串，
      // 不要讓它中途變成有時區的型別再想辦法轉回來。
      `SELECT c.id, c.sub_id, s.service,
              to_char(c.charged_on, 'YYYY-MM-DD') AS charged_on,
              c.fee, c.currency,
              c.fx_rate, c.fx_source, c.markup_pct, c.amount_twd,
              c.source, c.note, c.plan, c.tax_pct, c.actual_twd, c.reconciled_at
         FROM costscale.subscription_charges c
         JOIN costscale.subscriptions s ON s.id = c.sub_id
        ORDER BY c.charged_on DESC, s.service ASC
        LIMIT $1`,
      [limit]
    );
    return result.rows;
  } catch (err) {
    console.warn("[db] listSubscriptionCharges failed, degrading to empty list:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
}

// ── Phase 2：訂閱帳號維護 ──

export async function createSubscription(input: {
  service: string;
  plan?: string | null;
  /** 未稅牌價。實付＝fee ×(1 + taxPct/100)。 */
  fee: number;
  /** 加在 fee 上面的稅率（%）。省略＝0。 */
  taxPct?: number;
  currency: string;
  billingCycle: "monthly" | "yearly";
  billingDay: number;
  billingMonth?: number | null;
  note?: string | null;
  /** 複查日 YYYY-MM-DD。空字串或 null＝不設。 */
  reviewAt?: string | null;
  /** 海外交易。省略＝還沒確認（null），不是 false。 */
  overseas?: boolean | null;
}): Promise<SubscriptionRow | null> {
  try {
    const client = getPool();
    const { rows } = await client.query(
      `INSERT INTO costscale.subscriptions
         (service, plan, fee, tax_pct, currency, billing_cycle, billing_day, billing_month, note, review_at, overseas)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11)
       RETURNING ${SUBSCRIPTION_COLUMNS}`,
      [
        input.service,
        input.plan ?? null,
        input.fee,
        input.taxPct ?? 0,
        input.currency,
        input.billingCycle,
        input.billingDay,
        input.billingCycle === "yearly" ? (input.billingMonth ?? 1) : null,
        input.note ?? null,
        input.reviewAt || null,
        // 非台幣必然是海外交易，沒指定就自己填 true；台幣沒指定就是「還沒確認」。
        input.overseas ?? (input.currency.toUpperCase() !== "TWD" ? true : null),
      ]
    );
    return (rows[0] as SubscriptionRow) ?? null;
  } catch (err) {
    console.warn("[db] createSubscription failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function patchSubscription(
  id: number,
  patch: {
    service?: string;
    plan?: string | null;
    fee?: number;
    taxPct?: number;
    currency?: string;
    billingCycle?: "monthly" | "yearly";
    billingDay?: number;
    billingMonth?: number | null;
    status?: string;
    note?: string | null;
    reviewAt?: string | null;
    overseas?: boolean | null;
  }
): Promise<SubscriptionRow | null> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  const push = (col: string, val: unknown) => {
    vals.push(val);
    sets.push(`${col} = $${vals.length}`);
  };
  if (patch.service !== undefined) push("service", patch.service);
  if (patch.plan !== undefined) push("plan", patch.plan);
  if (patch.fee !== undefined) push("fee", patch.fee);
  if (patch.taxPct !== undefined) push("tax_pct", patch.taxPct);
  if (patch.currency !== undefined) push("currency", patch.currency);
  if (patch.billingCycle !== undefined) push("billing_cycle", patch.billingCycle);
  if (patch.billingDay !== undefined) push("billing_day", patch.billingDay);
  if (patch.billingMonth !== undefined) push("billing_month", patch.billingMonth);
  if (patch.status !== undefined) push("status", patch.status);
  if (patch.note !== undefined) push("note", patch.note);
  if (patch.overseas !== undefined) push("overseas", patch.overseas);
  if (patch.reviewAt !== undefined) {
    // 空字串是「清掉複查日」，不是「不要動它」——前端把欄位清空就是這個意思。
    vals.push(patch.reviewAt || null);
    sets.push(`review_at = $${vals.length}::date`);
  }
  if (!sets.length) return null;

  vals.push(id);
  try {
    const client = getPool();
    const { rows } = await client.query(
      `UPDATE costscale.subscriptions SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING ${SUBSCRIPTION_COLUMNS}`,
      vals
    );
    return (rows[0] as SubscriptionRow) ?? null;
  } catch (err) {
    console.warn("[db] patchSubscription failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function deleteSubscription(id: number): Promise<boolean> {
  try {
    const client = getPool();
    await client.query(`DELETE FROM costscale.subscriptions WHERE id = $1`, [id]);
    return true;
  } catch (err) {
    console.warn("[db] deleteSubscription failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

/** 年繳折成月。與 lib/format 的 monthlyEquivalent 同一套規則，這裡吃字串型別的 cycle。 */
function monthlyEquivalentFee(fee: number, cycle: string): number {
  return cycle === "yearly" ? fee / 12 : fee;
}

/**
 * 未稅牌價 → 原幣實付（2026-09-21，db/init/30）。
 *
 * 這是整套訂閱金額唯一的入稅點。任何拿 `subscriptions.fee` 或
 * `subscription_charges.fee` 去算錢的地方都要先經過它，
 * 否則那個數字會少一個稅——2026-09-21 之前全站都少了 5%。
 *
 * 稅加在換匯**之前**：供應商用原幣開稅額，先換匯再加稅會差一個匯率的尾數。
 */
export function payableFee(fee: number, taxPct: number): number {
  return fee * (1 + (taxPct || 0) / 100);
}

/**
 * 訂閱的每月台幣等值（2026-09-22，db/init/32）。
 *
 * **換不換匯看幣別，收不收國外交易服務費看商家在不在海外，是兩件事。**
 * 在這之前全站寫的都是 `currency === 'TWD' ? x : x * fx`，
 * 於是台幣計價的海外訂閱（OpenAI 的 TWD 690）完全沒算到那 1.5%。
 *
 * `fxWithMarkup` 是 getFxRate().rate，**本身已含手續費**，所以非台幣那條路
 * 不要再乘一次。台幣那條路沒有匯率可以夾帶，才需要 markupPct。
 *
 * overseas 為 null（還沒確認）時當作不收——不要憑空生出一筆費用。
 */
export function monthlyTwdOf(input: {
  fee: number;
  taxPct: number;
  cycle: string;
  currency: string;
  overseas: boolean | null;
  fxWithMarkup: number;
  markupPct: number;
}): number {
  const perMonth = monthlyEquivalentFee(
    payableFee(input.fee, input.taxPct),
    input.cycle
  );
  // 非台幣必然是海外交易，而 fxWithMarkup 已經把服務費含進去了。
  if (input.currency !== "TWD") return perMonth * input.fxWithMarkup;
  return input.overseas === true ? perMonth * (1 + input.markupPct / 100) : perMonth;
}
