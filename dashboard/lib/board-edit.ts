/** 看板編輯表單的純邏輯（不匯入任何東西，方便直接測）。 */

/** 標籤欄只在儲存時切開：邊打邊切會把剛打的逗號吃掉。半形、全形逗號與頓號都算分隔。 */
export function parseTags(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[,，、]/)
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ];
}

export function hasChanges(before: unknown, after: unknown): boolean {
  return JSON.stringify(before) !== JSON.stringify(after);
}

/**
 * 關閉對話框的判斷。有改動時，點到背景多半是手滑，直接忽略；
 * 按 Esc 或關閉鈕是刻意的，但要先問一次。
 */
export function closeDecision(dirty: boolean, via: "backdrop" | "button"): "close" | "stay" | "confirm" {
  if (!dirty) return "close";
  return via === "backdrop" ? "stay" : "confirm";
}
