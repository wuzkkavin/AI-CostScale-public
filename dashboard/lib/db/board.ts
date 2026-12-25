/** 專案看板。 */
import { cycleRow, itemName, linkRow } from "@/lib/board-view";
import { markLoadFailed } from "@/lib/load-state";
import { getPool } from "./core";

// ── Phase 5 A2：專案看板 ──────────────────────────────────────────

export type BoardCycle = { start: string; end: string; note: string };

export type BoardLink = { label: string; url: string };

export type BoardProject = {
  id: string;
  name: string;
  owner: string;
  title: string;
  /** 生效狀態：override 蓋過 status.json，「完成後又有活動」自動回到 in-progress。 */
  status: "planned" | "in-progress" | "done";
  category: string;
  host: string;
  path: string;
  apps: string[];
  links: BoardLink[];
  summary: string;
  cycles: BoardCycle[];
  progress: string;
  notes: string;
  tags: string[];
  updatedAt: string;
  hasStatusFile: boolean;
  source: "github" | "draft" | "pushed";
  url: string;
  lastActivity: string;
  /** 設計中專案距上次程式碼活動的天數，null = 不適用或無資料。 */
  staleDays: number | null;
  /**
   * 本機推送的卡片最後一次收到推送的時間（ISO）。空字串＝從未收到過，
   * 那代表這張卡是在這個欄位加上之前推的，之後只要那台電腦還在推就會補上。
   * 這與 updatedAt 不同：updatedAt 是 status.json 內容自己宣稱的日期，
   * 內容沒改但排程還在推的時候它不會動；last_pushed_at 才看得出「還活著嗎」。
   */
  lastPushedAt: string;
  reactivated: boolean;
  /**
   * 排序用的時間戳（毫秒）。取「這張卡最近一次有動靜」的那個時間。
   *
   * 2026-09-21 修：原本是字串且取 `pushed_at`——但那個欄位的語意是
   * **「這張卡第一次出現的時間」**（push 路由刻意用 COALESCE 保留第一次的值），
   * 於是看板其實是按「卡片建立順序」排的，不是按「誰最近有更新」。
   * 使用者回饋：「專案看板不是有更新的會排在最前面嗎？為何我看他都不會動」。
   *
   * 現在取 updated_at（status.json 寫的內容日期）與 last_pushed_at（實際收到推送的時間）
   * 之中較晚的那個。用數字不用字串：內容日期有的寫 "2026-09-21"、有的寫
   * "2026-09-21T16:30:00+08:00"，字串比大小會讓只寫日期的那張永遠排在同一天有時間的後面。
   */
  sortKey: number;
};

export type BoardData = {
  projects: BoardProject[];
  /** GitHub 快取的最後同步時間。null = 從未同步（GITHUB_TOKEN 未設定時就是這樣）。 */
  githubSyncedAt: Date | null;
  githubRepoCount: number;
};

function boardParsePrefixDate(name: string): string {
  const m = String(name || "").match(/^(\d{2})(\d{2})(\d{2})\b/);
  return m ? `20${m[1]}-${m[2]}-${m[3]}` : "";
}

/**
 * 開發週期與進度說明的推導，語意照搬 App Hub 的 projects.js——
 * A2 的驗收是與線上看板並排比對，任何「順手改進」都會讓比對失敗。
 * 想改的等 A3 寫入功能落地、舊站下線之後再說。
 */
function boardDeriveCycles(
  obj: Record<string, unknown> | null,
  name: string,
  createdAt: string
): BoardCycle[] {
  const cycles = obj?.cycles;
  if (Array.isArray(cycles) && cycles.length) {
    return cycles.map(cycleRow);
  }
  const start = String(obj?.startDate ?? "") || boardParsePrefixDate(name) || createdAt;
  const end = String(obj?.endDate ?? "");
  if (!start && !end) return [];
  return [{ start, end, note: "" }];
}

function boardDeriveProgress(status: Record<string, unknown> | null): string {
  if (status?.progress) return String(status.progress);
  if (!status) return "";
  const parts: string[] = [];
  const completed = status.completed as string[] | undefined;
  const todo = status.todo as string[] | undefined;
  if (completed?.length) parts.push("已完成：\n" + completed.map((x) => "• " + x).join("\n"));
  if (todo?.length) parts.push("待完成：\n" + todo.map((x) => "• " + x).join("\n"));
  return parts.join("\n\n");
}

/**
 * status.json 的字串陣列欄位（apps、tags）。
 *
 * 部分專案把物件塞進 apps —— `{url,name}`（其實是 links）與 `{name,role}`
 * （其實是技術堆疊）。原本的 `String(s)` 會把它們變成 `[object Object]`，
 * 直接吐進卡片的「開啟」連結。物件一律取 name，取不到就丟掉，
 * 寧可少一個項目也不要吐垃圾字串給小幫手。
 */
function boardStrArr(v: unknown): string[] {
  return Array.isArray(v) ? v.map(itemName).filter((s) => s !== "") : [];
}

/**
 * 三欄看板的彙整。資料全部來自 PostgreSQL（A1 遷移的卡片 ＋ A2 的 GitHub 快取），
 * 這個請求不打 GitHub——同步是排程的事，GitHub 掛了看板照常，只是資料舊。
 *
 * 合併規則照搬 App Hub：GitHub 卡與草稿先進，本機推送同名覆蓋（推送最新）。
 */
/** 沒寫時區的一律當 UTC，結果才不會跟著執行環境的時區變。解析不出來回 NaN。 */
function parseUtc(value: string): number {
  const zoned = /(:\d{2}(\.\d+)?\s*[+-]\d{2}(:?\d{2})?|Z|GMT|UTC)$/i.test(value);
  const utc = zoned ? NaN : Date.parse(`${value}Z`);
  return Number.isNaN(utc) ? Date.parse(value) : utc;
}

/**
 * 一組時間字串裡最晚的那個，回毫秒。全部解析不出來就回 0。
 * 日期格式混用（"2026-09-21" 與 "2026-09-21T16:30:00+08:00"）是常態，
 * 所以一律轉成時間戳再比，不要用字串比大小。
 */
function tsOf(...values: (string | null | undefined)[]): number {
  let best = 0;
  for (const v of values) {
    if (!v) continue;
    const t = parseUtc(String(v));
    if (Number.isFinite(t) && t > best) best = t;
  }
  return best;
}

export async function getBoardData(): Promise<BoardData> {
  try {
    const client = getPool();
    const [gh, ov, cards, mapRow] = await Promise.all([
      client.query(
        `SELECT repo, name, description, html_url,
                to_char(repo_created,'YYYY-MM-DD') created, repo_pushed,
                status_json, to_char(last_activity,'YYYY-MM-DD') last_activity, synced_at
           FROM costscale.board_github`
      ),
      client.query(
        `SELECT repo, status, to_char(end_date,'YYYY-MM-DD') end_date
           FROM costscale.board_overrides`
      ),
      client.query(
        `SELECT id, source, name, title, status, category, host, path, summary,
                progress, notes, apps, links, cycles, tags, updated_at, pushed_at,
                last_pushed_at, created_at, raw
           FROM costscale.board_cards`
      ),
      client.query(`SELECT value FROM costscale.settings WHERE key = 'board_category_map'`),
    ]);

    // 分類收斂：歷史資料的 23 種自創分類在顯示層
    // 對映到受控清單，原始值不動——治理是呈現規則，不是資料改寫。
    // 對照表存在 settings（board_category_map），之後設定頁可調。
    // 表上沒有的值原樣顯示，不硬塞「其他」——新出現的正當分類不該被吃掉。
    let catMap: Record<string, string> = {};
    try {
      catMap = mapRow.rows[0] ? JSON.parse(mapRow.rows[0].value) : {};
    } catch {
      catMap = {};
    }
    const mapCat = (c: string) => catMap[c] ?? c;

    const ovByRepo = new Map(ov.rows.map((r) => [r.repo, r]));
    const now = Date.now();

    const ghProjects: BoardProject[] = gh.rows.map((r) => {
      const sj = (r.status_json ?? null) as Record<string, unknown> | null;
      const override = ovByRepo.get(r.repo);
      let effective = String(sj?.status ?? "planned");
      if (override?.status) effective = override.status;
      if (!["planned", "in-progress", "done"].includes(effective)) effective = "planned";

      const cycles = boardDeriveCycles(sj, r.name, r.created ?? "");
      if (override?.status === "done" && override.end_date && cycles.length) {
        const last = cycles[cycles.length - 1];
        if (!last.end) last.end = override.end_date;
      }

      const lastActivity = r.last_activity ?? "";
      let staleDays: number | null = null;
      let reactivated = false;
      if (effective === "done" && lastActivity) {
        const endDate =
          override?.end_date || (cycles.length ? cycles[cycles.length - 1].end : "") || "";
        if (endDate && new Date(lastActivity) > new Date(endDate + "T23:59:59Z")) {
          effective = "in-progress";
          reactivated = true;
        }
      }
      if (effective === "in-progress" && lastActivity) {
        staleDays = Math.max(0, Math.floor((now - new Date(lastActivity).getTime()) / 86400000));
      }
      const pushedAt = r.repo_pushed ? new Date(r.repo_pushed).toISOString() : "";
      return {
        id: r.repo,
        name: r.name,
        owner: String(r.repo).split("/")[0] ?? "",
        title: String(sj?.title ?? "") || r.name,
        status: effective as BoardProject["status"],
        category: mapCat(String(sj?.category ?? "")),
        host: String(sj?.host ?? ""),
        path: String(sj?.path ?? ""),
        apps: boardStrArr(sj?.apps),
        links: Array.isArray(sj?.links) ? sj.links.map(linkRow) : [],
        summary: String(sj?.summary ?? "") || r.description || "",
        cycles,
        progress: boardDeriveProgress(sj),
        notes: String(sj?.notes ?? ""),
        tags: boardStrArr(sj?.tags),
        updatedAt: String(sj?.updatedAt ?? ""),
        hasStatusFile: sj !== null,
        source: "github",
        url: r.html_url ?? "",
        lastActivity,
        staleDays,
        reactivated,
        // GitHub 來源的卡不是靠推送進來的，這一欄不適用。
        lastPushedAt: "",
        sortKey: tsOf(lastActivity, pushedAt),
      };
    });

    const cardProjects: BoardProject[] = cards.rows.map((r) => {
      const isDraft = r.source === "draft";
      let staleDays: number | null = null;
      if (!isDraft && r.status === "in-progress" && r.updated_at) {
        const t = parseUtc(r.updated_at);
        if (!Number.isNaN(t)) staleDays = Math.max(0, Math.floor((now - t) / 86400000));
      }
      const pushedAt = r.pushed_at ? new Date(r.pushed_at).toISOString() : "";
      const lastPushedAt = r.last_pushed_at ? new Date(r.last_pushed_at).toISOString() : "";
      const createdAt = r.created_at ? new Date(r.created_at).toISOString() : "";
      return {
        id: r.id,
        name: r.name,
        owner: isDraft ? "" : "本機",
        title: r.title || r.name,
        status: r.status as BoardProject["status"],
        category: mapCat(r.category),
        host: r.host,
        path: r.path,
        apps: boardStrArr(r.apps),
        links: Array.isArray(r.links) ? r.links.map(linkRow) : [],
        summary: r.summary,
        cycles: boardDeriveCycles(r.raw as Record<string, unknown>, r.name, createdAt.slice(0, 10)),
        progress: r.progress,
        notes: r.notes,
        tags: boardStrArr(r.tags),
        updatedAt: isDraft ? createdAt.slice(0, 10) : r.updated_at,
        hasStatusFile: !isDraft,
        source: r.source as BoardProject["source"],
        url: "",
        lastActivity: "",
        staleDays,
        reactivated: false,
        lastPushedAt,
        // 「最近有動靜」＝內容日期與最後推送取較晚者。
        // pushed_at 是第一次出現的時間，不能拿來排最近更新（2026-09-21 修）。
        sortKey: tsOf(r.updated_at, lastPushedAt, createdAt),
      };
    });

    // 名稱合併，規則照 projects.js：
    //   1. 草稿與 GitHub 同名時**以 GitHub 為準**（草稿是還沒建 repo 前的占位，
    //      repo 建了就該讓位）——所以草稿只在沒有同名 GitHub 卡時才進。
    //   2. 本機推送同名一律覆蓋（推送最新）。
    // 第一版把草稿放在 GitHub 之後進 Map，同名時草稿反而蓋掉 GitHub，
    // 而看板上真有同名的一組，已修正。
    const byName = new Map<string, BoardProject>();
    for (const p of ghProjects) byName.set(p.name, p);
    for (const p of cardProjects.filter((c) => c.source === "draft")) {
      if (!byName.has(p.name)) byName.set(p.name, p);
    }
    for (const p of cardProjects.filter((c) => c.source === "pushed")) byName.set(p.name, p);

    const all = [...byName.values()];
    const rank = (s: string) => (s === "in-progress" ? 0 : s === "planned" ? 1 : 2);
    all.sort((a, b) => {
      const r = rank(a.status) - rank(b.status);
      if (r !== 0) return r;
      return b.sortKey - a.sortKey;
    });

    const syncedAt = gh.rows.length
      ? new Date(Math.max(...gh.rows.map((r) => new Date(r.synced_at).getTime())))
      : null;
    return { projects: all, githubSyncedAt: syncedAt, githubRepoCount: gh.rows.length };
  } catch (err) {
    console.warn(
      "[db] getBoardData failed, degrading to empty board:",
      err instanceof Error ? err.message : err
    );
    return markLoadFailed({ projects: [], githubSyncedAt: null, githubRepoCount: 0 });
  }
}
