/** 看板設定的寫入規劃：全部欄位驗證通過才回傳要寫的列，避免寫到一半才發現有錯。 */

const FIELD_NAME: Record<string, string> = {
  tracked: "追蹤的專案",
  categories: "軟體分類清單",
  apps: "開啟工具清單",
};

export type SettingsRow = { field: string; key: string; value: string };

export function planSettingsWrite(
  body: unknown,
  keys: Record<string, string>
): { rows?: SettingsRow[]; error?: string } {
  if (!body || typeof body !== "object") return { error: "送來的資料格式不對" };
  const rows: SettingsRow[] = [];
  for (const [field, key] of Object.entries(keys)) {
    const v = (body as Record<string, unknown>)[field];
    if (v === undefined) continue;
    if (!Array.isArray(v)) return { error: `「${FIELD_NAME[field] ?? field}」的資料格式不對，這次沒有儲存任何設定` };
    // 去重、去空白、保持順序，避免設定頁按一按就塞進重複值。
    const clean = [...new Set(v.map((x) => String(x).trim()).filter(Boolean))];
    rows.push({ field, key, value: JSON.stringify(clean) });
  }
  return { rows };
}
