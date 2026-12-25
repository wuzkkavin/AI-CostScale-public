import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { listBudgets, createBudget, evaluateBudgets } from "@/lib/db";
import { isLoadFailed } from "@/lib/load-state";
import { monthRange } from "@/lib/format";
import { parseNumberInput, thresholdError } from "@/lib/subs-validate";
import { readJsonObject, parseId, parseIntInRange } from "@/lib/api-input";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  // ?evaluate=1 時附上本期花費與判定結果，供橫幅與告警腳本使用。
  // 任何一個來源讀不到都回 503：少算的花費看起來會像「還沒超標」。
  const range = monthRange(0);
  const budgets =
    request.nextUrl.searchParams.get("evaluate") === "1"
      ? await evaluateBudgets(new Date(range.from), new Date(range.to))
      : await listBudgets();
  if (isLoadFailed(budgets)) {
    return NextResponse.json({ error: "暫時讀不到預算或本月花費，請稍後再試" }, { status: 503 });
  }
  return NextResponse.json({ budgets });
}

export async function POST(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body as {
    scope?: string;
    appId?: number | string | null;
    label?: string;
    monthlyLimit?: number | string;
    warnPct?: number | string;
    criticalPct?: number | string;
    includeGcp?: boolean;
  };

  const scope = (body.scope ?? "").trim();
  if (scope !== "global" && scope !== "app") {
    return NextResponse.json({ error: "要看誰的花費，只能選「全部軟體合計」或「單一軟體」" }, { status: 400 });
  }

  const limit = parseNumberInput(body.monthlyLimit);
  if (limit === null || limit <= 0) {
    return NextResponse.json({ error: "每月預算必須大於 0" }, { status: 400 });
  }

  const warnPct = parseIntInRange(body.warnPct ?? 80, 1, 100);
  if (warnPct === null) {
    return NextResponse.json({ error: "第一次通知必須是 1 到 100 的整數" }, { status: 400 });
  }
  const criticalPct = parseIntInRange(body.criticalPct ?? 95, 1, 100);
  if (criticalPct === null) {
    return NextResponse.json({ error: "第二次通知必須是 1 到 100 的整數" }, { status: 400 });
  }
  const problem = thresholdError(warnPct, criticalPct);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  let appId: number | null = null;
  if (scope === "app") {
    appId = parseId(body.appId);
    if (appId === null) {
      return NextResponse.json({ error: "單一軟體的預算要先選一個軟體" }, { status: 400 });
    }
  }

  const created = await createBudget({
    scope,
    appId,
    label: body.label?.trim() || null,
    monthlyLimit: limit,
    warnPct,
    criticalPct,
    includeGcp: body.includeGcp ?? true,
  });
  if (!created) {
    // 唯一索引擋下重複設定時也會走到這裡，訊息要能指出真正原因。
    return NextResponse.json(
      { error: "沒有儲存。全部軟體合計的預算只能有一筆，每個軟體也只能有一筆；都沒有重複的話，請確認資料庫有在執行" },
      { status: 400 }
    );
  }
  if ("unread" in created) {
    return NextResponse.json({ budget: null, warning: "已儲存，但暫時讀不到最新清單，請重新整理" });
  }
  return NextResponse.json({ budget: created });
}
