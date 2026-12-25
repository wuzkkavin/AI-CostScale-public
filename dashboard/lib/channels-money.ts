/**
 * 贈金面板的金額欄位。前端與 API 共用同一套判斷。
 *
 * 不可直接丟給 Number()：Number("") 是 0，空著按確定會把餘額或警示線寫成 0。
 * 接受「NT$ 1,739.16」這種從控制台直接複製來的寫法；空白、非數字、負數回 null。
 */
export function parseAmount(v: unknown): number | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).replace(/NT\$|[,\s$]/g, "");
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}
