/**
 * 閘道啟動時（scripts/litellm-entry.py）會把「金鑰還是佔位值、而且同一個 model_name 底下還有真金鑰」的部署
 * 從載入清單拿掉。「金鑰與模型」頁用「設定檔第 N 筆對到閘道第 N 筆」對照部署，所以這裡要用同一條規則
 * 預先算出哪些設定檔條目沒有被載入，對照時跳過它們，不然 N 會對錯位。
 *
 * 純函式，不引用其他檔案，方便用 node 直接跑測試（scripts/test-placeholder-pool.mjs）。
 */

/** 範本裡未填金鑰的佔位字是 "placeholder"，尾 4 碼是 "lder"（與 lib/onboarding.ts 的 PLACEHOLDER_TAIL 相同）。 */
export const PLACEHOLDER_KEY_TAIL = "lder";

/**
 * 這一格還沒填：範本的佔位字，或整格留空（空字串，由 fillBlankTails 判定後填上）。
 * 查不到（null、undefined）時分不出有沒有填，不能當成沒填。
 */
export function isPlaceholderTail(tail: string | null | undefined): boolean {
  return tail === PLACEHOLDER_KEY_TAIL || tail === "";
}

type PoolEntry = { modelName: string; envName: string | null; isWildcard: boolean };

/**
 * 回傳設定檔條目中「閘道不會載入」的索引集合。
 * @param isPlaceholder 該環境變數的金鑰是不是佔位值；查不到（尾碼表沒有）要回 false，查不到就不跳過。
 */
export function skippedPlaceholderIndexes(entries: PoolEntry[], isPlaceholder: (envName: string) => boolean): Set<number> {
  const real = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.isWildcard) continue;
    // 沒有 api_key（例如 Vertex）或金鑰是真的，都算「這個 model_name 有真部署」
    if (e.envName === null || !isPlaceholder(e.envName)) real.add(e.modelName);
  }
  const skipped = new Set<number>();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.isWildcard || e.envName === null) continue;
    if (isPlaceholder(e.envName) && real.has(e.modelName)) skipped.add(i);
  }
  return skipped;
}

/** 主機每分鐘重寫一次對照表。超過這個時間沒更新就是停了，跟 apply-upstream-key.py 判斷自己卡住的時間相同。 */
const TAILS_STALE_MS = 20 * 60_000;

/**
 * 把整格留空的欄位標成空字串，直接改 tails。
 *
 * 主機寫對照表時會跳過留空的欄位，所以「設定檔有引用、表裡卻沒有」就是留空。
 * 但表不可靠時不能這樣推，要維持看不出來：
 *   - 表是空的：主機讀不到 .env 時也會照樣寫出一張空表。
 *   - 太久沒更新，或沒寫時間：主機的定時工作停了。
 *   - 設定檔比表還新：剛新增金鑰，表還沒跟上。
 *
 * 推不出來的情形：設定檔早就有這一格，人剛在主機把 .env 填好，一分鐘內還會寫成沒填。
 * .env 的各種寫法（export、冒號、引號、行尾註解）主機端腳本都跟 docker compose 讀得一樣，不會漏。
 */
export function fillBlankTails(
  tails: Record<string, string>,
  slots: string[],
  opts: { writtenAt: string | undefined; configChangedAt: number; now: number }
): void {
  const at = Date.parse(opts.writtenAt ?? "");
  const trusted =
    Object.keys(tails).length > 0 && Math.abs(opts.now - at) <= TAILS_STALE_MS && opts.configChangedAt <= at;
  for (const name of slots) {
    // 主機上的腳本還是舊版時，KEY="" 在表裡是兩個引號字元；新版直接當成留空，不列進表。
    if (tails[name] === '""' || tails[name] === "''") tails[name] = "";
    // 主機端只認得大寫的名稱，其他寫法本來就不會在表裡。
    else if (trusted && tails[name] === undefined && /^[A-Z][A-Z0-9_]*$/.test(name)) tails[name] = "";
  }
}
