/** 送出一筆「要主機套用」的變更，並通知「套用紀錄」立刻更新。只在瀏覽器用。 */

const EVENT = "costscale:keys-queued";

export async function queueChange(body: Record<string, unknown>): Promise<void> {
  const res = await fetch("/api/upstream-keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `送出失敗（${res.status}）`);
  window.dispatchEvent(new Event(EVENT));
}

export function onQueued(fn: () => void): () => void {
  window.addEventListener(EVENT, fn);
  return () => window.removeEventListener(EVENT, fn);
}
