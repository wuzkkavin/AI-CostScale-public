import { NextRequest, NextResponse } from "next/server";
import { savePushedCard } from "@/lib/board-write";
import { readJsonObject } from "@/lib/api-input";
import { tokenUnset } from "@/lib/secret-check";
import { safeTokenEqual } from "@/lib/token-compare";

export const dynamic = "force-dynamic";

/**
 * POST /api/board/push —— 本機推送通道（Phase 5 A4）。
 *
 * body 與 App Hub 的 /api/push 完全相容：{ token, project }，
 * 所以各電腦的 push-status.ps1 只要在設定檔多加一個目標就能雙推，
 * 不必改腳本邏輯。
 *
 * 驗證用獨立的 BOARD_PUSH_TOKEN，不是登入 session：
 * 推送來自各電腦的排程，沒有瀏覽器也沒有 Google 登入。
 * 未設定就回 503 停用——預設關比預設開安全（與 /api/hub/spend 同一原則）。
 */

function slug(name: string): string {
  return (
    String(name)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "p"
  );
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** 推送的內容整理成卡片欄位。 */
function toColumns(p: Record<string, unknown>) {
  const name = str(p.name);
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  return {
    name,
    title: str(p.title) || name,
    status: ["planned", "in-progress", "done"].includes(str(p.status)) ? str(p.status) : "in-progress",
    category: str(p.category),
    host: str(p.host),
    path: str(p.path),
    summary: str(p.summary),
    progress: str(p.progress),
    notes: str(p.notes),
    apps: list(p.apps),
    links: list(p.links),
    cycles: list(p.cycles),
    tags: list(p.tags),
    updatedAt: str(p.updatedAt),
  };
}

export async function POST(request: NextRequest) {
  const expected = process.env.BOARD_PUSH_TOKEN || "";
  if (tokenUnset(expected)) {
    return NextResponse.json({ error: "伺服器未設定 BOARD_PUSH_TOKEN（空值或仍是範本值），推送通道停用" }, { status: 503 });
  }

  const parsed = await readJsonObject(request, "body 不是合法 JSON");
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body;
  if (!safeTokenEqual(String(body.token || ""), expected)) {
    return NextResponse.json({ error: "推送金鑰錯誤" }, { status: 401 });
  }

  const p = (body.project || {}) as Record<string, unknown>;
  const name = str(p.name);
  if (!name) return NextResponse.json({ error: "project.name 為空" }, { status: 400 });

  let id: string;
  try {
    id = await savePushedCard(`push:${slug(name)}`, p, toColumns);
  } catch (err) {
    console.error("看板推送寫入失敗", err);
    return NextResponse.json({ error: "寫入失敗：資料庫暫時連不上或寫入出錯，請稍後再推一次。" }, { status: 500 });
  }

  return NextResponse.json({ ok: true, name, id });
}
