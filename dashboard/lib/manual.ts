/**
 * 說明頁的純函式：把 markdown 轉出來的 HTML 切成章節，以及頁內搜尋。
 *
 * 錨點寫在標題後面：`## 軟體 {#apps|舊錨點}`。第一個是固定的英文錨點，改標題不會失效；
 * 後面用直線分開的是舊錨點，連到舊網址的人也會落在同一段。
 */

export type ManualSection = {
  id: string;
  aliases: string[];
  /** 章節開頭那一段沒有自己的標題，是 null。 */
  title: string | null;
  html: string;
};
export type ManualChapter = {
  id: string;
  aliases: string[];
  title: string;
  /** 目錄的分組名稱，來自前面最近的一級標題。 */
  part: string | null;
  sections: ManualSection[];
};

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };

/** HTML 變回看得到的文字，搜尋與標題用。 */
export function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m])
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 說明裡連到其他頁的連結，一律開在另一個分頁：讀的人要一邊看步驟一邊做，說明不能不見。
 * 取固定的名稱，再按別的頁名時會用同一個分頁，不會越開越多。
 */
export function openBeside(html: string): string {
  return html.replace(/<a href="\/(?![/"]?manual\b)(?!\/)/g, '<a target="costscale-app" href="/');
}

function heading(inner: string): { title: string; id: string; aliases: string[] } {
  const m = /^([\s\S]*?)\s*\{#([^}]+)\}\s*$/.exec(inner);
  const title = plainText(m ? m[1] : inner);
  const [id, ...aliases] = m ? m[2].split("|").map((s) => s.trim()) : [title];
  return { title, id, aliases };
}

/** 一級標題是分組、二級是章、三級是節。第一章之前的內容不收。 */
export function splitManual(html: string): ManualChapter[] {
  const chapters: ManualChapter[] = [];
  let part: string | null = null;
  // 切出來的順序固定是：標題前的內容、級數、標題、內容、級數、標題、內容……
  const pieces = html.split(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/);
  for (let i = 1; i < pieces.length; i += 3) {
    const h = heading(pieces[i + 1]);
    const body = pieces[i + 2].trim();
    if (pieces[i] === "1") {
      part = h.title;
    } else if (pieces[i] === "2") {
      const intro = { id: `${h.id}-intro`, aliases: [], title: null, html: body };
      chapters.push({ ...h, part, sections: [intro] });
    } else {
      chapters.at(-1)?.sections.push({ ...h, html: body });
    }
  }
  return chapters;
}

/** 比對時不分全形半形與大小寫、不看空白，「AI模型」也找得到「AI 模型」，「４２９」也找得到「429」。 */
const squash = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

/** 一個字連同疊在它上面的符號（聲調、濁音），要一起轉換結果才會和整段轉換相同。 */
const LETTER = /[^][\p{M}\uFF9E\uFF9F]*/gu;

/** 搜尋字用空白分開，每一個都要出現才算符合。 */
export function searchTerms(query: string): string[] {
  return query.trim().split(/\s+/).filter(Boolean).map(squash);
}

/** 每一節拿來比對的文字：章名、節名、內文。 */
export function manualIndex(chapters: ManualChapter[]): Map<string, string> {
  return new Map(
    chapters.flatMap((c) =>
      c.sections.map((s) => [s.id, squash(`${c.title}${s.title ?? ""}${plainText(s.html)}`)] as const)
    )
  );
}

/** 一個符合的位置：從第幾段文字的第幾個字，到第幾段文字的第幾個字（不含）。 */
export type TextMatch = { start: [node: number, offset: number]; end: [node: number, offset: number] };

/**
 * 在一串文字節點裡找出搜尋字的位置，由前到後排好。比對方式和 searchManual 相同：
 * 不分全形半形與大小寫、不看空白，字被連結或粗體切成好幾段也找得到。重疊的只留前面、比較長的那一個。
 * 轉換後字數會變（「…」變成三個點），所以每個轉換後的字都記著它來自原文的哪一個字。
 */
export function findMatches(texts: string[], query: string): TextMatch[] {
  let all = "";
  const letters: { node: number; start: number; end: number }[] = [];
  /** 轉換後的第幾個字，來自 letters 的第幾個。 */
  const from: number[] = [];
  texts.forEach((text, node) => {
    for (const m of text.matchAll(LETTER)) {
      const c = squash(m[0]);
      for (let k = 0; k < c.length; k++) from.push(letters.length);
      letters.push({ node, start: m.index, end: m.index + m[0].length });
      all += c;
    }
  });
  const found: [at: number, end: number][] = [];
  for (const term of new Set(searchTerms(query))) {
    for (let at = all.indexOf(term); at >= 0; at = all.indexOf(term, at + term.length)) found.push([at, at + term.length]);
  }
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out: TextMatch[] = [];
  let last = 0;
  for (const [at, end] of found) {
    if (from[at] < last) continue;
    last = from[end - 1] + 1;
    const a = letters[from[at]];
    const b = letters[from[end - 1]];
    out.push({ start: [a.node, a.start], end: [b.node, b.end] });
  }
  return out;
}

/** 符合的章與節；沒有輸入搜尋字時原樣回傳。 */
export function searchManual(chapters: ManualChapter[], index: Map<string, string>, query: string): ManualChapter[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return chapters;
  return chapters
    .map((c) => ({
      ...c,
      sections: c.sections.filter((s) => s.html !== "" && terms.every((t) => index.get(s.id)?.includes(t))),
    }))
    .filter((c) => c.sections.length > 0);
}
