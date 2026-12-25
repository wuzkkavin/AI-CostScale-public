/** 訂閱頁與預算頁共用的送出。失敗一律丟出 Error，由對話框或提示顯示。 */
export async function sendJson<T = Record<string, unknown>>(url: string, method: string, body?: object): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `伺服器沒有完成這次操作（${res.status}），請再試一次。`);
  return data as T;
}
