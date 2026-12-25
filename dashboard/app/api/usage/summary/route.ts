import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { getUsageSummary } from "@/lib/db";
import { monthRange } from "@/lib/format";
import { isLoadFailed } from "@/lib/load-state";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  const { searchParams } = request.nextUrl;
  const fromParam = searchParams.get("from");
  const toParam = searchParams.get("to");

  const range = fromParam && toParam ? { from: fromParam, to: toParam } : monthRange(0);
  const summary = await getUsageSummary(new Date(range.from), new Date(range.to));

  if (isLoadFailed(summary)) {
    return NextResponse.json({ error: "暫時讀不到資料，請稍後再試" }, { status: 503 });
  }

  return NextResponse.json({ from: range.from, to: range.to, summary });
}
