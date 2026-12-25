/**
 * 「設定單價」的兩個欄位。留空不代表清除（清除有自己的按鈕），
 * 只填一欄也不收，否則另一欄會被默默當成 0 或整組被丟掉。
 */
export function parsePricePair(
  input: unknown,
  output: unknown
): { input: number; output: number } | { error: string } {
  const num = (v: unknown): number | null => {
    if (v == null || String(v).trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const i = num(input);
  const o = num(output);
  if (i == null || o == null) return { error: "輸入與輸出兩欄都要填 0 或正數" };
  return { input: i, output: o };
}
