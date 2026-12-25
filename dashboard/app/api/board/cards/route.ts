import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { getPool } from "@/lib/db";
import { BoardSaveError, lastCommitDate, saveCardEdit, saveGithubEdit } from "@/lib/board-write";
import { badUrlText, normalizeField, parseEdit, type EditField } from "@/lib/board-merge";
import { isGithubCard } from "@/lib/board-view";
import { isHttpUrl } from "@/lib/http-url";
import { taipeiDay } from "@/lib/range";
import { readJsonObject } from "@/lib/api-input";

export const dynamic = "force-dynamic";

/**
 * 看板卡片的寫入端（Phase 5 A3）。三種卡片的寫入位置不同，這是本檔的核心：
 *
 *   draft:*   純本地草稿      → board_cards
 *   push:*    本機推送的專案  → board_cards（不碰 GitHub，那是推送通道的地盤）
 *   owner/repo GitHub 專案    → **寫回該 repo 的 doc/status.json**，資料庫只是快取
 *
 * 第三種是關鍵：GitHub 卡的真相在 repo 裡，只改快取會在下次同步被蓋掉。
 * 編輯一律只動改過的欄位，其餘照最新內容保留；同一欄在別處也被改過時回 409，不寫。
 */

type Body = Record<string, unknown>;

/** 資料庫出錯時回看得懂的中文訊息，細節只留在伺服器紀錄裡。 */
function dbFailure(what: string, err: unknown) {
  console.error(`看板卡片${what}失敗`, err);
  return NextResponse.json(
    { error: `${what}失敗：資料庫暫時連不上或寫入出錯，請稍後再試。` },
    { status: 500 }
  );
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function slug(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "p"
  );
}

/** 新增卡片時，從請求整理出一份乾淨的卡片資料。 */
function normalize(body: Body) {
  const name = str(body.name);
  const field = (f: EditField) => normalizeField(f, body[f]);
  return {
    name,
    title: field("title") || name,
    status: field("status"),
    category: field("category"),
    host: field("host"),
    path: field("path"),
    summary: field("summary"),
    progress: field("progress"),
    notes: field("notes"),
    apps: field("apps"),
    links: field("links"),
    cycles: field("cycles"),
    tags: field("tags"),
    updatedAt: str(body.updatedAt) || taipeiDay(new Date()),
  };
}

/**
 * 編輯既有的卡片。只收「改過的欄位」與「使用者動手之前看到的值」，
 * 合併時才分得出哪些是使用者改的、哪些在別處被改過。
 */
async function saveEdit(id: string, body: Body) {
  const parsed = parseEdit(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const github = isGithubCard(id);
  let notice: string;
  try {
    notice = await (github ? saveGithubEdit : saveCardEdit)(id, parsed.edit);
  } catch (err) {
    if (err instanceof BoardSaveError) {
      return NextResponse.json(
        { error: err.message, ...(err.conflicts ? { conflicts: err.conflicts } : {}) },
        { status: err.status }
      );
    }
    return dbFailure("儲存", err);
  }
  const more = notice ? { notice } : {};
  if (github) return NextResponse.json({ ok: true, target: "github", ...more });
  return NextResponse.json({ ok: true, id, target: id.startsWith("push:") ? "pushed" : "draft", ...more });
}

/** POST：新增草稿（{ name, … }），或編輯任一種卡片（{ id, changes, base }）。 */
export async function POST(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  const parsed = await readJsonObject(request, "body 不是合法 JSON");
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body;
  const id = str(body.id);
  if (id) return saveEdit(id, body);

  const data = normalize(body);
  if (!data.name) return NextResponse.json({ error: "請填專案名稱" }, { status: 400 });
  const badLinks = (data.links as { label: string; url: string }[]).filter((l) => !isHttpUrl(l.url));
  if (badLinks.length) {
    return NextResponse.json({ error: badUrlText(badLinks.map((l) => l.label || l.url)) }, { status: 400 });
  }
  const cardId = `draft:d_${slug(data.name)}_${Date.now().toString(36)}`;
  const source = "draft";

  try {
    await getPool().query(
      `INSERT INTO costscale.board_cards
         (id, source, name, title, status, category, host, path, summary, progress, notes,
          apps, links, cycles, tags, updated_at, created_at, raw)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,now(),$17)`,
      [
        cardId,
        source,
        data.name,
        data.title,
        data.status,
        data.category,
        data.host,
        data.path,
        data.summary,
        data.progress,
        data.notes,
        JSON.stringify(data.apps),
        JSON.stringify(data.links),
        JSON.stringify(data.cycles),
        JSON.stringify(data.tags),
        data.updatedAt,
        JSON.stringify({ ...data, id: cardId, source }),
      ]
    );
  } catch (err) {
    return dbFailure("儲存", err);
  }
  return NextResponse.json({ ok: true, id: cardId, target: source });
}

/** DELETE：刪掉草稿或本機推送卡。GitHub 卡不給刪——那要去取消追蹤。 */
export async function DELETE(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  const parsed = await readJsonObject(request, "body 不是合法 JSON");
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body;
  const id = str(body.id);
  if (!id) return NextResponse.json({ error: "缺少 id" }, { status: 400 });
  if (!id.startsWith("draft:") && !id.startsWith("push:")) {
    return NextResponse.json(
      { error: "GitHub 專案不能從看板刪除，請到「看板設定」取消追蹤。" },
      { status: 400 }
    );
  }

  try {
    await getPool().query(`DELETE FROM costscale.board_cards WHERE id = $1`, [id]);
  } catch (err) {
    return dbFailure("刪除", err);
  }
  return NextResponse.json({ ok: true });
}

/**
 * PATCH：標記完成／退回設計中。
 *
 * GitHub 卡走 board_overrides（蓋在 status.json 之上），本機卡直接改 status。
 * 標記完成的結束日取**最後一次 commit 的日期**，不是按下的今天——
 * 那反映真正的停工時間，是 App Hub 刻意的設計。
 */
export async function PATCH(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  const parsed = await readJsonObject(request, "body 不是合法 JSON");
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body;
  const id = str(body.id);
  const action = str(body.action);
  if (!id) return NextResponse.json({ error: "缺少 id" }, { status: 400 });
  if (!["complete", "reopen"].includes(action)) {
    return NextResponse.json({ error: "action 只能是 complete 或 reopen" }, { status: 400 });
  }

  const client = getPool();
  const nextStatus = action === "complete" ? "done" : "in-progress";
  const gone = () => NextResponse.json({ error: "這張卡片已經被刪掉或不再追蹤，沒有移動。請重新整理這一頁。" }, { status: 404 });

  if (id.startsWith("draft:") || id.startsWith("push:")) {
    try {
      const { rows } = await client.query(
        `UPDATE costscale.board_cards SET status = $2 WHERE id = $1 RETURNING id`,
        [id, nextStatus]
      );
      if (!rows.length) return gone();
    } catch (err) {
      return dbFailure("更新狀態", err);
    }
    return NextResponse.json({ ok: true, status: nextStatus });
  }

  try {
    const { rows } = await client.query(`SELECT repo FROM costscale.board_github WHERE repo = $1`, [id]);
    if (!rows.length) return gone();
  } catch (err) {
    return dbFailure("更新狀態", err);
  }

  let endDate: string | null = null;
  if (action === "complete") {
    try {
      endDate = await lastCommitDate(id);
    } catch {
      endDate = null;
    }
  }
  try {
    await client.query(
      `INSERT INTO costscale.board_overrides (repo, status, end_date, raw)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (repo) DO UPDATE SET
         status=EXCLUDED.status, end_date=EXCLUDED.end_date, raw=EXCLUDED.raw, imported_at=now()`,
      [id, nextStatus, endDate, JSON.stringify({ status: nextStatus, endDate })]
    );
  } catch (err) {
    return dbFailure("更新狀態", err);
  }
  return NextResponse.json({ ok: true, status: nextStatus, endDate });
}
