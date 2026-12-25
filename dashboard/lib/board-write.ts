import { createHash } from "node:crypto";
import { getPool } from "@/lib/db";
import { taipeiDay } from "@/lib/range";
import {
  badUrlText,
  conflictText,
  dropFilledIn,
  editStatusText,
  FIELD_LABELS,
  hasBadChar,
  isListField,
  keptOnPush,
  newStatusFile,
  nextUpdatedAt,
  parseStatusText,
  planEdit,
  viewStatus,
  type CardEdit,
  type Conflict,
  type EditField,
  type EditPlan,
  type Fields,
  type ViewContext,
} from "@/lib/board-merge";

/**
 * Phase 5 A3：看板的寫入側與 GitHub 同步。
 *
 * 為什麼同步從 python 腳本搬進這裡：原本 `scripts/sync-board-github.py` 只能由
 * VPS 的 cron 跑，介面上的「重新整理」按不到它——而 App Hub 的重新整理是即時的，
 * 少了它就等於少一個功能。改成 TS 之後同一份實作同時服務按鈕與排程
 * （排程改打 POST /api/board/sync 帶 token），不維護兩份語意。
 *
 * 語意全部照搬 App Hub 的 functions/api/*.js，逐項對應寫在各函式的註解裡。
 */

const GH_API = "https://api.github.com";

function ghHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "costscale-board",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

/** 多帳號：GITHUB_TOKENS（逗號分隔）優先，否則單把 GITHUB_TOKEN。 */
export function githubTokens(): string[] {
  const multi = (process.env.GITHUB_TOKENS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (multi.length) return multi;
  const one = (process.env.GITHUB_TOKEN || "").trim();
  return one ? [one] : [];
}

type GhRepo = {
  full_name: string;
  name: string;
  description: string | null;
  html_url: string;
  created_at: string;
  pushed_at: string;
  owner: { login: string };
};

async function ghJson<T>(token: string, url: string): Promise<T | null> {
  const r = await fetch(url, { headers: ghHeaders(token), cache: "no-store" });
  if (!r.ok) return null;
  return (await r.json()) as T;
}

async function listRepos(token: string): Promise<GhRepo[]> {
  const out: GhRepo[] = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await ghJson<GhRepo[]>(
      token,
      `${GH_API}/user/repos?per_page=100&page=${page}&sort=updated&affiliation=owner`
    );
    if (!batch) break;
    out.push(...batch);
    if (batch.length < 100) break;
  }
  return out;
}

/** owner/repo → 能存取它的 token。設定頁與寫回都需要。 */
export async function resolveToken(owner: string): Promise<string | null> {
  for (const t of githubTokens()) {
    const u = await ghJson<{ login?: string }>(t, `${GH_API}/user`);
    if (u?.login && u.login.toLowerCase() === owner.toLowerCase()) return t;
  }
  return null;
}

type StatusFile =
  | { kind: "ok"; text: string; data: Record<string, unknown>; sha: string }
  | { kind: "missing" }
  /** 檔案在，但內容不是合法的 JSON 物件，或有資料庫存不進去的字元。 */
  | { kind: "broken"; why: string }
  /** 沒有讀到：連不上、權限不足、GitHub 出錯、檔案太大。 */
  | { kind: "unread"; why: string };

/** 讀最新的進度檔。「沒有這個檔」和「沒讀到」一定要分開，後者不可以當成空的去覆蓋。 */
async function readStatusFile(token: string, full: string): Promise<StatusFile> {
  let r: Response;
  let meta: { content?: unknown; encoding?: unknown; sha?: unknown };
  try {
    r = await fetch(`${GH_API}/repos/${full}/contents/doc/status.json`, { headers: ghHeaders(token), cache: "no-store" });
    if (r.status === 404) return { kind: "missing" };
    if (!r.ok) return { kind: "unread", why: `GitHub 回應 ${r.status}` };
    meta = await r.json();
  } catch {
    return { kind: "unread", why: "連不上 GitHub" };
  }
  // 超過 1 MB 的檔案 GitHub 不給內容（encoding 是 none）；是資料夾時回陣列，沒有 sha。
  if (typeof meta?.content !== "string" || typeof meta.sha !== "string" || (meta.encoding ?? "base64") !== "base64") {
    return { kind: "unread", why: "GitHub 沒有給檔案內容" };
  }
  const malformed = { kind: "broken", why: "格式壞了" } as const;
  try {
    const bytes = Buffer.from(meta.content, "base64");
    // 不是 UTF-8 就不要猜，猜錯再寫回去會整份變亂碼。
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const data = parseStatusText(text);
    if (!data) return malformed;
    if (hasBadChar(data)) return { kind: "broken", why: "裡面有看板存不下的特殊字元（例如 \\u0000）" };
    return { kind: "ok", text, data, sha: meta.sha };
  } catch {
    return malformed;
  }
}

/**
 * 最近一次「真正的程式碼開發」日期。
 * 略過看板自己寫 status.json 的 commit——不濾掉的話，每次備存推送都會把
 * 停滯天數歸零，停滯偵測就永遠不會亮。這是 App Hub 原本就有的規則。
 */
async function lastCodeActivity(token: string, full: string): Promise<string | null> {
  const arr = await ghJson<{ commit?: { message?: string; committer?: { date?: string }; author?: { date?: string } } }[]>(
    token,
    `${GH_API}/repos/${full}/commits?per_page=15`
  );
  if (!arr?.length) return null;
  const isBoardWrite = (msg?: string) => {
    const m = String(msg || "").toLowerCase();
    return m.includes("status.json") || m.includes("進度看板") || m.includes("app progress board");
  };
  for (const c of arr) {
    if (isBoardWrite(c.commit?.message)) continue;
    const d = c.commit?.committer?.date || c.commit?.author?.date;
    if (d) return d.slice(0, 10);
  }
  const last = arr[arr.length - 1].commit;
  const d = last?.committer?.date;
  return d ? d.slice(0, 10) : null;
}

export type SyncResult = { synced: number; tracked: number; missing: string[] };

/** 同步所有追蹤中的 repo 進 board_github。介面的「重新整理」與排程共用這一支。 */
export async function syncBoardGithub(): Promise<SyncResult> {
  const tokens = githubTokens();
  if (!tokens.length) throw new Error("伺服器未設定 GITHUB_TOKEN");

  const client = getPool();
  const { rows } = await client.query(`SELECT value FROM costscale.settings WHERE key = 'board_tracked'`);
  const tracked: string[] = rows[0] ? JSON.parse(rows[0].value) : [];
  if (!tracked.length) return { synced: 0, tracked: 0, missing: [] };

  // GitHub 的 owner/repo 路徑不分大小寫，但追蹤清單存的是使用者當初寫下的字面值。
  // 用字面值做 Map 比對，repo 改過大小寫（例如 My-App → my-app）就會被
  // 整個判成「找不到」而靜默漏掉。改用小寫當鍵，並把清單正規化成 GitHub 的正式名稱
  // 寫回設定——否則底下那道 DELETE 會立刻把剛寫進去的列再刪掉。
  const owned = new Map<string, { repo: GhRepo; token: string }>();
  for (const t of tokens) {
    for (const r of await listRepos(t)) {
      const k = r.full_name.toLowerCase();
      if (!owned.has(k)) owned.set(k, { repo: r, token: t });
    }
  }

  const canonical = tracked.map((f) => owned.get(f.toLowerCase())?.repo.full_name ?? f);
  const missing = tracked.filter((f) => !owned.has(f.toLowerCase()));
  if (canonical.some((c, i) => c !== tracked[i])) {
    // 同步要跑一段時間，這中間使用者可能改過追蹤清單；改過就不覆蓋，下次同步再整理。
    await client.query(`UPDATE costscale.settings SET value = $1 WHERE key = 'board_tracked' AND value = $2`, [
      JSON.stringify(canonical),
      rows[0].value,
    ]);
  }

  let synced = 0;
  for (const full of canonical.filter((f) => owned.has(f.toLowerCase()))) {
    const { repo, token } = owned.get(full.toLowerCase())!;
    const [file, act] = await Promise.all([readStatusFile(token, full), lastCodeActivity(token, full)]);
    // 這次沒讀到或內容壞掉，就留著上次的進度，不要把卡片清成空白。
    const known = file.kind === "ok" || file.kind === "missing";
    const saved = await client.query(
      `INSERT INTO costscale.board_github
         (repo, name, description, html_url, repo_created, repo_pushed, status_json, last_activity, synced_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())
       ON CONFLICT (repo) DO UPDATE SET
         name=EXCLUDED.name, description=EXCLUDED.description, html_url=EXCLUDED.html_url,
         repo_created=EXCLUDED.repo_created, repo_pushed=EXCLUDED.repo_pushed,
         status_json=CASE WHEN $9 THEN EXCLUDED.status_json ELSE costscale.board_github.status_json END,
         last_activity=COALESCE(EXCLUDED.last_activity, costscale.board_github.last_activity), synced_at=now()`,
      [
        full,
        repo.name,
        repo.description ?? "",
        repo.html_url ?? "",
        repo.created_at ? repo.created_at.slice(0, 10) : null,
        repo.pushed_at ?? null,
        file.kind === "ok" ? JSON.stringify(file.data) : null,
        act,
        known,
      ]
    ).then(
      () => true,
      (err: { code?: string }) => {
        // 22 開頭是「這一筆的內容存不進去」，只跳過這個專案；資料庫連不上之類的照樣往外丟。
        if (!String(err?.code ?? "").startsWith("22")) throw err;
        console.error(`同步看板時跳過 ${full}`, err);
        return false;
      }
    );
    if (saved && known) synced += 1;
  }

  // 取消追蹤的 repo 要從快取移除，否則看板會一直顯示已經不追的專案。
  await client.query(`DELETE FROM costscale.board_github WHERE NOT (repo = ANY($1))`, [canonical]);
  return { synced, tracked: tracked.length, missing };
}

/** 設定頁的 repo 清單（含目前是否追蹤）。 */
export async function listAllRepos(): Promise<{ full: string; name: string; tracked: boolean }[]> {
  const tokens = githubTokens();
  if (!tokens.length) return [];
  const client = getPool();
  const { rows } = await client.query(`SELECT value FROM costscale.settings WHERE key = 'board_tracked'`);
  const tracked = new Set<string>(rows[0] ? JSON.parse(rows[0].value) : []);
  const seen = new Map<string, GhRepo>();
  for (const t of tokens) {
    for (const r of await listRepos(t)) if (!seen.has(r.full_name)) seen.set(r.full_name, r);
  }
  return [...seen.values()]
    .map((r) => ({ full: r.full_name, name: r.name, tracked: tracked.has(r.full_name) }))
    .sort((a, b) => a.full.localeCompare(b.full));
}

/** 沒有儲存的原因。message 直接給使用者看；conflicts 有值時前端可以讓使用者決定用哪一邊。 */
export class BoardSaveError extends Error {
  status: number;
  conflicts?: Conflict[];
  constructor(status: number, message: string, conflicts?: Conflict[]) {
    super(message);
    this.status = status;
    this.conflicts = conflicts;
  }
}

type Row = Record<string, unknown>;
type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Row[] }>;

async function inTransaction<T>(work: (query: Query) => Promise<T>): Promise<T> {
  const conn = await getPool().connect();
  try {
    await conn.query("BEGIN");
    const out = await work((sql, params) => conn.query(sql, params));
    await conn.query("COMMIT");
    return out;
  } catch (err) {
    await conn.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

/** 分類對照表。看板顯示的是對照後的名稱，比對使用者看到的值時要用同一張表。 */
async function readCategoryMap(query: Query): Promise<Record<string, string>> {
  const { rows } = await query(`SELECT value FROM costscale.settings WHERE key = 'board_category_map'`);
  try {
    return rows[0] ? (JSON.parse(String(rows[0].value)) ?? {}) : {};
  } catch {
    return {};
  }
}

/**
 * 把看板上的修改寫回 GitHub 的 doc/status.json。
 *
 * 真相在 GitHub 上，資料庫只是快取，所以每次都先抓最新的檔，只換掉使用者改過的欄位。
 * 用 sha 確認中間沒有人動過；動過就重抓再合併一次，還是不行就不寫。
 * 回傳存好之後要讓使用者知道的事，沒有就是空字串。
 */
export async function saveGithubEdit(repo: string, edit: CardEdit): Promise<string> {
  const query: Query = (sql, params) => getPool().query(sql, params);
  const [found, moved, categoryMap] = await Promise.all([
    query(
      `SELECT name, description, status_json, to_char(repo_created,'YYYY-MM-DD') created,
              to_char(last_activity,'YYYY-MM-DD') last_activity
         FROM costscale.board_github WHERE repo = $1`,
      [repo]
    ),
    query(
      `SELECT status, to_char(end_date,'YYYY-MM-DD') end_date FROM costscale.board_overrides WHERE repo = $1`,
      [repo]
    ),
    readCategoryMap(query),
  ]);
  const row = found.rows[0];
  if (!row) throw new BoardSaveError(404, "這個專案已經不在看板上，沒有儲存。請重新整理這一頁。");
  const cached = (row.status_json ?? null) as Row | null;
  const override = moved.rows[0]
    ? { status: String(moved.rows[0].status), endDate: String(moved.rows[0].end_date ?? "") }
    : null;
  const ctx: ViewContext = {
    name: String(row.name),
    description: String(row.description ?? ""),
    created: String(row.created ?? ""),
    lastActivity: String(row.last_activity ?? ""),
    override,
    categoryMap,
  };

  const token = await resolveToken(repo.slice(0, repo.indexOf("/"))).catch(() => {
    throw new BoardSaveError(502, "連不上 GitHub，沒有儲存。請稍後再按一次「儲存」。");
  });
  if (!token) {
    throw new BoardSaveError(502, "沒有權杖可以存取這個 GitHub 專案，沒有儲存。請確認 .env 的 GITHUB_TOKEN 還有效，而且屬於這個專案的帳號。");
  }

  const updateCache = (data: Row | null) =>
    query(`UPDATE costscale.board_github SET status_json = $2 WHERE repo = $1`, [
      repo,
      data ? JSON.stringify(data) : null,
    ]);

  for (let attempt = 0; attempt < 2; attempt++) {
    const file = await readStatusFile(token, repo);
    if (file.kind === "unread") {
      throw new BoardSaveError(502, `讀不到 GitHub 上最新的進度檔（${file.why}），為了不蓋掉別處的內容，這次沒有儲存。請稍後再試。`);
    }
    if (file.kind === "broken") {
      throw new BoardSaveError(
        422,
        `GitHub 上的進度檔${file.why}，為了不蓋掉原本的內容，這次沒有儲存。請先到 ${repo} 把 doc/status.json 修好，再回來編輯。`
      );
    }
    if (file.kind === "missing") {
      // 沒有權限讀的專案，GitHub 也回 404。專案本身讀得到，才能確定是真的沒有這個檔。
      const readable = await ghJson(token, `${GH_API}/repos/${repo}`).catch(() => null);
      if (!readable) {
        throw new BoardSaveError(502, "讀不到這個 GitHub 專案，沒有儲存。請確認專案還在，而且 GITHUB_TOKEN 有讀寫它的權限。");
      }
      if (cached) {
        await updateCache(null).catch((err) => console.error("更新看板快取失敗", err));
        throw new BoardSaveError(409, "GitHub 上的進度檔已經被刪掉或搬走，這次沒有儲存。請先把你填的內容複製起來，重新整理這一頁再編輯。");
      }
    }

    const latest = file.kind === "ok" ? file.data : null;
    const view = viewStatus(latest, ctx);
    const plan = planEdit(edit, latest, view, override ? { value: cached?.status } : undefined);
    if (plan.conflicts.length) {
      // 快取一起換成最新的，使用者重新整理就看得到，再按一次儲存也才比得對。
      await updateCache(latest).catch((err) => console.error("更新看板快取失敗", err));
      throw new BoardSaveError(409, conflictText(plan.conflicts, "GitHub 上"), plan.conflicts);
    }

    rejectUnwritable(plan, `${repo} 的 doc/status.json`);
    const after = viewStatus(
      { ...latest, ...plan.apply },
      { ...ctx, override: override && plan.releaseEnd ? { ...override, endDate: "" } : override }
    );
    const { dropped, notes } = dropFilledIn(plan, view, after);

    // 使用者填的和最新內容一樣，沒有東西要寫。
    if (!Object.keys(plan.apply).length) {
      await updateCache(latest);
      rejectDropped(dropped);
      return "";
    }

    let text: string;
    if (file.kind === "ok") {
      text = editStatusText(file.text, plan.apply, plan.lists);
      // 卡片的「內容更新」日期靠 updatedAt。本來沒有這個欄位的檔不要自己加；內容沒變就不動日期。
      if (text !== file.text && Object.hasOwn(file.data, "updatedAt")) {
        text = editStatusText(text, { updatedAt: nextUpdatedAt(file.data.updatedAt) });
      }
    }
    else text = JSON.stringify(newStatusFile(ctx.name, view, plan.apply, taipeiDay(new Date())), null, 2) + "\n";
    const sha = file.kind === "ok" ? file.sha : null;
    if (file.kind !== "ok" || text !== file.text) {
      const result = await putStatusFile(token, repo, text, sha);
      if (result === "changed") continue;
    }

    // 檔案已經寫好。改過狀態（或第一次建立）之後以檔案為準，手動移動的紀錄要清掉；
    // 沒改狀態就留著，不然只改備註也會讓卡片跳回檔案裡的舊狀態。
    try {
      await inTransaction(async (q) => {
        if (file.kind === "missing" || "status" in plan.apply) {
          await q(`DELETE FROM costscale.board_overrides WHERE repo = $1`, [repo]);
        } else if ("cycles" in plan.apply && plan.releaseEnd && override) {
          await q(`UPDATE costscale.board_overrides SET end_date = NULL WHERE repo = $1`, [repo]);
        }
        await q(`UPDATE costscale.board_github SET status_json = $2 WHERE repo = $1`, [
          repo,
          JSON.stringify(parseStatusText(text)),
        ]);
      });
    } catch (err) {
      console.error("寫回 GitHub 之後更新看板失敗", err);
      throw new BoardSaveError(500, "已經寫進 GitHub，但看板沒有更新到。請稍後再按一次「儲存」。");
    }
    return [...dropped, ...notes].join("");
  }
  throw new BoardSaveError(
    409,
    "GitHub 上的進度檔正在被別的地方更新，試了兩次都沒寫進去，這次沒有儲存。請等一分鐘再按「儲存」，你填的內容都還在。"
  );
}

/** 不能寫的內容：連結的網址不對，或原本不是清單的欄位（寫下去會把看板顯示不出來的內容蓋掉）。 */
function rejectUnwritable(plan: EditPlan, place: string) {
  if (plan.badUrls.length) throw new BoardSaveError(400, badUrlText(plan.badUrls));
  if (!plan.unreadable.length) return;
  const names = plan.unreadable.map((f) => `「${FIELD_LABELS[f]}」`).join("、");
  throw new BoardSaveError(
    422,
    `${names}原本的內容不是清單，看板讀不懂，寫下去會蓋掉，這次沒有儲存。請先把${place}裡的這一欄改成清單，或把這一欄改回原樣再儲存其他欄位。`
  );
}

/** 只清了清不掉的欄位，等於什麼都沒存，要說清楚。 */
function rejectDropped(dropped: string[]) {
  if (dropped.length) throw new BoardSaveError(422, `這次沒有儲存。${dropped.join("")}`);
}

/** 寫入進度檔。sha 是 null 代表新建。回 "changed" 表示讀完之後檔案又被改過，要重抓。 */
async function putStatusFile(token: string, repo: string, text: string, sha: string | null): Promise<"ok" | "changed"> {
  let r: Response;
  try {
    r = await fetch(`${GH_API}/repos/${repo}/contents/doc/status.json`, {
      method: "PUT",
      headers: { ...ghHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify({
        // lastCodeActivity 靠這句認出看板自己的提交，改字要一起改那邊。
        message: "更新 doc/status.json（由進度看板編輯）",
        content: Buffer.from(text, "utf8").toString("base64"),
        ...(sha ? { sha } : {}),
      }),
    });
  } catch {
    throw new BoardSaveError(502, "寫入時和 GitHub 斷線，不確定有沒有寫進去。請再按一次「儲存」，已經寫進去的不會重複寫。");
  }
  if (r.ok) return "ok";
  // 新建時檔案已經被別處建好，GitHub 回的是 422。
  if (r.status === 409 || (r.status === 422 && !sha)) return "changed";
  if ([401, 403, 404].includes(r.status)) {
    throw new BoardSaveError(502, "GitHub 不讓寫入，沒有儲存。請確認 GITHUB_TOKEN 對這個專案有寫入權限，而且專案沒有封存。");
  }
  throw new BoardSaveError(502, `GitHub 寫入失敗（${r.status}），沒有儲存。請稍後再試。`);
}

/* ── 存在資料庫的卡片：手動建立的，以及電腦推送上來的 ── */

const COLUMNS = `name, title, status, category, host, path, summary, progress, notes, apps, links, cycles, tags`;

/** raw 裡記「上次推送的原始內容」的鍵。只有在看板上改過之後才會有。 */
const PUSHED_KEY = "_pushed";

/** 上次推送的內容；舊版編輯存的 raw 是整張表單（帶 id 與 source），那種就不知道了。 */
function lastPushed(id: string, raw: Row): Row | null {
  if (raw[PUSHED_KEY]) return raw[PUSHED_KEY] as Row;
  return raw.id === id ? null : raw;
}

/** 編輯資料庫裡的卡片：同樣只改動過的欄位，別處改過就不寫。回傳值和 saveGithubEdit 一樣。 */
export async function saveCardEdit(id: string, edit: CardEdit): Promise<string> {
  return inTransaction(async (query) => {
    const { rows } = await query(
      `SELECT ${COLUMNS}, source, raw, updated_at, created_at FROM costscale.board_cards WHERE id = $1 FOR UPDATE`,
      [id]
    );
    const row = rows[0];
    if (!row) throw new BoardSaveError(404, "這張卡片已經被刪掉，沒有儲存。請重新整理這一頁。");
    const raw = (row.raw ?? {}) as Row;
    // 看板上的週期是從 raw 算出來的，其他欄位看資料表的欄位。
    const latest = { ...raw, ...pick(row, COLUMNS.split(", ")), cycles: Array.isArray(raw.cycles) ? raw.cycles : [] };
    const categoryMap = await readCategoryMap(query);
    const show = (data: Row) => ({
      ...viewStatus(data, {
        name: String(row.name),
        description: "",
        created: row.created_at ? new Date(row.created_at as string).toISOString().slice(0, 10) : "",
        lastActivity: "",
        override: null,
        categoryMap,
      }),
      progress: data.progress,
    });
    const view = show(latest);
    const plan = planEdit(edit, latest, view);
    if (plan.conflicts.length) throw new BoardSaveError(409, conflictText(plan.conflicts, "看板上"), plan.conflicts);
    rejectUnwritable(plan, "這張卡片");
    const { dropped, notes } = dropFilledIn(plan, view, show({ ...latest, ...plan.apply }));
    const fields = Object.keys(plan.apply) as EditField[];
    if (!fields.length) {
      rejectDropped(dropped);
      return "";
    }

    const pushed = row.source === "pushed" ? lastPushed(id, raw) : null;
    const nextRaw = { ...raw, ...plan.apply, ...(pushed ? { [PUSHED_KEY]: pushed } : {}) };
    // 欄位名稱來自固定清單（parseEdit 檢查過），不是使用者輸入。
    await query(
      `UPDATE costscale.board_cards
          SET ${fields.map((f, i) => `${f} = $${i + 4}`).join(", ")}, updated_at = $2, raw = $3
        WHERE id = $1`,
      [id, nextUpdatedAt(row.updated_at), JSON.stringify(nextRaw), ...fields.map((f) => columnValue(f, plan.apply))]
    );
    return [...dropped, ...notes].join("");
  });
}

const pick = (row: Row, keys: string[]) => Object.fromEntries(keys.map((k) => [k, row[k]]));
const columnValue = (f: EditField, v: Fields) => (isListField(f) ? JSON.stringify(v[f]) : v[f]);

/** 分辨是不是同一個專案用的名稱：大小寫、空格與連字號的差異不算，其他字不同就是不同的專案。 */
const nameKey = (name: unknown) =>
  String(name ?? "").normalize("NFC").trim().toLowerCase().replace(/[\s-]+/g, "-");

/**
 * 這個專案的卡片編號。baseId 只留英數字，只有中文不同的名稱會撞在一起；
 * 已經被別的專案用掉時，後面加上名稱的檢查碼。原本就有的卡片編號不變。
 */
async function pushedCardId(query: Query, baseId: string, name: unknown): Promise<string> {
  // 兩個撞名的專案同時第一次推送時，要排隊決定。
  await query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [baseId]);
  const key = nameKey(name);
  const ownId = `${baseId}-${createHash("sha256").update(key).digest("hex").slice(0, 8)}`;
  const { rows } = await query(`SELECT id, name FROM costscale.board_cards WHERE id = ANY($1)`, [[baseId, ownId]]);
  if (rows.some((r) => r.id === ownId)) return ownId;
  const taken = rows.find((r) => r.id === baseId);
  return taken && taken.name && nameKey(taken.name) !== key ? ownId : baseId;
}

/**
 * 電腦推送上來的內容。toColumns 把推送的原始內容整理成欄位值。
 * 在看板上改過、而檔案沒有跟著變的欄位留著，不讓舊檔蓋回去。回傳實際用的卡片編號。
 */
export async function savePushedCard(baseId: string, pushed: Row, toColumns: (p: Row) => Row): Promise<string> {
  return inTransaction(async (query) => {
    const id = await pushedCardId(query, baseId, toColumns(pushed).name);
    const { rows } = await query(`SELECT ${COLUMNS}, raw FROM costscale.board_cards WHERE id = $1 FOR UPDATE`, [id]);
    const board = rows[0];
    const lastProject = board ? lastPushed(id, (board.raw ?? {}) as Row) : null;
    const last = lastProject && toColumns(lastProject);
    let project = pushed;
    let incoming = toColumns(pushed);
    // 推送沒帶備註，或備註是空的，當成備註沒有變，不拿來清掉看板上的。
    const notes = board && !incoming.notes ? last?.notes || board.notes : "";
    if (notes) {
      project = { ...pushed, notes };
      incoming = { ...incoming, notes };
    }
    const kept = board ? keptOnPush(board, last, incoming) : [];
    const values: Row = { ...incoming, ...pick(board ?? {}, kept) };
    const raw = kept.length ? { ...project, ...pick(values, kept), [PUSHED_KEY]: project } : project;
    // pushed_at 保留第一次的值（App Hub 同樣做法）＝「這張卡是什麼時候出現的」。
    // last_pushed_at 每次都更新＝「還有沒有人在推」。兩件事都要，不能只留一個：
    // 只有 pushed_at 的時候，看不出一張卡是還活著還是早就沒人推了——
    // 同一個專案改過名稱、留下兩張卡時，要靠這個分辨哪一張已經沒人推了。
    await query(
      `INSERT INTO costscale.board_cards
         (id, source, name, title, status, category, host, path, summary, progress, notes,
          apps, links, cycles, tags, updated_at, pushed_at, last_pushed_at, raw)
       VALUES ($1,'pushed',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now(),now(),$16)
       ON CONFLICT (id) DO UPDATE SET
         name=EXCLUDED.name, title=EXCLUDED.title, status=EXCLUDED.status,
         category=EXCLUDED.category, host=EXCLUDED.host, path=EXCLUDED.path,
         summary=EXCLUDED.summary, progress=EXCLUDED.progress, notes=EXCLUDED.notes,
         apps=EXCLUDED.apps, links=EXCLUDED.links, cycles=EXCLUDED.cycles, tags=EXCLUDED.tags,
         updated_at=EXCLUDED.updated_at,
         pushed_at=COALESCE(costscale.board_cards.pushed_at, EXCLUDED.pushed_at),
         last_pushed_at=now(),
         raw=EXCLUDED.raw`,
      [
        id,
        ...COLUMNS.split(", ").map((c) => (Array.isArray(values[c]) ? JSON.stringify(values[c]) : values[c])),
        values.updatedAt,
        JSON.stringify(raw),
      ]
    );
    return id;
  });
}

/** 最後一次 commit 日期，標記完成時當結束日用（不是按下的今天）。 */
export async function lastCommitDate(repoFull: string): Promise<string | null> {
  const owner = repoFull.slice(0, repoFull.indexOf("/"));
  const token = await resolveToken(owner);
  if (!token) return null;
  const arr = await ghJson<{ commit?: { committer?: { date?: string }; author?: { date?: string } } }[]>(
    token,
    `${GH_API}/repos/${repoFull}/commits?per_page=1`
  );
  const d = arr?.[0]?.commit?.committer?.date || arr?.[0]?.commit?.author?.date;
  return d ? d.slice(0, 10) : null;
}
