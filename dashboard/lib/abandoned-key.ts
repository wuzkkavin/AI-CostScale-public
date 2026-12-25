/**
 * 判斷閘道上一把占住名稱的金鑰，是不是先前簽發逾時留下、從來沒有人拿到的。純函式，方便逐條測試。
 * 事實由 lib/db/apps.ts 的 readKeyFacts 讀出來，刪除在 lib/issue-key.ts。
 */

/** 簽發時寫進金鑰 metadata 的一次性識別碼，用來認出「這一次」發的那一把。 */
export const ISSUE_ID_FIELD = "costscale_issue_id";
/** 簽發當下的資料庫時間。算金鑰多舊時跟資料庫時間比，閘道的時鐘不準也不影響。 */
export const ISSUED_AT_FIELD = "costscale_issued_at";
/** 簽發時帶進去的花費起點（換金鑰時是本月已經花的）。跟它不同，就是這把金鑰自己用掉的。 */
export const SEED_SPEND_FIELD = "costscale_seed_spend";

/**
 * 簽發一次最久要多久。比這更新的金鑰，分不出是逾時留下的，還是另一次操作正在進行，不可以清。
 * 反過來，超過這個時間還沒寫進資料庫的，就不准再寫（lib/db/apps.ts）：它說不定已經被清過，
 * 閘道當時逾時、晚一點才刪掉的話，使用者會拿到一把突然失效的金鑰。
 */
export const ISSUE_SETTLE_MS = 2 * 60_000;

/** 簽發到現在幾毫秒。沒有記錄簽發時間的是 NaN。 */
export function issueAgeMs(metadata: Record<string, unknown>, dbNow: number): number {
  const issuedAt = metadata[ISSUED_AT_FIELD];
  return typeof issuedAt === "string" ? dbNow - Date.parse(issuedAt) : NaN;
}

export type KeyFacts = {
  token: string;
  metadata: Record<string, unknown>;
  spend: number;
  /** 閘道記過它最後一次使用的時間。 */
  active: boolean;
  /** 有請求紀錄。 */
  hasLogs: boolean;
  /** 有軟體指著它，含換掉的舊金鑰。 */
  owned: boolean;
  /** 讀取當下的資料庫時間（毫秒）。 */
  dbNow: number;
};

/**
 * clear＝可以刪；recent＝太新，現在還不能刪；
 * unproven＝是我們發的，但證明不了沒有人用過，要由人決定；kept＝不是我們留下的，不可以刪。
 */
export type KeyVerdict = "clear" | "recent" | "unproven" | "kept";

export function judgeKey(key: KeyFacts): KeyVerdict {
  const issueId = key.metadata[ISSUE_ID_FIELD];
  if (typeof issueId !== "string" || issueId === "") return "kept";
  if (key.owned) return "kept";

  if (key.active || key.hasLogs) return "unproven";
  const seed = key.metadata[SEED_SPEND_FIELD];
  // 月初歸零之後會變成 0，所以 0 也算沒有自己的花費。寫成「不是」才擋得住 NaN。
  const ownSpend = key.spend === 0 ? 0 : key.spend - (typeof seed === "number" ? seed : 0);
  if (!(Math.abs(ownSpend) < 1e-9)) return "unproven";

  // 沒有這個欄位的是舊版發的，算不出多舊。
  const age = issueAgeMs(key.metadata, key.dbNow);
  if (Number.isNaN(age)) return "unproven";
  return age < ISSUE_SETTLE_MS ? "recent" : "clear";
}

/** 同名的可能不只一把，全部都可以刪才刪；要刪的那幾把有任何一把讀不到，就不刪。 */
export function judgeKeys(tokens: string[], facts: KeyFacts[]): KeyVerdict {
  const verdicts = tokens.map((t) => {
    const found = facts.find((f) => f.token === t);
    return found ? judgeKey(found) : "kept";
  });
  return (["kept", "unproven", "recent"] as const).find((v) => verdicts.includes(v)) ?? "clear";
}
