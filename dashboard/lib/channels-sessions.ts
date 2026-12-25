/**
 * session 清單的挑選。順序一定是「先挑來源、再取筆數」：
 * 反過來做的話，另一個來源的 session 一多，想看的那個來源就會被擠到零筆。
 * rows 要先按時間由新到舊排好。
 */
export function recentOfSource<T extends { source: string }>(rows: T[], source: string, limit: number): T[] {
  return rows.filter((r) => r.source === source).slice(0, limit);
}
