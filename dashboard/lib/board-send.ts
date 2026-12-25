/** 看板編輯視窗的送出：只送改過的欄位，並帶上使用者動手之前看到的值。 */
import {
  EDIT_FIELDS,
  GONE,
  isBlankRow,
  isListField,
  isRowField,
  matchRows,
  sameField,
  type CardEdit,
  type Conflict,
  type RowField,
} from "@/lib/board-merge";
import type { CycleRow, EditableCard, LinkRow } from "@/lib/board-view";

const SEPARATOR = /[,，、]/;

/**
 * 把標籤欄切開。原本的標籤裡有逗號時，在文字裡認得出來的就保持一整個，不切。
 * 單行輸入框會拿掉換行，比對時也要拿掉。
 */
export function splitTags(raw: string, known: string[]): string[] {
  const shown = known.map((t) => t.replace(/[\r\n]/g, "").trim());
  const free = new Set(shown.keys());
  const out: string[] = [];
  let next = 0;
  for (let i = 0; i < raw.length; ) {
    if (/\s/.test(raw[i])) {
      i++;
      continue;
    }
    const fits = (k: number) =>
      free.has(k) && shown[k] !== "" && raw.startsWith(shown[k], i) && /^\s*([,，、]|$)/.test(raw.slice(i + shown[k].length));
    // 先試照順序輪到的那一個，再試最長的。
    const hit = fits(next) ? next : [...free].filter(fits).sort((a, b) => shown[b].length - shown[a].length)[0];
    if (hit !== undefined) {
      free.delete(hit);
      out.push(known[hit]);
      i += shown[hit].length;
      next = hit + 1;
    } else if (SEPARATOR.test(raw[i])) i++;
    else {
      const rest = raw.slice(i);
      const word = rest.slice(0, rest.search(SEPARATOR) < 0 ? undefined : rest.search(SEPARATOR));
      if (!out.some((t) => t.trim() === word.trim())) out.push(word.trim());
      i += word.length;
    }
  }
  return out;
}

/** 改過哪些欄位。base 是打開視窗時看到的內容。沒有改到任何內容時回 null。 */
export function cardEdit(base: EditableCard, card: EditableCard, tagsText: string): CardEdit | null {
  const edit: CardEdit = { changes: {}, base: {} };
  // 別處已經拿掉的標籤，文字裡還是使用者看到的樣子，也要認得。
  const knownTags = [...base.tags, ...(base.origin?.tags ?? []).filter((t) => !base.tags.includes(t))];
  // 標籤欄沒動過就不要重新切，原本的標籤裡有逗號時會被切開。
  const now = { ...card, tags: tagsText === base.tags.join(", ") ? base.tags : splitTags(tagsText, knownTags) };
  for (const f of EDIT_FIELDS) {
    if (!isRowField(f)) {
      if (sameField(f, base[f], now[f])) continue;
      edit.changes[f] = now[f];
      edit.base[f] = base[f];
      if (f === "tags" && base.origin?.tags) (edit.exact ??= []).push(f);
      continue;
    }
    const before: Row[] = base[f];
    const origin: Row[] | undefined = base.origin?.[f];
    const known = origin !== undefined || (before.length > 0 && before.every((r) => r.from !== undefined));
    // 按了新增卻沒填的那一列不算；原本就空白的列要留著。
    const rows = (now[f] as Row[]).filter((r) => {
      const { from, ...cells } = r;
      const empty = f === "links" ? !r.url?.trim() : isBlankRow(cells);
      return !empty || (known ? from !== undefined : before.some((b) => sameField(f, [b], [r])));
    });
    if (sameField(f, before, rows)) continue;
    edit.changes[f] = rows.map(cellsOf);
    edit.base[f] = before.map(cellsOf);
    if (known) (edit.from ??= {})[f] = origin ? traceRows(f, rows, origin, before) : rows.map((r) => r.from ?? null);
    if (origin) (edit.exact ??= []).push(f);
  }
  return Object.keys(edit.changes).length ? edit : null;
}

type Row = Partial<LinkRow & CycleRow> & { from?: number };
const cellsOf = (row: Row) => {
  const cells = { ...row };
  delete cells.from;
  return cells;
};

/**
 * 衝突之後，每一列是最新內容 now 的第幾列。先看它原本是哪一列、那一列現在在哪裡；
 * 找不到再看有沒有內容完全相同、還沒被對走的。都沒有就是新增的。
 */
function traceRows(field: RowField, rows: Row[], origin: Row[], now: Row[]): (number | null)[] {
  const moved = matchRows(field, origin, now);
  const out = rows.map((r) => (r.from === undefined ? undefined : moved[r.from]));
  return rows.map((r, i) => {
    if (out[i] !== undefined) return out[i];
    const twin = now.findIndex((n, j) => !out.includes(j) && sameField(field, [n], [r]));
    if (twin >= 0) return (out[i] = twin);
    return r.from !== undefined && sameField(field, [origin[r.from]], [r]) ? GONE : null;
  });
}

/** 衝突之後，把「看到的值」換成最新的：再按一次儲存就是確定用自己填的。 */
export function rebase(base: EditableCard, conflicts: Conflict[]): EditableCard {
  const lists = conflicts.filter((c) => isListField(c.field)).map((c) => c.field);
  const next = { ...base, ...Object.fromEntries(conflicts.map((c) => [c.field, c.now])) };
  // 再衝突一次時，列上的 from 指的還是最早看到的那一份。
  if (lists.length) next.origin = { ...Object.fromEntries(lists.map((f) => [f, base[f]])), ...base.origin };
  return next;
}

/** 送出編輯。別處也改過同一欄時不丟錯，回傳衝突，讓視窗顯示兩邊的值。notice 是存好了但要讓使用者知道的事。 */
export async function sendCardEdit(
  id: string,
  edit: CardEdit
): Promise<{ conflicts: null; notice?: string } | { conflicts: Conflict[]; message: string }> {
  const res = await fetch("/api/board/cards", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, ...edit }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data.notice ? { conflicts: null, notice: String(data.notice) } : { conflicts: null };
  const message = data.error ?? `伺服器沒有完成這次操作（${res.status}），請再試一次。`;
  if (res.status === 409 && Array.isArray(data.conflicts)) return { conflicts: data.conflicts, message };
  throw new Error(message);
}
