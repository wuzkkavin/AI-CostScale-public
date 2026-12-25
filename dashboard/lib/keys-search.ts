/** 模型搜尋的比對。不匯入任何東西，伺服器與瀏覽器都能用。 */

/** 不分大小寫；用空格隔開的每一段都要找得到，順序不拘。空白查詢＝全部符合。 */
export function matchesQuery(query: string, text: string): boolean {
  const hay = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((part) => hay.includes(part));
}
