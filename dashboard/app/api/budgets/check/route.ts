import { NextRequest, NextResponse } from "next/server";
import { safeTokenEqual } from "@/lib/token-compare";
import {
  evaluateBudgets,
  recordAlert,
  markAlertEmailed,
  evaluateCreditPools,
  claimCreditPoolAlert,
  markCreditPoolAlerted,
  evaluateSpikes,
  recordSpike,
  markSpikeEmailed,
  updateSetting,
} from "@/lib/db";
import { monthRange, formatUsd } from "@/lib/format";
import { taipeiDay } from "@/lib/range";
import { isLoadFailed } from "@/lib/load-state";
import { sendMail, mailConfigured, alertRecipients } from "@/lib/mail";
import { tokenUnset } from "@/lib/secret-check";
import { dashboardUrl } from "@/lib/public-urls";
import { dashboardFooter } from "@/lib/subs-text";
import { CHECKED_AT_KEY } from "@/lib/budget-view";

export const dynamic = "force-dynamic";

/**
 * 預算檢查。由 VPS 上的 cron 定時呼叫，不走 Google 登入——
 * 那是給瀏覽器用的，cron 沒有 session。改用固定 token。
 *
 * 沒設定 ALERT_CRON_TOKEN 時一律拒絕，不要因為「還沒設定」就變成公開端點。
 */
function authorize(request: NextRequest): NextResponse | null {
  const expected = process.env.ALERT_CRON_TOKEN;
  if (tokenUnset(expected) || !expected) {
    return NextResponse.json(
      { error: "伺服器未設定 ALERT_CRON_TOKEN（空值或仍是範本值），端點停用中" },
      { status: 503 }
    );
  }
  const auth = request.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!safeTokenEqual(token, expected)) {
    return NextResponse.json({ error: "token 不正確" }, { status: 401 });
  }
  return null;
}

/**
 * 寄信並記下結果。呼叫前要先占位，這裡寄成功才記為已通知，失敗就釋放，下一輪再寄。
 * problem 有值代表要列進 failures。沒設定寄信不算失敗：紀錄照寫，儀表板上看得到。
 */
async function deliver(subject: string, lines: string[], mark: (error?: string) => Promise<boolean>) {
  const result = await sendMail(subject, lines.join("\n"));
  const error = result.ok ? undefined : result.error;
  // 信已經寄出，卻只因為紀錄一時寫不進去而重寄，不划算，所以多試兩次。
  let marked = await mark(error);
  for (let i = 0; !marked && i < 2; i++) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    marked = await mark(error);
  }
  let problem: string | null = null;
  if (error !== undefined && mailReady()) {
    problem = `通知信沒有寄出去，${marked ? "下次檢查會再寄" : "也沒有記下結果，6 小時後才會再寄"}：${error}`;
  } else if (error === undefined && !marked) {
    problem = "通知信已經寄出，但沒有記下來，6 小時後會再收到一封同樣的信";
  }
  return { emailed: result.ok, emailError: error, problem };
}

const mailReady = () => mailConfigured() && alertRecipients().length > 0;

/**
 * 有資料讀不到時，受影響的項目這次不判斷：不寄信、不寫告警紀錄，下一輪再檢查。
 * 例外是光靠讀得到的花費就已達門檻的預算：實際只會更高，照常通知並註明。
 * 讀不到不等於 0，也不等於門檻是預設值。其他項目照常檢查。
 * 仍回 200，讀不到的來源列在 failures 與 unread，由 scripts/check-budgets.sh 寫進紀錄並以非 0 結束。
 */
export async function POST(request: NextRequest) {
  const guard = authorize(request);
  if (guard) return guard;

  const dryRun = request.nextUrl.searchParams.get("dry") === "1";
  const range = monthRange(0);
  // 台北月初是前一天 16:00Z，直接切 ISO 字串會標成上個月（2026-09-12 改台北月份時一起修）
  const period = taipeiDay(new Date(range.from)).slice(0, 8) + "01";
  const statuses = await evaluateBudgets(new Date(range.from), new Date(range.to));

  const enabled = statuses.filter((s) => s.enabled);
  const checked = enabled.filter((s) => !s.uncertain);
  const hits = checked.filter((s) => s.level !== "ok");

  const fired: Array<{
    budgetId: number;
    name: string;
    level: string;
    pct: number;
    emailed: boolean;
    emailError?: string;
  }> = [];
  // 寫入失敗要浮上來，不能跟「本月已發過」混為一談。
  // budgetId 是 null 代表某個資料來源讀不到，不是單一預算的問題。
  const failures: Array<{ budgetId: number | null; name: string; error: string }> = [];
  const unread: string[] = [];
  const reportUnread = (source: string, effect: string) => {
    unread.push(source);
    failures.push({ budgetId: null, name: `讀不到：${source}`, error: effect });
  };
  const nameOf = (s: (typeof statuses)[number]) =>
    s.label ?? (s.scope === "global" ? "全部軟體合計" : (s.app_name ?? `#${s.id}`));

  if (isLoadFailed(statuses) && statuses.length === 0) reportUnread("預算清單", "這次沒有檢查任何預算");
  for (const source of new Set(enabled.flatMap((s) => s.unread ?? []))) {
    const affected = enabled.filter((s) => s.unread?.includes(source));
    const skipped = affected.filter((s) => s.uncertain).map(nameOf);
    const partial = affected.filter((s) => s.atLeast).map(nameOf);
    const effects = [
      skipped.length ? `這次沒有檢查這些預算：${skipped.join("、")}` : null,
      partial.length ? `這些預算光靠讀得到的花費就已達門檻，照常通知：${partial.join("、")}` : null,
    ].filter(Boolean);
    reportUnread(source, effects.join("；") || "不影響這次的預算判斷");
  }

  for (const s of hits) {
    const name = nameOf(s);
    if (dryRun) {
      fired.push({ budgetId: s.id, name, level: s.level, pct: s.pct, emailed: false });
      continue;
    }

    const recorded = await recordAlert({
      budgetId: s.id,
      period,
      level: s.level as "warn" | "critical" | "over",
      spend: s.spend,
      limit: s.monthly_limit,
      pct: s.pct,
      retry: mailReady(),
    });
    if (recorded.status === "error") {
      failures.push({ budgetId: s.id, name, error: recorded.message });
      continue;
    }
    // duplicate 代表本月這個等級已經通知過，或另一次檢查正在寄，不重複寄信。
    if (recorded.status === "duplicate") continue;
    const alertId = recorded.id;

    const atLeast = s.atLeast ? "至少" : "";
    const subject =
      s.level === "over"
        ? `[CostScale] ${name} 已超出本月預算`
        : s.level === "critical"
          ? `[CostScale] ${name} 已用掉${atLeast} ${s.pct.toFixed(0)}% 的本月預算，快用完了`
          : `[CostScale] ${name} 已用掉${atLeast} ${s.pct.toFixed(0)}% 的本月預算`;

    // 自己取了名稱的預算，括號補上算的是誰；沒取名稱時名稱就是它，不重複寫。
    const whose = s.scope === "global" ? "全部軟體合計" : (s.app_name ?? name);
    const lines = [
      `預算：${whose === name ? name : `${name}（${whose}）`}`,
      `月份：${period.slice(0, 7)}`,
      `每月預算：US$${formatUsd(s.monthly_limit)}`,
      `已花費：${atLeast && `${atLeast} `}US$${formatUsd(s.spend)}，是每月預算的 ${s.pct.toFixed(1)}%`,
      ...(s.atLeast ? [`有部分花費讀不到，實際只會更高（讀不到的是：${s.unread?.join("、")}）。`] : []),
      `通知設定：到 ${s.warn_pct}% 第一次通知，到 ${s.critical_pct}% 第二次通知，到 100% 再通知一次`,
      "",
      "這封信只是通知，預算不會擋下軟體。",
      "",
      "接下來可以這樣做：",
      "1. 看錢花在哪：到「用量明細」頁，看是哪個軟體、哪個模型花的。",
      "2. 不想再花：到「軟體」頁按那個軟體的「詳細」，設「每月硬上限」，到了就會擋下。",
      "3. 這個金額本來就不夠用：到「預算告警」頁按這筆預算的「編輯」，把「每月預算」改高。",
      "",
      "這次的花費怎麼算的：",
      `經本系統轉送的：US$${formatUsd(s.spendGateway)}`,
      ...(s.gcpAttributable
        ? [`直接呼叫 Google 雲端的（估算）：${s.unread ? "這次讀不到" : `US$${formatUsd(s.spendGcp)}`}`]
        : []),
      s.scope === "app"
        ? "單一軟體的預算只算經本系統轉送的。直接呼叫 Google 雲端的，分不出是哪個軟體用的，所以沒有算進來。"
        : s.atLeast
          ? "這筆預算平常是兩項相加，這次有一項讀不到，所以只算了經本系統轉送的。"
          : s.include_gcp
            ? "這筆預算是兩項相加。"
            : "這筆預算只算經本系統轉送的，沒有把直接呼叫 Google 雲端的加進來。",
      ...dashboardFooter(dashboardUrl(), "/budgets"),
    ];

    const { problem, ...sent } = await deliver(subject, lines, (error) => markAlertEmailed(alertId, error));
    if (problem) failures.push({ budgetId: s.id, name, error: problem });
    fired.push({ budgetId: s.id, name, level: s.level, pct: s.pct, ...sent });
  }

  // GCP 贈金餘額（2026-10-08）。掛在同一支 cron 上，不另開排程——
  // 多一條排程就多一個「它其實沒在跑」而沒人發現的地方。
  // 一次跌破只寄一封：寄成功之後就不再寄，校正或補記贈金時才會清掉。
  const credits = await evaluateCreditPools();
  if (isLoadFailed(credits)) reportUnread("贈金帳號或雲端帳單", "這次沒有檢查贈金餘額");
  const creditFired: Array<{ poolId: number; label: string; estimateTwd: number; emailed: boolean; emailError?: string }> = [];
  for (const c of credits) {
    // 上次沒有寄成功的（alertError 有值），寄信能用時再寄一次。
    if (!c.enabled || (c.alertedAt && !(c.alertError && mailReady()))) continue;
    if (c.level !== "low" && c.level !== "empty") continue;
    const est = c.estimateTwd as number;
    if (dryRun) {
      creditFired.push({ poolId: c.id, label: c.label, estimateTwd: est, emailed: false });
      continue;
    }
    const claim = await claimCreditPoolAlert(c.id, mailReady());
    if (claim.error !== null) failures.push({ budgetId: null, name: `贈金：${c.label}`, error: claim.error });
    if (!claim.claimed) continue;
    const subject =
      c.level === "empty"
        ? `[CostScale] ${c.label} 的 GCP 贈金預估已用完，請馬上核對`
        : `[CostScale] ${c.label} 的 GCP 贈金只剩約 NT$${est.toFixed(0)}，該換帳號了`;
    const lines = [
      `帳號：${c.label}`,
      `預估剩餘：${est < 0 ? `已用完，超出 NT$${(-est).toFixed(2)}` : `NT$${est.toFixed(2)}`}（警示線 NT$${c.warnBelowTwd.toFixed(0)}）`,
      `怎麼算的：${c.anchorDay} 核對時有 NT$${c.anchorBalanceTwd.toFixed(2)}` +
        (c.grantsTwd > 0 ? `，之後補記贈金 NT$${c.grantsTwd.toFixed(2)}` : "") +
        `，之後用掉 NT$${(c.usedTwd ?? 0).toFixed(2)}`,
      `帳單資料只到：${c.dataThrough ?? "未知"}` +
        (c.dailyBurnTwd ? `，最近每天約用 NT$${c.dailyBurnTwd.toFixed(0)}` : ""),
      "",
      "贈金用完之後，超出的部分會從你綁的信用卡扣。",
      "這是預估值，而且只會偏低：Google 新發的贈金如果沒有補記，就沒有算進來。",
      "",
      "接下來這樣做：",
      `1. 先看實際還剩多少：${c.consoleUrl ? "打開 Google Cloud 控制台的「抵免額」頁" : "到 Google Cloud 控制台的「帳單」，打開「抵免額」頁"}，把狀態是「可使用」的剩餘金額加起來。`,
      ...(c.consoleUrl ? [c.consoleUrl] : []),
      "2. 實際還很多：到「用量明細」的「GCP 帳單」頁，在這個帳號按「校正」，填入剛才的金額。",
      "3. 真的快用完：照「說明」頁的「把 Vertex 換到另一個帳號付費」換帳號。",
      ...dashboardFooter(dashboardUrl(), "/usage/billing"),
    ];
    const { problem, ...sent } = await deliver(subject, lines, (error) => markCreditPoolAlerted(c.id, error));
    if (problem) failures.push({ budgetId: null, name: `贈金：${c.label}`, error: problem });
    creditFired.push({ poolId: c.id, label: c.label, estimateTwd: est, ...sent });
  }

  // 單日花費暴增（2026-10-21）。同一支 cron，理由同上。一個軟體一天最多一封。
  // 只看今天：當天每一輪都寄失敗、又過了午夜的，隔天不補寄。這封信是要人當下去止血，
  // 過了一天才到只會讓人誤以為今天又暴增；今天還在暴增的話，今天會另外算一筆照寄。
  // 當天有沒有寄成功留在 spike_alerts.email_error，每一次失敗也會列進 failures。
  const spikes = await evaluateSpikes();
  const spikesUnread = isLoadFailed(spikes);
  // 查詢本身成功（error 是 null）卻標成失敗，代表讀不到的是門檻，算出來的結果用的是預設值。
  const spikeSettingsUnread = spikesUnread && spikes.error === null;
  if (spikesUnread) {
    reportUnread(spikeSettingsUnread ? "單日暴增的門檻設定" : "各軟體的每日花費", "這次沒有檢查單日暴增");
  }
  const spikeRows = spikesUnread ? [] : spikes.rows;
  const spikeFired: Array<{ appId: number; name: string; todayUsd: number; baselineUsd: number; emailed: boolean; emailError?: string }> = [];
  for (const r of spikeRows) {
    if (!r.spiking) continue;
    if (dryRun) {
      if (r.alerted) continue;
      spikeFired.push({ appId: r.appId, name: r.name, todayUsd: r.todayUsd, baselineUsd: r.baselineUsd, emailed: false });
      continue;
    }
    const recorded = await recordSpike({
      appId: r.appId,
      day: spikes.day,
      spendUsd: r.todayUsd,
      baselineUsd: r.baselineUsd,
      multiplier: spikes.multiplier,
      retry: mailReady(),
    });
    if (recorded.status === "error") {
      failures.push({ budgetId: -r.appId, name: `暴增：${r.name}`, error: recorded.message });
      continue;
    }
    if (recorded.status === "duplicate") continue;
    const times = r.ratio !== null ? `${r.ratio.toFixed(1)} 倍` : "前 7 天幾乎沒花錢";
    const subject = `[CostScale] ${r.name} 今天花費暴增（平常的 ${times}）`;
    const lines = [
      `軟體：${r.name}`,
      `今天（${spikes.day}，台北時間）到目前為止：US$${formatUsd(r.todayUsd)}`,
      `前 7 天每日平均：US$${formatUsd(r.baselineUsd)}`,
      `門檻：平均的 ${spikes.multiplier} 倍，且至少 US$${formatUsd(spikes.minUsd)}`,
      "",
      "常見原因：程式出錯一直重試、換到更貴的模型、真的來了一大批工作。",
      "這封信只是通知，不會擋下軟體。",
      "",
      "接下來可以這樣做：",
      "1. 找原因：到「用量明細」頁，看這個軟體今天用了哪個模型、用了幾次。",
      "2. 要立刻停下來：到「軟體」頁按這個軟體的「詳細」，設「每月硬上限」，到了就會擋下。",
      "3. 這是正常的用量：不用處理。常常收到的話，到「預算告警」頁的「單日暴增」按「調整門檻」。",
      "",
      "今天不會再為這個軟體寄第二封。",
      ...dashboardFooter(dashboardUrl(), "/apps"),
    ];
    const { problem, ...sent } = await deliver(subject, lines, (error) => markSpikeEmailed(recorded.id, error));
    if (problem) failures.push({ budgetId: -r.appId, name: `暴增：${r.name}`, error: problem });
    spikeFired.push({ appId: r.appId, name: r.name, todayUsd: r.todayUsd, baselineUsd: r.baselineUsd, ...sent });
  }

  // 「預算告警」頁靠它看出主機的定時工作還有沒有在跑。寫不進去不影響這次的檢查。
  if (!dryRun) await updateSetting(CHECKED_AT_KEY, new Date().toISOString());

  return NextResponse.json({
    period: period.slice(0, 7),
    dryRun,
    checked: checked.length,
    hits: hits.length,
    newlyFired: fired.length,
    failed: failures.length,
    mail: { configured: mailConfigured(), recipients: alertRecipients().length },
    fired,
    failures,
    unread,
    credits: credits.map((c) => ({
      id: c.id,
      label: c.label,
      level: c.level,
      estimateTwd: c.estimateTwd,
      warnBelowTwd: c.warnBelowTwd,
      alertedAt: c.alertedAt,
    })),
    creditFired,
    spikes: {
      day: spikes.day,
      multiplier: spikeSettingsUnread ? null : spikes.multiplier,
      minUsd: spikeSettingsUnread ? null : spikes.minUsd,
      error: spikeSettingsUnread ? "讀不到單日暴增的門檻設定" : spikes.error,
      spiking: spikeRows.filter((r) => r.spiking).map((r) => ({ name: r.name, todayUsd: r.todayUsd, baselineUsd: r.baselineUsd, alerted: r.alerted })),
    },
    spikeFired,
  });
}
