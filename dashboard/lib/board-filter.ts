/** 看板的篩選：搜尋字、「需要注意」、狀態、分類一起套用。 */

type Filterable = {
  name: string;
  title: string;
  summary: string;
  status: string;
  category: string;
  tags: string[];
};

export function filterBoard<T extends Filterable>(
  projects: T[],
  f: { search: string; status: string; category: string; attention: ((p: T) => boolean) | null }
) {
  const q = f.search.trim().toLowerCase();
  // searched 是左欄各狀態計數的母體，所以「需要注意」也要算在這一層。
  const searched = projects.filter(
    (p) =>
      (!f.attention || f.attention(p)) &&
      (!q || [p.title, p.name, p.summary, p.category, ...p.tags].join(" ").toLowerCase().includes(q))
  );
  const byStatus = searched.filter((p) => f.status === "all" || p.status === f.status);
  const cats = new Map<string, number>();
  for (const p of byStatus) {
    const c = p.category || "未分類";
    cats.set(c, (cats.get(c) ?? 0) + 1);
  }
  const categories = [...cats.entries()].sort((a, b) => a[0].localeCompare(b[0], "zh-Hant"));
  // 選著的分類在目前條件下沒有任何卡片時退回「全部分類」，否則清單空白又沒有選中項。
  const category = cats.has(f.category) ? f.category : "all";
  const list = byStatus.filter((p) => category === "all" || (p.category || "未分類") === category);
  return { searched, byStatus, categories, category, list };
}
