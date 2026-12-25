import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { ISSUE_ID_FIELD, ISSUED_AT_FIELD, judgeKeys, SEED_SPEND_FIELD } from "@/lib/abandoned-key";
import { findAppById, findGatewayKeys, KeyLockBusyError, readDbTime, readKeyFacts, withKeyNameLock } from "@/lib/db";
import {
  deleteVirtualKey,
  generateVirtualKey,
  renameVirtualKey,
  setKeyLimits,
  LiteLlmError,
  type KeyLimits,
} from "@/lib/litellm";

/**
 * 簽發一把金鑰，並確認限制真的套上（2026-12-23）。新增軟體與重新簽發共用。
 *
 * 只有兩種結果：拿到一把限制正確的金鑰，或是沒有拿到、而且把這次產生的那一把刪掉。
 * 不會把不受限制的金鑰交出去。
 *
 * 閘道逾時不等於沒做：金鑰可能已經發出、名稱已經被占住。所以每次簽發都在 metadata 帶一個
 * 一次性識別碼，失敗後靠它找出並刪掉「這一次」產生的金鑰，不會動到別人的或以前的。
 */

/** 逾時之後閘道可能還在寫，查實況時每次先等多久（毫秒）。測試會改成 0。 */
export const issueTiming = { waitsMs: [0, 1000, 2000] };

/**
 * clean＝閘道上沒有留下這次的金鑰，以後也不會冒出來；left＝刪不掉；unknown＝查不到有沒有留下。
 * late＝現在沒看到，但閘道是逾時或出錯，之後還是會有處理完的機會。
 */
export type Leftover = "clean" | "late" | "left" | "unknown";

export type IssueResult =
  | {
      ok: true;
      key: string;
      token: string;
      /** 簽發當下的資料庫時間，寫進資料庫時要帶著。 */
      issuedAt: string;
      /** 後面的步驟失敗時，把這把金鑰收回。 */
      discard: () => Promise<Leftover>;
    }
  /** nameTaken＝閘道上已經有另一把同名的金鑰，這次沒有發。 */
  | { ok: false; reason: string; leftover: Leftover; nameTaken?: boolean };

const wait = (ms: number) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : null);
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** 閘道明確拒絕（4xx）時不用等；逾時、斷線、5xx 才有「其實做了」的可能。 */
export const refused = (err: unknown) => err instanceof LiteLlmError && err.status !== null && err.status < 500;
const waitsAfter = (err: unknown) => (refused(err) ? [0] : issueTiming.waitsMs);

const sameSet = (a: string[], b: string[]) => {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((v) => y.has(v));
};
const sameAliases = (a: Record<string, string>, b: Record<string, string>) =>
  sameSet(
    Object.entries(a).map((e) => JSON.stringify(e)),
    Object.entries(b).map((e) => JSON.stringify(e))
  );

/** 讀回閘道上的設定逐項比對。讀不到也算沒有確認。 */
async function limitsApplied(token: string, want: KeyLimits): Promise<boolean> {
  const { keys } = await findGatewayKeys({ token });
  const got = keys[0];
  if (!got || !sameSet(got.models, want.models) || !sameAliases(got.aliases, want.aliases)) return false;
  // 沒有要設上限時不比對：閘道自己有預設上限只會更嚴。
  if (want.maxBudgetUsd == null) return true;
  return (
    got.maxBudgetUsd !== null &&
    Math.abs(got.maxBudgetUsd - want.maxBudgetUsd) < 1e-6 &&
    got.budgetDuration === "1mo"
  );
}

/** settled 為假＝閘道還沒給過確定的答案。查不到時只能算 late，下次同名簽發前再清（clearAbandonedKeys）。 */
async function discardIssued(
  issueId: string,
  token: string | null,
  waits: number[],
  settled = true
): Promise<Leftover> {
  let state: Leftover = "clean";
  let seen = false;
  for (const ms of waits) {
    await wait(ms);
    const found = await findGatewayKeys({ issueId });
    // 查不到實況但知道是哪一把時，直接刪那一把：它是這次閘道回給我們的，不會認錯。
    const tokens = found.failed ? (token ? [token] : []) : found.keys.map((k) => k.token);
    if (tokens.length === 0) {
      state = found.failed ? "unknown" : "clean";
      if (!found.failed && token) return "clean";
      continue;
    }
    state = "left";
    seen = true;
    let deleted = false;
    try {
      await deleteVirtualKey(tokens);
      deleted = true;
    } catch (err) {
      console.warn("[issue-key] 刪除這次產生的金鑰失敗:", messageOf(err));
    }
    // 刪除也會逾時但其實已經刪了，以讀回為準。
    const after = await findGatewayKeys({ issueId });
    if (after.failed ? deleted : after.keys.length === 0) return "clean";
  }
  return state === "clean" && !settled && !seen ? "late" : state;
}

export async function issueKey(params: {
  name: string;
  metadata: Record<string, unknown>;
  limits: KeyLimits;
  spendUsd?: number;
}): Promise<IssueResult> {
  const { name, limits } = params;
  const issueId = randomUUID();
  const issuedAt = await readDbTime();
  if (!issuedAt) return { ok: false, reason: "暫時讀不到資料庫", leftover: "clean" };

  let key: string;
  let token: string;
  try {
    const generated = await generateVirtualKey({
      keyAlias: name,
      metadata: {
        ...params.metadata,
        [ISSUE_ID_FIELD]: issueId,
        [ISSUED_AT_FIELD]: issuedAt,
        ...(params.spendUsd ? { [SEED_SPEND_FIELD]: params.spendUsd } : {}),
      },
      limits,
      spendUsd: params.spendUsd,
    });
    if (typeof generated?.key !== "string" || !generated.key) throw new LiteLlmError("閘道的回應裡沒有金鑰");
    key = generated.key;
    // 閘道存的是金鑰的 SHA-256。
    token = generated.token || createHash("sha256").update(key).digest("hex");
  } catch (err) {
    const leftover = await discardIssued(issueId, null, waitsAfter(err), refused(err));
    if (refused(err) && /already exists|Unique key aliases/i.test(messageOf(err))) {
      return { ok: false, reason: `閘道上有另一把金鑰也叫「${name}」，名稱不能重複。`, leftover, nameTaken: true };
    }
    return { ok: false, reason: messageOf(err), leftover };
  }

  const discard = () => discardIssued(issueId, token, issueTiming.waitsMs);

  if (!(await limitsApplied(token, limits))) {
    try {
      await setKeyLimits(token, limits);
    } catch (err) {
      console.warn("[issue-key] 補寫限制失敗:", messageOf(err));
    }
    if (!(await limitsApplied(token, limits))) {
      return {
        ok: false,
        reason: "無法確認新金鑰的可用模型與每月硬上限已經套上，所以沒有啟用它",
        leftover: await discard(),
      };
    }
  }
  return { ok: true, key, token, issuedAt, discard };
}

/**
 * 改名，並以閘道上實際的名稱為準。
 * done＝現在就是這個名稱；unchanged＝確定沒改成；unknown＝讀不到實況。
 */
export async function renameKeyConfirmed(
  token: string,
  alias: string
): Promise<{ outcome: "done"; error: string | null } | { outcome: "unchanged" | "unknown"; error: string }> {
  try {
    await renameVirtualKey(token, alias);
    return { outcome: "done", error: null };
  } catch (err) {
    const error = messageOf(err);
    let outcome: "unchanged" | "unknown" = "unknown";
    for (const ms of waitsAfter(err)) {
      await wait(ms);
      const { keys, failed } = await findGatewayKeys({ token });
      if (keys[0]?.alias === alias) return { outcome: "done", error };
      outcome = failed ? "unknown" : "unchanged";
    }
    return { outcome, error };
  }
}

/** 寫進資料庫之後，確認那把金鑰還在閘道上。null＝一直讀不到。 */
export async function keyStillThere(token: string): Promise<boolean | null> {
  for (const ms of issueTiming.waitsMs) {
    await wait(ms);
    const { keys, failed } = await findGatewayKeys({ token });
    if (!failed) return keys.length > 0;
  }
  return null;
}

/**
 * 寫資料庫時斷線，不知道有沒有寫進去：等那一次寫入結束（同一個名稱鎖）再讀。
 * 一直讀不到時 failed 為真，這時不可以刪新金鑰，資料庫指著的說不定就是它。
 */
export async function appAfterFailedWrite(id: number, name: string) {
  for (const ms of issueTiming.waitsMs) {
    await wait(ms);
    let busy = false;
    const found = await withKeyNameLock(name, () => findAppById(id)).catch((err) => {
      busy = err instanceof KeyLockBusyError;
      return null;
    });
    if (found && !found.failed) return found;
    if (busy) break; // 已經等了好幾秒，不再讓畫面等下去
  }
  return { app: null, failed: true };
}

/**
 * cleared＝已清掉，可以繼續；recent＝是自己發的，但太新，分不出是逾時留下還是另一次操作正在進行；
 * unproven＝是自己發的，但證明不了沒有人用過；kept＝不是我們留下的、查不到或刪不掉；
 * busy＝等不到名稱鎖；uncertain＝請閘道刪了，但閘道沒有給確定的答案。
 */
export type ClearResult = "cleared" | "recent" | "unproven" | "kept" | "busy" | "uncertain";

/** 名稱被占住時，占名的若是先前簽發逾時留下的金鑰就清掉。判斷條件在 lib/abandoned-key.ts。 */
export async function clearAbandonedKeys(name: string, tokens: string[]): Promise<ClearResult> {
  // 從判斷到刪除都握著名稱鎖，這中間不會有人把它寫進資料庫。
  return withKeyNameLock(name, (client) => clearWhileLocked(client, tokens)).catch((err) => {
    console.warn("[issue-key] 清理先前留下的金鑰失敗:", messageOf(err));
    return err instanceof KeyLockBusyError ? "busy" : "kept";
  });
}

async function clearWhileLocked(client: PoolClient, tokens: string[]): Promise<ClearResult> {
  const facts = await readKeyFacts(client, tokens);
  if (!facts) return "kept";
  const verdict = judgeKeys(tokens, facts);
  if (verdict !== "clear") return verdict;
  try {
    await deleteVirtualKey(tokens);
  } catch (err) {
    console.warn("[issue-key] 清掉先前留下的金鑰失敗:", messageOf(err));
    // 閘道逾時就停在這裡，請使用者晚點再按，不在它還沒處理完的時候接著發新的。
    return refused(err) ? "kept" : "uncertain";
  }
  for (const token of tokens) {
    const left = await findGatewayKeys({ token });
    if (left.failed || left.keys.length > 0) return "kept";
  }
  return "cleared";
}

/** 訊息裡指到說明頁時用的段落名稱，要跟 content/manual.md 的標題一字不差（#gateway-admin、#check-services）。 */
export const GATEWAY_ADMIN_HELP = "說明頁的「到閘道的管理頁處理留下的金鑰」";
export const CHECK_SERVICES_HELP = "說明頁的「檢查服務有沒有在執行」";

/** clearAbandonedKeys 回 unproven 時給使用者看的話。 */
export const unprovenKeyText = (name: string) =>
  "那把金鑰是這套系統先前發的，但沒辦法確認它有沒有被用過，所以沒有自動刪除。" +
  `請照${GATEWAY_ADMIN_HELP}做，看名稱是「${name}」的那把金鑰有沒有用量：` +
  "沒有就刪掉它；有就先把它改成別的名稱。處理好之後再回來按一次。";

/** 等不到名稱鎖時給使用者看的話。 */
export const keyBusyText =
  "另一次金鑰的操作還沒有處理完，等了幾秒還沒有輪到這一次。請等一分鐘，重新整理這一頁，再按一次。";

/** 發出來太久、不准寫進資料庫時給使用者看的話。 */
export const keyExpiredText = "這次處理太久，新金鑰已經不保證能用，所以沒有啟用它。請重新整理這一頁，再按一次。";

/** 換金鑰途中設定被改過時給使用者看的話。 */
export const settingsChangedText =
  "處理到一半時，這個軟體的上限、可用模型或訂閱額度剛好被改過。為了不漏掉新的設定，這次先不換。請重新整理這一頁，再按一次重新簽發。";

/** 名稱被占住，但等一下再按就會好的情形，給使用者看的話。其餘回 null。 */
export function retryLaterText(result: ClearResult, name: string): string | null {
  if (result === "busy") return keyBusyText;
  if (result === "recent") {
    return (
      `閘道上有一把剛產生、叫「${name}」的金鑰，是上一次還在處理，或是上一次沒有完成留下的。` +
      "請等兩分鐘，重新整理這一頁；如果還是沒有成功，再按一次，系統會先清掉它再繼續。"
    );
  }
  if (result === "uncertain") {
    return (
      `閘道上有一把先前沒有完成、叫「${name}」的金鑰，剛才請閘道刪掉它，但閘道沒有正常回應，所以先停在這裡。` +
      "請等兩分鐘，重新整理這一頁，再按一次。"
    );
  }
  return null;
}

/** 這次產生的金鑰沒收乾淨時，告訴使用者現況與下一步。軟體已經封存的話沒有「再按一次」可以清。 */
export function leftoverText(leftover: Leftover, name: string, archived = false): string {
  if (leftover === "clean") return "";
  if (archived) {
    return (
      "這次產生的新金鑰沒有確認清掉（沒有任何人看過它的內容）。" +
      `請照${GATEWAY_ADMIN_HELP}做，看到名稱是「${name}」的金鑰就刪掉它。`
    );
  }
  const retry = "請等兩分鐘再按一次，系統會先清掉它再繼續";
  if (leftover === "late") {
    return (
      `閘道沒有正常回應。剛才查過，現在沒有留下金鑰；閘道如果晚一點才處理完，會多出一把叫「${name}」的金鑰` +
      `（沒有任何人看過它的內容）。${retry}。`
    );
  }
  const remove = `如果到時候還是說名稱被占用，請照${GATEWAY_ADMIN_HELP}做，刪掉名稱是「${name}」的金鑰，再回來按一次。`;
  return leftover === "left"
    ? `這次產生的新金鑰刪不掉，還留在閘道上，占住了「${name}」這個名稱（沒有任何人看過它的內容）。${retry}；${remove}`
    : `現在查不到閘道上有沒有留下這次的新金鑰。請等兩分鐘再按一次；${remove}`;
}
