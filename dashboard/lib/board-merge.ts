/**
 * 看板編輯的合併規則：只動使用者這次改過的欄位，其餘照最新內容保留。
 * 純函式，不連資料庫、不連 GitHub，前端與伺服器共用。
 */
import { cycleRow, itemName, LINK_ALIAS, linkRow, statusLabel } from "@/lib/board-view";
import { isHttpUrl } from "@/lib/http-url";
import { taipeiDay } from "@/lib/range";

export const FIELD_LABELS = {
  title: "顯示標題",
  status: "狀態",
  category: "分類",
  host: "所在電腦",
  path: "專案資料夾",
  summary: "一句話說明",
  progress: "進度",
  notes: "備註",
  apps: "開啟工具",
  links: "相關連結",
  cycles: "開發週期",
  tags: "標籤",
} as const;
export type EditField = keyof typeof FIELD_LABELS;
export const EDIT_FIELDS = Object.keys(FIELD_LABELS) as EditField[];

type Obj = Record<string, unknown>;
export type Fields = Partial<Record<EditField, unknown>>;
/**
 * changes：改過的欄位與新值。base：同樣那幾欄，使用者動手之前看到的值。
 * from：連結與週期的每一列原本是 base 的第幾列，新增的是 null，GONE 是使用者沒動、但別處已經拿掉的。沒有給就靠內容去對。
 * exact：衝突之後再存一次的清單。base 已經換成別處的內容，不能再用位置猜哪一項是改了名稱。
 */
export type CardEdit = {
  changes: Fields;
  base: Fields;
  from?: Partial<Record<RowField, (number | null)[]>>;
  exact?: EditField[];
};
export const GONE = -1;
/** now：看板會顯示的現值，下次送出時當 base。theirs：要給使用者看的別處的值。 */
export type Conflict = { field: EditField; now: unknown; theirs: unknown; mine: unknown };

const LIST_FIELDS: readonly EditField[] = ["apps", "links", "cycles", "tags"];
export const isListField = (f: EditField) => LIST_FIELDS.includes(f);
/** 一項有好幾格的清單，以及看板上看得到的那幾格。 */
const ROW_KEYS = { links: ["label", "url"], cycles: ["start", "end", "note"] } as const;
export type RowField = keyof typeof ROW_KEYS;
export const isRowField = (f: string): f is RowField => Object.hasOwn(ROW_KEYS, f);
const STATUS_KEYS = ["planned", "in-progress", "done"];

export const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** 物件鍵的順序不算差異（資料庫的 jsonb 會重排）；陣列順序算。 */
export function same(a: unknown, b: unknown): boolean {
  const sorted = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sorted);
    if (!isObject(v)) return v ?? null;
    return Object.keys(v)
      .sort()
      .map((k) => [k, sorted(v[k])]);
  };
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

/** 存檔前的整理：去掉前後空白與空項目，沒填網址的連結不存。 */
export function normalizeField(field: EditField, v: unknown): unknown {
  const list = Array.isArray(v) ? v : [];
  switch (field) {
    case "status":
      return STATUS_KEYS.includes(str(v)) ? str(v) : "planned";
    case "apps":
    case "tags":
      return list.map((x) => String(x).trim()).filter(Boolean);
    case "links":
      return trimRows(field, list).filter((l) => l.url);
    case "cycles":
      return trimRows(field, list);
    default:
      return str(v);
  }
}

const trimRows = (field: RowField, list: unknown[]) =>
  list.map((x) => Object.fromEntries(ROW_KEYS[field].map((k) => [k, str((x as Obj | null)?.[k])])));

/** 一列的每一格都是空的。 */
export const isBlankRow = (row: object) => Object.values(row).every((v) => !str(v));

/** 資料庫存不進去的字元：\u0000，以及落單的半個字元。 */
const BAD_CHAR = /\0|\p{Surrogate}/u;
export function hasBadChar(v: unknown): boolean {
  if (typeof v === "string") return BAD_CHAR.test(v);
  if (typeof v !== "object" || v === null) return false;
  return Object.entries(v).some(([k, x]) => BAD_CHAR.test(k) || hasBadChar(x));
}

/**
 * 兩邊內容要不要算一樣。同一套整理用在兩邊：看板不認得的鍵、前後空白、工具的勾選順序都不算差異。
 */
export function sameField(field: EditField, a: unknown, b: unknown): boolean {
  const shape = (v: unknown) => {
    if (!isListField(field)) return str(v);
    const list = Array.isArray(v) ? v : [];
    if (isRowField(field)) return trimRows(field, field === "links" ? list.map(linkRow) : list.map(cycleRow));
    const names = list.map((x) => itemName(x).trim()).filter(Boolean);
    return field === "apps" ? names.sort() : names;
  };
  return same(shape(a), shape(b));
}

/** 讀請求裡的 changes 與 base。型別不對就不收，免得把欄位清空。 */
export function parseEdit(body: Obj): { ok: true; edit: CardEdit } | { ok: false; error: string } {
  const { changes, base } = body;
  if (!isObject(changes) || !isObject(base)) {
    return { ok: false, error: "這一頁是舊版，沒有儲存。請把你填的內容先複製起來，重新整理這一頁再編輯。" };
  }
  const edit: CardEdit = { changes: {}, base: {} };
  const exact = Array.isArray(body.exact) ? EDIT_FIELDS.filter((f) => (body.exact as unknown[]).includes(f)) : [];
  if (exact.length) edit.exact = exact;
  if (hasBadChar(changes)) {
    return { ok: false, error: "內容裡有看不見的特殊字元，看板存不下，沒有儲存。請把剛貼上的內容改成自己打字，再存一次。" };
  }
  for (const [key, value] of Object.entries(changes)) {
    if (!EDIT_FIELDS.includes(key as EditField)) return { ok: false, error: `不能修改「${key}」這個欄位。` };
    const f = key as EditField;
    const good = (v: unknown) => (isListField(f) ? Array.isArray(v) : typeof v === "string");
    if (!good(value) || !good(base[f]) || (f === "status" && !STATUS_KEYS.includes(value as string))) {
      return { ok: false, error: `「${FIELD_LABELS[f]}」的內容格式不對，沒有儲存。` };
    }
    // 沒有網址的連結也要留著：原本就沒有網址的那些不是使用者要刪的，合併時才分得出來。
    edit.changes[f] = isRowField(f) ? trimRows(f, value as unknown[]) : normalizeField(f, value);
    edit.base[f] = base[f];
    const from = isObject(body.from) ? body.from[f] : undefined;
    if (!isRowField(f) || from == null) continue;
    const size = (base[f] as unknown[]).length;
    const used = Array.isArray(from) ? from.filter((n) => n !== null && n !== GONE) : [];
    if (
      !Array.isArray(from) ||
      from.length !== (value as unknown[]).length ||
      new Set(used).size !== used.length ||
      !used.every((n) => Number.isInteger(n) && n >= 0 && n < size)
    ) {
      return { ok: false, error: `「${FIELD_LABELS[f]}」的內容格式不對，沒有儲存。` };
    }
    (edit.from ??= {})[f] = from;
  }
  return { ok: true, edit };
}

/* ── 進度檔在看板上看起來是什麼樣子 ── */

export type ViewContext = {
  name: string;
  description: string;
  created: string;
  lastActivity: string;
  override: { status: string; endDate: string } | null;
  categoryMap: Record<string, string>;
};

const text = (v: unknown) => String(v ?? "");

function viewCycles(sj: Obj, ctx: ViewContext) {
  let out: { start: string; end: string; note: string }[];
  if (Array.isArray(sj.cycles) && sj.cycles.length) {
    out = sj.cycles.map(cycleRow);
  } else {
    const m = ctx.name.match(/^(\d{2})(\d{2})(\d{2})\b/);
    const start = text(sj.startDate) || (m ? `20${m[1]}-${m[2]}-${m[3]}` : "") || ctx.created;
    const end = text(sj.endDate);
    out = start || end ? [{ start, end, note: "" }] : [];
  }
  const last = out.at(-1);
  if (last && !last.end && ctx.override?.status === "done") last.end = ctx.override.endDate;
  return out;
}

function viewProgress(sj: Obj) {
  if (sj.progress) return String(sj.progress);
  const part = (title: string, v: unknown) =>
    Array.isArray(v) && v.length ? [`${title}：\n` + v.map((x) => "• " + x).join("\n")] : [];
  return [...part("已完成", sj.completed), ...part("待完成", sj.todo)].join("\n\n");
}

/**
 * 每一欄在看板上顯示的值。使用者看到的是這個，不是檔案原文，所以比對要用同一套算法。
 * 規則與 lib/db/board.ts 的 getBoardData 相同；tests/board-merge.test.mjs 會核對兩邊一致。
 */
export function viewStatus(data: Obj | null, ctx: ViewContext): Record<EditField, unknown> {
  const sj = data ?? {};
  const cycles = viewCycles(sj, ctx);
  let status = ctx.override?.status || text(sj.status);
  if (!STATUS_KEYS.includes(status)) status = "planned";
  const end = ctx.override?.endDate || cycles.at(-1)?.end;
  if (status === "done" && ctx.lastActivity && end && new Date(ctx.lastActivity) > new Date(end + "T23:59:59Z")) {
    status = "in-progress";
  }
  const names = (v: unknown) => (Array.isArray(v) ? v.map(itemName).filter((s) => s !== "") : []);
  const category = text(sj.category);
  return {
    title: text(sj.title) || ctx.name,
    status,
    category: ctx.categoryMap[category] ?? category,
    host: text(sj.host),
    path: text(sj.path),
    summary: text(sj.summary) || ctx.description,
    progress: viewProgress(sj),
    notes: text(sj.notes),
    apps: names(sj.apps),
    links: Array.isArray(sj.links) ? sj.links.map(linkRow) : [],
    cycles,
    tags: names(sj.tags),
  };
}

/* ── 合併 ── */

/**
 * 合併後清單的一項。from 是原本清單的第幾項，沒有就是新增的。
 * patch 是那一項裡改過的鍵；replaced 代表整項換成 value；兩個都沒有就是一個字都沒動。
 */
export type ListItem = { value: unknown; from?: number; patch?: Obj; replaced?: true };
type Match = (number | undefined)[];

/** mine 每一項對到 old 的第幾項：內容相同、順序也沒變的優先，再來是內容相同但換了位置的。 */
function matchEqual(mine: string[], old: string[]): Match {
  const len = Array.from({ length: mine.length + 1 }, () => new Uint32Array(old.length + 1));
  for (let i = mine.length - 1; i >= 0; i--) {
    for (let j = old.length - 1; j >= 0; j--) {
      len[i][j] = mine[i] === old[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    }
  }
  const match: Match = mine.map(() => undefined);
  for (let i = 0, j = 0; i < mine.length && j < old.length; ) {
    if (mine[i] === old[j]) match[i++] = j++;
    else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  matchRest(match, (i, j) => mine[i] === old[j], old.length);
  return match;
}

/** 還沒對到的，找第一個符合條件、也還沒被對走的。 */
function matchRest(match: Match, fits: (i: number, j: number) => boolean, size: number) {
  match.forEach((hit, i) => {
    if (hit !== undefined) return;
    for (let j = 0; j < size; j++) {
      if (fits(i, j) && !match.includes(j)) {
        match[i] = j;
        return;
      }
    }
  });
}

/** 夾在同一個位置、數量也一樣的，當成是改了內容，不是刪掉再新增。 */
function matchGaps(match: Match, size: number, usable: (j: number) => boolean) {
  for (let s = 0; s < match.length; s++) {
    if (match[s] !== undefined) continue;
    let e = s;
    while (e < match.length && match[e] === undefined) e++;
    const gap: number[] = [];
    for (let j = s ? match[s - 1]! + 1 : 0; j < (match[e] ?? size); j++) {
      if (usable(j) && !match.includes(j)) gap.push(j);
    }
    if (gap.length === e - s) gap.forEach((j, k) => (match[s + k] = j));
    s = e;
  }
}

/** 使用者看不到的項目不是他要刪的，放回原本的位置（接在它前面那一項後面）。 */
function putBack(items: ListItem[], old: unknown[], unseen: (i: number) => boolean): ListItem[] {
  const out = [...items];
  old.forEach((value, from) => {
    if (!unseen(from)) return;
    let at = -1;
    out.forEach((x, k) => {
      if (x.from !== undefined && x.from < from && (at < 0 || x.from > out[at].from!)) at = k;
    });
    out.splice(at + 1, 0, { value, from });
  });
  return out;
}

function mergeNames(field: EditField, old: unknown[], mine: string[], exact: boolean): ListItem[] {
  const names = old.map((v) => itemName(v).trim());
  const match = matchEqual(mine, names);
  if (field === "apps") {
    // 工具是勾選的，沒有順序也不會改名：原本的留在原位，新勾的接在後面。
    const kept = old.flatMap((value, from) => (!names[from] || match.includes(from) ? [{ value, from }] : []));
    return [...kept, ...mine.filter((_, i) => match[i] === undefined).map((value) => ({ value }))];
  }
  if (!exact) matchGaps(match, old.length, (j) => names[j] !== "");
  const items = mine.map((name, i): ListItem => {
    const from = match[i];
    if (from === undefined) return { value: name };
    const el = old[from];
    if (name === names[from]) return { value: el, from };
    return isObject(el) ? { value: { ...el, name }, from, patch: { name } } : { value: name, from, replaced: true };
  });
  return putBack(items, old, (i) => !names[i]);
}

/**
 * 兩份連結（或週期）逐列對起來：先找內容完全相同的，再找網址（開始日）相同、而且兩邊都只有一列是這個值的。
 * 不看位置，對不上就是對不上，才不會把別列的內容當成自己的。
 */
export function matchRows(field: RowField, mine: Obj[], old: Obj[]): Match {
  const whole = (r: Obj) => JSON.stringify(ROW_KEYS[field].map((k) => str(r[k])));
  const match = matchEqual(mine.map(whole), old.map(whole));
  const id = (r: Obj) => str(r[field === "links" ? "url" : "start"]);
  const single = (rows: Obj[], v: string) => rows.filter((r) => id(r) === v).length === 1;
  const fits = (i: number, j: number) => {
    const v = id(mine[i]);
    return v !== "" && v === id(old[j]) && single(mine, v) && single(old, v);
  };
  matchRest(match, fits, old.length);
  return match;
}

/** releaseEnd：手動標記完成時記下的結束日已經寫進清單（或不再適用），那份紀錄要清掉。 */
function mergeRows(
  field: RowField,
  old: unknown[],
  shown: Obj[],
  mine: Obj[],
  from: (number | null)[] | undefined,
  exact: boolean
): { items: ListItem[]; releaseEnd: boolean; badUrls: string[] } {
  const keys = ROW_KEYS[field];
  const match: Match = from
    ? from.map((j) => (j === null || j === GONE ? undefined : j))
    : matchRows(field, mine, shown);
  // 這次新增或改過的網址才檢查；原本就在的，不管寫什麼都不是這次要存的東西。
  const badUrls: string[] = [];
  const checkUrl = (row: Obj) => {
    if (field === "links" && !isHttpUrl(row.url)) badUrls.push(str(row.label) || str(row.url));
  };

  const rows = mine.flatMap((row, i): { row: Obj; j?: number; changed: string[] }[] => {
    const j = match[i];
    if (j === undefined) {
      const empty = field === "links" ? !row.url : isBlankRow(row);
      if (empty) return [];
      if (from?.[i] !== GONE) checkUrl(row);
      return [{ row, changed: [] }];
    }
    const changed: string[] = keys.filter((k) => str(row[k]) !== str(shown[j][k]));
    // 把原本的網址清空，等於移除那個連結。
    if (changed.includes("url")) {
      if (!row.url) return [];
      checkUrl(row);
    }
    return [{ row, j, changed }];
  });

  // 最後一段的結束日有時是「標記完成」時另外記的，檔案裡沒有。那一段還在最後、結束日也沒改，就不用寫進去。
  const last = old.length - 1;
  const tail = rows.at(-1);
  const borrowed = field === "cycles" && last >= 0 && shown[last].end !== cycleRow(old[last]).end;
  const releaseEnd = field === "cycles" && !(borrowed && tail?.j === last && !tail.changed.includes("end"));
  if (borrowed && releaseEnd) rows.find((r) => r.j === last && !r.changed.includes("end"))?.changed.push("end");

  const items = rows.map(({ row, j, changed }): ListItem => {
    if (j === undefined) return { value: row };
    const el = old[j];
    if (!changed.length && j < old.length) return { value: el, from: j };
    const now = (k: string) => (str(row[k]) === str(shown[j][k]) ? shown[j][k] : row[k]);
    if (!isObject(el)) {
      const value = Object.fromEntries(keys.map((k) => [k, now(k)]));
      return j < old.length ? { value, from: j, replaced: true } : { value };
    }
    const patch = Object.fromEntries(changed.map((k) => [field === "links" ? linkKey(el, k) : k, now(k)]));
    return { value: { ...el, ...patch }, from: j, patch };
  });
  if (from && !exact) return { items, releaseEnd, badUrls };
  // 別處剛加進來、看起來整列空白的項目，使用者看不出來，不會是刻意刪的。
  return { items: putBack(items, old, (j) => isBlankRow(shown[j]) && !match.includes(j)), releaseEnd, badUrls };
}

/** 那一項原本用 name／href，就改那個鍵，不要另外多一個。 */
function linkKey(el: Obj, k: string): string {
  const alias = LINK_ALIAS[k as keyof typeof LINK_ALIAS];
  return el[k] == null && el[alias] != null ? alias : k;
}

export type EditPlan = {
  conflicts: Conflict[];
  /** 原本的內容不是清單，看板顯示不出來，寫下去會蓋掉。 */
  unreadable: EditField[];
  /** 這次新增或改過、但不是 http／https 網址的連結（名稱，沒有名稱就是網址）。 */
  badUrls: string[];
  apply: Fields;
  /** 清單欄位逐項的來源，改原文時只動有變的那幾項。 */
  lists: Partial<Record<EditField, ListItem[]>>;
  releaseEnd: boolean;
};

/**
 * 逐欄決定要不要寫。別處改過、而且和使用者填的不一樣，就是衝突。
 * latest 是最新內容；cachedStatus 是看板上次記下的檔案狀態（手動移動會蓋住檔案狀態，
 * 光看顯示值會漏掉檔案其實變了），不適用時不給。
 */
export function planEdit(
  edit: CardEdit,
  latest: Obj | null,
  view: Record<EditField, unknown>,
  cachedStatus?: { value: unknown }
): EditPlan {
  const plan: EditPlan = { conflicts: [], unreadable: [], badUrls: [], apply: {}, lists: {}, releaseEnd: false };
  for (const f of Object.keys(edit.changes) as EditField[]) {
    const mine = edit.changes[f];
    const now = view[f];
    const untouched = sameField(f, now, edit.base[f]);
    if (sameField(f, mine, edit.base[f]) || sameField(f, now, mine)) continue;
    const hidden = f === "status" && cachedStatus && !same(latest?.status, cachedStatus.value);
    if ((hidden || !untouched) && !same(latest?.[f], mine)) {
      plan.conflicts.push({ field: f, now, theirs: hidden && latest?.status ? latest.status : now, mine });
      continue;
    }
    if (!isListField(f)) {
      plan.apply[f] = mine;
      continue;
    }
    const old = latest?.[f];
    if (!Array.isArray(old) && old != null && old !== "" && !same(old, {})) {
      plan.unreadable.push(f);
      continue;
    }
    const before: unknown[] = Array.isArray(old) ? old : [];
    const exact = edit.exact?.includes(f) ?? !untouched;
    let items: ListItem[];
    if (isRowField(f)) {
      const merged = mergeRows(f, before, now as Obj[], mine as Obj[], untouched ? edit.from?.[f] : undefined, exact);
      plan.badUrls = merged.badUrls;
      items = merged.items;
      plan.releaseEnd = merged.releaseEnd;
    } else items = mergeNames(f, before, mine as string[], exact);
    plan.apply[f] = items.map((x) => x.value);
    plan.lists[f] = items;
  }
  return plan;
}

/** 網址不能用時給使用者看的話。 */
export const badUrlText = (names: string[]) =>
  `${names.map((n) => `「${n}」`).join("、")}的網址要用 https:// 或 http:// 開頭，例如 https://example.com。這次沒有儲存，改好再按一次「儲存」。`;

/** 清空之後看板會自己補上別的內容的欄位。 */
const FILLED_IN: Partial<Record<EditField, string>> = {
  cycles:
    "「開發週期」沒有移除：這一段是看板用專案的開始日期或建立日期自動算出來的，移除後還是會出現。要換成別的日期，直接改這一段再儲存。",
  summary: "「一句話說明」沒有清空：這一欄空白時，看板會顯示 GitHub 上的專案說明。要換成別的，直接改寫再儲存。",
  progress: "「進度」沒有清空：這一欄空白時，看板會顯示進度檔裡的已完成與待完成清單。要換成別的，直接改寫再儲存。",
};

/**
 * 清空了、看板上卻還是一樣的欄位不要寫，並說明原因，免得顯示成功卻沒有變化。
 * after 是照 plan 寫完之後看板會顯示的內容。
 */
export function dropFilledIn(
  plan: EditPlan,
  now: Record<EditField, unknown>,
  after: Record<EditField, unknown>
): { dropped: string[]; notes: string[] } {
  const dropped: string[] = [];
  const notes: string[] = [];
  for (const [f, why] of Object.entries(FILLED_IN) as [EditField, string][]) {
    const v = plan.apply[f];
    if (Array.isArray(v) ? v.length : v !== "") continue;
    if (sameField(f, after[f], now[f])) {
      dropped.push(why);
      delete plan.apply[f];
    } else if (f === "cycles" && (after.cycles as unknown[]).length) {
      notes.push("開發週期已經移除。看板改用專案的開始日期或建立日期自動算出一段，所以還會看到一段。");
    }
  }
  return { dropped, notes };
}

function valueText(field: EditField, v: unknown): string {
  const list = Array.isArray(v) ? v : [];
  let s: string;
  if (field === "status") s = statusLabel(String(v));
  else if (field === "links") s = list.map((l) => `${l.label} ${l.url}`.trim()).join("、");
  else if (field === "cycles") {
    s = list
      .map((c) => `${c.start || "沒填開始日"} 到 ${c.end || "進行中"}${c.note ? `（${c.note}）` : ""}`)
      .join("、");
  } else s = isListField(field) ? list.join("、") : String(v ?? "");
  return s.trim() ? `「${s}」` : "空白";
}

/** 衝突時給使用者看的話，一行一段。place 是另一份內容在哪裡，例如「GitHub 上」。 */
export function conflictText(conflicts: Conflict[], place: string): string {
  return [
    `還沒儲存。你改的欄位，${place}的內容在你編輯時也被改過了：`,
    ...conflicts.map(
      (c) => `${FIELD_LABELS[c.field]}：${place}現在是${valueText(c.field, c.theirs)}，你填的是${valueText(c.field, c.mine)}。`
    ),
    `要用你填的，再按一次「儲存」。要用${place}的，把那一欄改成跟它一樣再儲存。`,
  ].join("\n");
}

/* ── 進度檔原文 ── */

/** 第一次建立進度檔時的完整內容。 */
export function newStatusFile(name: string, view: Record<EditField, unknown>, apply: Fields, today: string): Obj {
  const all = Object.fromEntries(EDIT_FIELDS.map((f) => [f, apply[f] ?? view[f]])) as Record<EditField, unknown>;
  return { name, ...all, updatedAt: today, completedAt: null };
}

/** 讀不懂（不是合法 JSON，或最外層不是物件）回 null。開頭的 BOM 不影響。 */
export function parseStatusText(raw: string): Obj | null {
  try {
    const v: unknown = JSON.parse(raw.replace(/^\uFEFF/, ""));
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/* 在合法的 JSON 原文裡找位置。i 是目前的位置，回傳下一個位置。 */
function skipSpace(raw: string, i: number): number {
  while (/\s/.test(raw[i])) i++;
  return i;
}
function stringEnd(raw: string, i: number): number {
  for (i++; raw[i] !== '"'; i++) if (raw[i] === "\\") i++;
  return i + 1;
}
function valueEnd(raw: string, i: number): number {
  if (raw[i] === '"') return stringEnd(raw, i);
  if (raw[i] !== "{" && raw[i] !== "[") {
    while (!/[\s,}\]]/.test(raw[i])) i++;
    return i;
  }
  let depth = 0;
  for (;;) {
    if (raw[i] === '"') {
      i = stringEnd(raw, i);
      continue;
    }
    if (raw[i] === "{" || raw[i] === "[") depth++;
    else if (raw[i] === "}" || raw[i] === "]") depth--;
    i++;
    if (depth === 0) return i;
  }
}

type Prop = { key: string; keyStart: number; keyEnd: number; start: number; end: number };

/** 找出最外層每個欄位在原文的位置。傳進來的一定要是合法的 JSON 物件。 */
function scanProps(raw: string): { open: number; props: Prop[] } {
  const open = raw.indexOf("{");
  const props: Prop[] = [];
  let i = skipSpace(raw, open + 1);
  while (raw[i] !== "}") {
    const keyStart = i;
    const keyEnd = stringEnd(raw, i);
    const start = skipSpace(raw, skipSpace(raw, keyEnd) + 1);
    const end = valueEnd(raw, start);
    props.push({ key: JSON.parse(raw.slice(keyStart, keyEnd)), keyStart, keyEnd, start, end });
    i = skipSpace(raw, end);
    if (raw[i] === ",") i = skipSpace(raw, i + 1);
  }
  return { open, props };
}

/** 找出陣列每一項在原文的位置。傳進來的一定要是合法的 JSON 陣列。 */
function scanItems(raw: string): { start: number; end: number }[] {
  const items: { start: number; end: number }[] = [];
  let i = skipSpace(raw, 1);
  while (raw[i] !== "]") {
    const end = valueEnd(raw, i);
    items.push({ start: i, end });
    i = skipSpace(raw, end);
    if (raw[i] === ",") i = skipSpace(raw, i + 1);
  }
  return items;
}

function inlineJson(v: unknown, gap: string): string {
  if (Array.isArray(v)) return `[${v.map((x) => inlineJson(x, gap)).join("," + gap)}]`;
  if (!isObject(v)) return JSON.stringify(v);
  const rows = Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}:${gap}${inlineJson(x, gap)}`);
  return `{${rows.join("," + gap)}}`;
}

/** 檔案的排版：換行字元、一層縮排（單行的檔是空字串）、逗號與冒號後面的空格。 */
type Style = { eol: string; indent: string; gap: string };

/** 清單的原文只動有變的項目，其餘連同中間的逗號與換行照抄。 */
function listText(raw: string, items: ListItem[], style: Style): string {
  if (!items.length) return "[]";
  const spans = scanItems(raw);
  const own = spans.map((s) => raw.slice(s.start, s.end));
  const between = (i: number) => raw.slice(spans[i].end, spans[i + 1].start);
  const head = raw.slice(0, spans[0].start);
  const pad = head.includes("\n") ? style.eol + head.slice(head.lastIndexOf("\n") + 1) : null;
  const sample = own.find((s) => s.startsWith("{"));
  const oneLine = !style.indent || (sample ? !sample.includes("\n") : pad === null);

  const render = (x: ListItem) => {
    if (x.from !== undefined && x.patch) return setProps(own[x.from], x.patch, style);
    if (x.from !== undefined && !x.replaced) return own[x.from];
    if (oneLine) return inlineJson(x.value, style.gap);
    return JSON.stringify(x.value, null, style.indent).replace(/\n/g, pad ?? style.eol);
  };
  const separator = (a: number | undefined, b: number | undefined) => {
    if (a !== undefined && b === a + 1) return between(a);
    if (b) return between(b - 1);
    if (a !== undefined && a < own.length - 1) return between(a);
    return own.length > 1 ? between(own.length - 2) : "," + (pad ?? style.gap);
  };
  const body = items.map((x, i) => (i ? separator(items[i - 1].from, x.from) : "") + render(x));
  return head + body.join("") + raw.slice(spans.at(-1)!.end);
}

/**
 * 在一個物件的原文上換掉指定的欄位，沒有的接在最後面。
 * outer 有給代表這是清單裡的一項，排版照外層的檔案。
 */
function setProps(raw: string, changes: Obj, outer?: Style, lists: EditPlan["lists"] = {}): string {
  const before = parseStatusText(raw) ?? {};
  const { open, props } = scanProps(raw);
  const first = props[0];
  const eol = outer?.eol ?? (raw.includes("\r\n") ? "\r\n" : "\n");
  const lead = first ? raw.slice(open + 1, first.keyStart) : outer ? "" : eol + "  ";
  const multi = lead.includes("\n");
  const indent = multi ? lead.slice(lead.lastIndexOf("\n") + 1) : "";
  const colon = first ? raw.slice(first.keyEnd, first.start) : ": ";
  const gap = /\s$/.test(colon) ? " " : "";
  const style: Style = outer ?? { eol, indent, gap };
  const render = (v: unknown, old?: string) => {
    const oneLine = !multi || !indent || (old !== undefined && /^[[{]\s*[^\s\]}]/.test(old) && !old.includes("\n"));
    return oneLine ? inlineJson(v, gap) : JSON.stringify(v, null, indent).replace(/\n/g, eol + indent);
  };

  const edits: { start: number; end: number; text: string }[] = [];
  const added: string[] = [];
  for (const [key, value] of Object.entries(changes)) {
    if (same(before[key], value) && Object.hasOwn(before, key)) continue;
    // 同名欄位重複時，JSON 以最後一個為準。
    const p = props.findLast((x) => x.key === key);
    if (!p) {
      added.push(`${JSON.stringify(key)}${colon}${render(value)}`);
      continue;
    }
    const old = raw.slice(p.start, p.end);
    const items = lists[key as EditField];
    const byItem = items && Array.isArray(before[key]) && before[key].length > 0;
    edits.push({ start: p.start, end: p.end, text: byItem ? listText(old, items, style) : render(value, old) });
  }
  if (added.length) {
    const last = props.at(-1);
    const between = multi ? eol + indent : gap;
    if (last) edits.push({ start: last.end, end: last.end, text: added.map((a) => `,${between}${a}`).join("") });
    else {
      const text = outer ? added.join("," + gap) : between + added.join("," + between) + eol;
      edits.push({ start: open + 1, end: raw.lastIndexOf("}"), text });
    }
  }
  let out = raw;
  // 同一個位置可能同時有「換掉最後一欄」與「接在後面」，後加的要先做。
  for (const e of edits.sort((a, b) => b.start - a.start || b.end - a.end)) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return out;
}

/**
 * 在原文上只換掉指定欄位的值，其餘一個字都不動（欄位順序、縮排、換行、BOM、數字寫法）。
 * 清單欄位有給 lists 時，清單裡沒改到的項目也一個字都不動。檔案裡沒有的欄位接在最後面。
 */
export function editStatusText(raw: string, changes: Obj, lists?: EditPlan["lists"]): string {
  const before = parseStatusText(raw);
  if (!before) throw new Error("進度檔不是合法的 JSON 物件");
  const out = setProps(raw, changes, undefined, lists);
  if (!same(parseStatusText(out), { ...before, ...changes })) throw new Error("進度檔合併結果不正確，沒有寫入");
  return out;
}

const STAMP = /^\d{4}([-/.])\d{2}\1\d{2}(?:([T ])\d{2}:\d{2}(:\d{2})?(\.\d+)?( ?)(Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * 「內容更新」日期的新值：用現在的時間（沒寫時區的以台北為準），寫法照原本的。
 * 原本沒有內容就只寫日期。看不懂的寫法、或原本的時間比現在還晚，維持原樣。
 */
export function nextUpdatedAt(old: unknown, now = new Date()): unknown {
  if (old == null || old === "") return taipeiDay(now);
  const m = typeof old === "string" ? STAMP.exec(old) : null;
  if (!m) return old;
  const [, dash, sep, seconds, fraction = "", space, zone] = m;
  const offset = zone === "Z" ? 0 : zone ? Number(zone[0] + 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2))) : 480;
  const local = new Date(now.getTime() + offset * 60_000).toISOString();
  let next = local.slice(0, 10).replaceAll("-", dash);
  if (sep) {
    next += sep + local.slice(11, seconds ? 19 : 16) + local.slice(19, 23).padEnd(fraction.length, "0").slice(0, fraction.length);
    next += space + (zone ?? "");
  }
  // 寫法與時區都相同，直接比字串就是比先後。
  return next > (old as string) ? next : old;
}

/* ── 電腦推送 ── */

/**
 * 推送進來時，哪些欄位要留看板上的值：在看板上改過、而推送的內容和上次一樣，代表檔案那邊沒有新東西。
 * 備註是使用者自己寫的，看板上改過就留著，不論檔案有沒有變（檔案那份還在電腦上，看板這份只有一份）。
 * 狀態只在推送內容和上次完全一樣時才留：檔案有新內容代表又在開發，要照檔案的狀態走。
 * last 是上次推送的內容；不知道時給 null，只保護備註。
 */
export function keptOnPush(board: Obj, last: Obj | null, incoming: Obj): EditField[] {
  return EDIT_FIELDS.filter((f) => {
    if (last && same(board[f], last[f])) return false;
    if (last && (f === "status" ? same(incoming, last) : same(incoming[f], last[f]))) return true;
    return f === "notes" && board.notes !== "" && !same(board.notes, incoming.notes);
  });
}
