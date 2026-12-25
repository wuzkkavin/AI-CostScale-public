type OtelTokens = { inputTokens: number; outputTokens: number; cacheRead: number; cacheWrite: number };

/**
 * 某個來源的 token 量（含快取重讀）。本機紀錄檔與遙測是同一批用量的兩條回報路徑，
 * 只能取一份：有紀錄檔就用它（與總 Token 同一個來源），沒有才退回遙測。
 */
export function coverageTokens(fileTokens: number | null, otelRows: OtelTokens[]): number {
  if (fileTokens !== null) return fileTokens;
  return otelRows.reduce((n, r) => n + r.inputTokens + r.outputTokens + r.cacheRead + r.cacheWrite, 0);
}
