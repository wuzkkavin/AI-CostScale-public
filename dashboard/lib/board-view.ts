/** 「專案看板」的純邏輯：狀態、需要注意的條件、花費文字、編輯表單的初值。不碰資料庫。 */
import type { BoardProject } from "@/lib/db";
import { hasChanges } from "@/lib/board-edit";

export type BoardStatus = BoardProject["status"];
export type CardData = BoardProject & {
  /** 三個都是 null 代表沒有軟體把看板名填成這個專案。 */
  spendGatewayTwd: number | null;
  spendBillingGrossTwd: number | null;
  spendBillingNetTwd: number | null;
};

export const STATUSES: { key: BoardStatus; label: string; desc: string }[] = [
  { key: "planned", label: "待設計", desc: "只有想法，還沒開工。" },
  { key: "in-progress", label: "設計中", desc: "正在開發。" },
  { key: "done", label: "已完成", desc: "做完了。之後又有新的程式碼，會自動回到「設計中」。" },
];
export const statusLabel = (s: string) => STATUSES.find((x) => x.key === s)?.label ?? "待設計";

/* ── 清單的一項在看板上顯示成什麼。看板與編輯時的比對共用，兩邊才不會對不起來 ── */

export type LinkRow = { label: string; url: string };
export type CycleRow = { start: string; end: string; note: string };
/** 有些專案的連結用這兩個鍵名。 */
export const LINK_ALIAS = { label: "name", url: "href" } as const;

const text = (v: unknown) => String(v ?? "");
const fields = (v: unknown) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null);

export function linkRow(v: unknown): LinkRow {
  const o = fields(v);
  if (o) return { label: text(o.label ?? o[LINK_ALIAS.label]), url: text(o.url ?? o[LINK_ALIAS.url]) };
  // 整項只有一段字：是網址就當網址，不是就當名稱，才不會變成點了沒用的連結。
  return /^https?:\/\//i.test(text(v)) ? { label: "", url: text(v) } : { label: text(v), url: "" };
}

export function cycleRow(v: unknown): CycleRow {
  const o = fields(v);
  return o ? { start: text(o.start), end: text(o.end), note: text(o.note) } : { start: "", end: "", note: text(v) };
}

/** 工具與標籤的一項；物件取 name，顯示不出來的回空字串。 */
export function itemName(v: unknown): string {
  const o = fields(v);
  return o ? (typeof o.name === "string" ? o.name : "") : text(v);
}

const DAY_MS = 86_400_000;

/** 距離最後一次收到推送幾天。null 代表不適用，或這張卡還沒有推送時間，不能當成失聯。 */
export function pushAgeDays(p: Pick<BoardProject, "lastPushedAt">, now = Date.now()): number | null {
  const t = Date.parse(p.lastPushedAt);
  return Number.isNaN(t) ? null : Math.floor((now - t) / DAY_MS);
}

export const isStale = (p: Pick<BoardProject, "staleDays">) => p.staleDays !== null && p.staleDays >= 30;

export type AttentionKey = "stale" | "nopush" | "reopened" | "nostatus" | "nohost";
export const ATTENTION: { key: AttentionKey; label: string; test: (p: CardData) => boolean }[] = [
  { key: "stale", label: "停滯超過 30 天", test: (p) => p.status === "in-progress" && isStale(p) },
  // 只有電腦推送上來的卡才會失聯；看的是最後一次收到推送，不是內容上寫的更新日期。
  { key: "nopush", label: "超過 3 天沒收到推送", test: (p) => p.source === "pushed" && (pushAgeDays(p) ?? 0) >= 3 },
  { key: "reopened", label: "已完成又有新開發", test: (p) => p.reactivated },
  { key: "nostatus", label: "追蹤中，還沒填進度", test: (p) => p.source === "github" && !p.hasStatusFile },
  // 只放雲端連結、沒有本機資料夾的專案是完整的，不算開不了。
  {
    key: "nohost",
    label: "沒有資料夾也沒有連結",
    test: (p) => p.hasStatusFile && !p.host && !p.path && p.links.length === 0,
  },
];

const twd = (n: number) => `NT$ ${Math.round(n).toLocaleString("en-US")}`;

/** 卡片上的花費。閘道與 GCP 帳單部分重疊，分開列、不相加。 */
export function spendLines(p: CardData): { label: string; text: string; net: string | null }[] {
  const out: { label: string; text: string; net: string | null }[] = [];
  if ((p.spendGatewayTwd ?? 0) > 0) out.push({ label: "閘道", text: twd(p.spendGatewayTwd!), net: null });
  if ((p.spendBillingGrossTwd ?? 0) > 0) {
    out.push({
      label: "GCP 帳單",
      text: twd(p.spendBillingGrossTwd!),
      net: p.spendBillingNetTwd === null ? null : twd(p.spendBillingNetTwd),
    });
  }
  return out;
}

/** 沒有金額可以列時要寫的話：沒對應到軟體，和有對應但沒花錢，是兩件事。 */
export function noSpendText(p: CardData): string {
  const linked = p.spendGatewayTwd !== null || p.spendBillingGrossTwd !== null || p.spendBillingNetTwd !== null;
  return linked ? "沒有花費" : "還沒對應到軟體";
}

/** 用本機小幫手打開資料夾的網址。 */
export function openHref(p: Pick<BoardProject, "path" | "apps">): string {
  const apps = p.apps.length ? `&apps=${encodeURIComponent(p.apps.join(","))}` : "";
  return `apphub://open?path=${encodeURIComponent(p.path)}${apps}`;
}

/** 移到另一個狀態要怎麼做。改回「待設計」沒有單獨的動作，要走編輯視窗。 */
export function moveAction(to: BoardStatus): "complete" | "reopen" | "edit" {
  if (to === "done") return "complete";
  return to === "in-progress" ? "reopen" : "edit";
}

export type EditableCard = {
  id?: string;
  name: string;
  title: string;
  status: string;
  category: string;
  host: string;
  path: string;
  summary: string;
  progress: string;
  notes: string;
  apps: string[];
  /** from：打開視窗時的第幾項。編輯時跟著走，儲存時才知道是改了哪一項、刪了哪一項。 */
  links: (LinkRow & { from?: number })[];
  cycles: (CycleRow & { from?: number })[];
  tags: string[];
  /** 衝突之後才有：那幾個清單，使用者打開視窗時看到的樣子。列上的 from 指的是這裡的第幾項。 */
  origin?: { links?: LinkRow[]; cycles?: CycleRow[]; apps?: string[]; tags?: string[] };
};

export const EMPTY_CARD: EditableCard = {
  name: "",
  title: "",
  status: "planned",
  category: "",
  host: "",
  path: "",
  summary: "",
  progress: "",
  notes: "",
  apps: [],
  links: [],
  cycles: [],
  tags: [],
};

/** 編輯表單的初值。也是送出時比對「哪些欄位改過」的依據，所以每一個都要帶。 */
export function toEditable(p: BoardProject): EditableCard {
  return {
    id: p.id,
    name: p.name,
    title: p.title,
    status: p.status,
    category: p.category,
    host: p.host,
    path: p.path,
    summary: p.summary,
    progress: p.progress,
    notes: p.notes,
    apps: p.apps,
    links: p.links.map((l, from) => ({ ...l, from })),
    cycles: p.cycles.map((c, from) => ({ ...c, from })),
    tags: p.tags,
  };
}

/** GitHub 專案的卡片，儲存會寫回那個專案的進度檔。 */
export const isGithubCard = (id: string | undefined) =>
  Boolean(id && id.includes("/") && !id.startsWith("draft:") && !id.startsWith("push:"));

export type BoardLists = { tracked: string[]; categories: string[]; apps: string[] };

/** 只挑出改過的清單。沒改的不送，才不會把別處剛存的內容蓋掉。 */
export function changedLists(before: BoardLists, after: BoardLists): Partial<BoardLists> {
  const out: Partial<BoardLists> = {};
  // 追蹤清單取消再勾回來順序會變，內容相同就不算改過。
  if (hasChanges([...before.tracked].sort(), [...after.tracked].sort())) out.tracked = after.tracked;
  if (hasChanges(before.categories, after.categories)) out.categories = after.categories;
  if (hasChanges(before.apps, after.apps)) out.apps = after.apps;
  return out;
}
