/** PATCH /api/apps/[id] 的輸入檢查。 */
export function parseAppId(raw: string): number | null {
  return /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
}

export type AppPatch = { name?: string; status?: "active" | "archived" };

export function validateAppPatch(body: unknown): { patch: AppPatch } | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "請求內容格式不對" };
  const { name, status } = body as { name?: unknown; status?: unknown };
  const patch: AppPatch = {};
  if (name !== undefined) {
    if (typeof name !== "string" || !name.trim()) return { error: "名稱要是文字，而且不能空白" };
    patch.name = name.trim();
  }
  if (status !== undefined) {
    if (status !== "active" && status !== "archived") return { error: "狀態只能是啟用或封存" };
    patch.status = status;
  }
  if (Object.keys(patch).length === 0) return { error: "沒有任何要更新的欄位" };
  return { patch };
}

/** 封存時金鑰已經撤銷，改回啟用只會得到一個打不通的軟體。 */
export function reactivationError(currentStatus: string, nextStatus: string | undefined): string | null {
  return currentStatus !== "active" && nextStatus === "active"
    ? "這個軟體已經封存，金鑰已撤銷，不能改回啟用。請新增一個軟體取得新金鑰。"
    : null;
}
