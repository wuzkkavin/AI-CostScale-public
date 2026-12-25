import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import {
  evaluateCreditPools,
  calibrateCreditPool,
  createCreditPool,
  setCreditPoolWarn,
  addCreditGrant,
  setCreditPoolEnabled,
} from "@/lib/db";
import { isLoadFailed } from "@/lib/load-state";
import { parseAmount } from "@/lib/channels-money";
import { readJsonObject, parseId, parseDay, requiredText } from "@/lib/api-input";
import { isHttpUrl } from "@/lib/http-url";

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireSession();
  if (guard) return guard;
  const pools = await evaluateCreditPools();
  if (isLoadFailed(pools)) return NextResponse.json({ error: "暫時讀不到贈金餘額，請稍後再試" }, { status: 503 });
  return NextResponse.json({ pools });
}

export async function POST(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body as { id?: number; action?: string; balance?: unknown; warn?: unknown; amount?: unknown; date?: string; note?: string; enabled?: unknown; label?: unknown; source?: unknown; consoleUrl?: unknown };

  if (body.action === "create") {
    const label = requiredText(body.label);
    const source = requiredText(body.source);
    const consoleUrl = requiredText(body.consoleUrl);
    const balance = parseAmount(body.balance);
    const warn = parseAmount(body.warn);
    if (!label || label.length > 80) return NextResponse.json({ error: "帳號名稱要填，最多 80 個字" }, { status: 400 });
    if (!source) return NextResponse.json({ error: "要選一個帳單來源" }, { status: 400 });
    if (balance === null) return NextResponse.json({ error: "餘額要填 0 以上的數字，不能空白" }, { status: 400 });
    if (warn === null) return NextResponse.json({ error: "警示線要填 0 以上的數字，不能空白" }, { status: 400 });
    if (consoleUrl && !isHttpUrl(consoleUrl)) {
      return NextResponse.json({ error: "控制台網址要用 https:// 開頭，或留空" }, { status: 400 });
    }
    const result = await createCreditPool({ label, billingSource: source, consoleUrl, balanceTwd: balance, warnBelowTwd: warn });
    if (result === "taken") {
      return NextResponse.json({ error: "這份帳單已經登記過贈金帳號。要改餘額，請按那一列的「校正」" }, { status: 409 });
    }
    if (result === "no-source") {
      return NextResponse.json({ error: "找不到這份帳單，請重新整理再選一次" }, { status: 400 });
    }
    return result === "ok"
      ? NextResponse.json({ ok: true })
      : NextResponse.json({ error: "沒有存進去，請稍後再按一次" }, { status: 503 });
  }
  const id = parseId(body.id);
  if (id === null) {
    return NextResponse.json({ error: "缺少贈金帳號編號（id）" }, { status: 400 });
  }

  if (body.action === "calibrate") {
    const balance = parseAmount(body.balance);
    if (balance === null) {
      return NextResponse.json({ error: "餘額要填 0 以上的數字，不能空白" }, { status: 400 });
    }
    const ok = await calibrateCreditPool(id, balance);
    return ok ? NextResponse.json({ ok }) : NextResponse.json({ error: "寫入失敗" }, { status: 500 });
  }

  if (body.action === "warn") {
    const warn = parseAmount(body.warn);
    if (warn === null) {
      return NextResponse.json({ error: "警示線要填 0 以上的數字，不能空白" }, { status: 400 });
    }
    const ok = await setCreditPoolWarn(id, warn);
    return ok ? NextResponse.json({ ok }) : NextResponse.json({ error: "寫入失敗" }, { status: 500 });
  }

  if (body.action === "grant") {
    const amount = parseAmount(body.amount);
    const date = String(body.date ?? "").trim();
    if (amount === null || amount <= 0) {
      return NextResponse.json({ error: "金額要大於 0" }, { status: 400 });
    }
    if (!parseDay(date)) {
      return NextResponse.json({ error: "贈金日期（date）要是 YYYY-MM-DD 格式的有效日期" }, { status: 400 });
    }
    const ok = await addCreditGrant(id, date, amount, body.note?.trim() || undefined);
    return ok ? NextResponse.json({ ok }) : NextResponse.json({ error: "寫入失敗" }, { status: 500 });
  }

  if (body.action === "enable") {
    if (typeof body.enabled !== "boolean") {
      return NextResponse.json({ error: "enabled 要是 true 或 false" }, { status: 400 });
    }
    const ok = await setCreditPoolEnabled(id, body.enabled);
    return ok ? NextResponse.json({ ok }) : NextResponse.json({ error: "寫入失敗" }, { status: 500 });
  }

  return NextResponse.json({ error: "action 只能是 create、calibrate、warn、grant、enable" }, { status: 400 });
}
