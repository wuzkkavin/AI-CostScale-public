/**
 * 「可用模型」對話框的判斷。抽成不依賴任何東西的純函式，才測得到。
 *
 * allowed = null 送到伺服器代表「全部放行並清掉限制」，所以只有在
 * 「閘道清單讀得到、而且每一個都勾了」時才能送 null。
 * 清單是空的時候用數量比對會變成 0 === 0，等於默默放寬權限。
 */
export function allowedForRequest(
  selected: string[],
  gateway: string[],
  // 金鑰原本有沒有限制。有限制的金鑰就算勾滿也送明確清單：null 會讓伺服器用「儲存當下」的清單展開，
  // 開頁之後閘道才新增的模型會被一併放行。
  restricted = false
): string[] | null {
  const all = !restricted && gateway.length > 0 && gateway.every((m) => selected.includes(m));
  return all ? null : selected;
}

/** 選模型時的說明：這個名稱底下一把金鑰都還沒填，選了也叫不到。 */
export const NO_KEY_NOTE = "還沒填金鑰，不能用";

/** Vertex 的模型還沒設定記帳專案，選了也叫不到。 */
export const PROJECT_UNSET_NOTE = "專案還沒設定";

/** 接入範例預設用哪個模型：優先挑免費的，第一次測試不花錢。叫不到的不挑，全都叫不到才照原本的順序。 */
export function exampleModel(text: string[], all: string[], notes: Record<string, string>): string {
  const pick = (t: string[], a: string[]) => t.find((m) => notes[m]?.includes("免費")) ?? t[0] ?? a[0];
  const usable = (list: string[]) =>
    list.filter((m) => !notes[m]?.includes(NO_KEY_NOTE) && !notes[m]?.includes(PROJECT_UNSET_NOTE));
  return pick(usable(text), usable(all)) ?? pick(text, all) ?? "";
}

/**
 * 打開對話框時預設勾哪些。只有金鑰原本就沒限制才全勾；
 * 有限制卻對不上任何一個名稱時若改成全勾，直接按儲存就把限制整個拿掉了。
 */
export function initialModelPick(
  current: string[],
  gateway: string[],
  defaultModel: string | null,
  // 金鑰在閘道上是否有任何限制。current 是「畫面上可勾選的那幾項」，訂閱通道這類項目不在裡面，
  // 所以只開訂閱通道的金鑰 current 是空的、實際上卻有限制；不另外傳這個值就會被當成沒限制而全勾。
  restricted: boolean = current.length > 0
): { selected: string[]; defaultModel: string; unmatched: string[] } {
  const selected = restricted ? current.filter((m) => gateway.includes(m)) : [...gateway];
  return {
    selected,
    // 下拉沒有這個選項的話，畫面看似沒選、送出去卻是舊值，伺服器會拒絕。
    defaultModel: defaultModel && selected.includes(defaultModel) ? defaultModel : "",
    unmatched: selected.length === 0 ? current.filter((m) => !gateway.includes(m)) : [],
  };
}

/** 不能修改的原因；null 代表可以修改。 */
export function modelEditBlockReason(gateway: string[], setting: unknown): string | null {
  if (gateway.length === 0) return "讀不到閘道的模型清單，現在不能修改。請確認閘道有在運作，再重新整理這一頁。";
  if (!setting) return "讀不到這把金鑰目前的設定，現在不能修改。請重新整理這一頁再試。";
  return null;
}
