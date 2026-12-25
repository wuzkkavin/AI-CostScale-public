/**
 * 待處理事項：把各來源的現況整理成一份清單（純函式，不查資料庫）。
 * 取資料在 lib/todo-data.ts，畫面在 components/TodoPanel.tsx。
 */
import { KEY_GAP_TEXT, type KeyGap } from "./apps-view";
import type { CheckState } from "./budget-view";
import { formatTaipei } from "./format";
import type { FixStep, SecurityWarning, SecurityWarningId } from "./security-warnings";

export type TodoLevel = "security" | "over" | "critical" | "warn";

/** 「知道了」的紀錄方式。規則見 shouldShow。 */
export type TodoDismiss = { key: string; period: string; id: string; rank: number; hint: string };

export type TodoItem = {
  id: string;
  level: TodoLevel;
  tag: string;
  text: string;
  action: { href: string; label: string } | null;
  howto: {
    label: string;
    lead: string | null;
    steps: (string | FixStep)[];
    ordered: boolean;
    /** 說明頁的完整步驟。 */
    more?: { href: string; label: string };
  } | null;
  /** null 代表不能關（安全類）。 */
  dismiss: TodoDismiss | null;
};

export type TodoSources = {
  /** 本月起點，換月時收起過的提醒會再出現。 */
  period: string;
  security: SecurityWarning[];
  budgets: {
    id: number;
    label: string | null;
    scope: "global" | "app";
    app_name: string | null;
    enabled: boolean;
    level: "ok" | "warn" | "critical" | "over";
    pct: number;
    spend: number;
    monthly_limit: number;
  }[];
  spikes: { day: string; rows: { appId: number; name: string; todayUsd: number; ratio: number | null; spiking: boolean }[] };
  reminders: { kind: string; name: string; href: "/apps" | "/subscriptions"; days: number; detail: string }[];
  credits: {
    id: number;
    label: string;
    enabled: boolean;
    level: string;
    estimateTwd: number | null;
    warnBelowTwd: number;
    dataThrough: string | null;
    anchorDay: string;
    grantsTwd: number;
  }[];
  models: { modelName: string; backendModel: string; expires: string; expiresFrom: string; days: number }[];
  /** 閘道上的金鑰跟設定對不上的軟體。 */
  keyGaps: { appId: number; name: string; gaps: KeyGap[] }[];
  /** 主機的定時檢查有沒有在跑。 */
  check: CheckState;
  /** 最近 30 天各模型名稱的呼叫次數；讀不到是 null。 */
  modelCalls: Record<string, number> | null;
  /** 今天的台北日期 YYYY-MM-DD。 */
  today: string;
};

// 前兩個鍵沿用舊橫幅的名稱與格式，已經按過「知道了」的不會又冒出來。
const KEY = {
  budget: "costscale.dismiss.budget",
  spike: "costscale.dismiss.spike",
  reminder: "costscale.dismiss.reminder",
  credit: "costscale.dismiss.credit",
  model: "costscale.dismiss.model",
  key: "costscale.dismiss.key",
  check: "costscale.dismiss.check",
} as const;

const LEVEL_ORDER: Record<TodoLevel, number> = { security: 0, over: 1, critical: 2, warn: 3 };

const SECURITY_LINE: Record<SecurityWarningId, string> = {
  "auth-disabled": "連得到這個網址的人不用登入，就能看花費、發金鑰。",
  "master-key-template": "知道這個公開預設值的人，能自己發金鑰、看全部紀錄。",
  "db-password-template": "這台主機上的任何程式，都能用預設密碼登入資料庫。",
};

function usd(value: number): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function twd(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** 越接近、越過期，數字越大：收起後變得更急才會再出現。 */
function dueRank(days: number): number {
  return days < 0 ? 3 : days === 0 ? 2 : 1;
}

function dueText(days: number, passed: string): string {
  return days < 0 ? `${passed} ${-days} 天` : days === 0 ? "就是今天" : `剩 ${days} 天`;
}

export function buildTodos(src: TodoSources): TodoItem[] {
  const { period } = src;
  const out: TodoItem[] = [];

  for (const w of src.security) {
    out.push({
      id: `security:${w.id}`,
      level: "security",
      tag: w.tag,
      text: SECURITY_LINE[w.id] ?? w.summary,
      action: null,
      howto: { label: "怎麼修", lead: w.summary, steps: w.fix, ordered: true, more: { href: w.help, label: "看說明頁的完整步驟" } },
      dismiss: null,
    });
  }

  const BUDGET = { over: ["超標", 3], critical: ["快用完", 2], warn: ["接近上限", 1] } as const;
  for (const b of src.budgets) {
    if (!b.enabled || b.level === "ok") continue;
    const [tag, rank] = BUDGET[b.level];
    const name = b.label ?? (b.scope === "global" ? "全部軟體合計" : (b.app_name ?? "（軟體已刪除）"));
    out.push({
      id: `budget:${b.id}`,
      level: b.level,
      tag: `預算${tag}`,
      text: `「${name}」本月用了 ${b.pct.toFixed(0)}%（US$${usd(b.spend)} / US$${usd(b.monthly_limit)}）`,
      action: { href: "/budgets", label: "看預算" },
      howto: null,
      dismiss: {
        key: KEY.budget,
        period,
        id: String(b.id),
        rank,
        hint: "收起這則提醒。這筆預算變得更嚴重（接近上限、快用完、超標），或換月時會再出現。",
      },
    });
  }

  for (const r of src.spikes.rows) {
    if (!r.spiking) continue;
    out.push({
      id: `spike:${r.appId}`,
      level: "critical",
      tag: "花費暴增",
      text:
        r.ratio !== null
          ? `「${r.name}」今天 US$${usd(r.todayUsd)}，是平常的 ${r.ratio.toFixed(1)} 倍`
          : `「${r.name}」今天 US$${usd(r.todayUsd)}，前 7 天幾乎沒花錢`,
      action: { href: "/budgets#spike", label: "看明細" },
      howto: null,
      dismiss: {
        key: KEY.spike,
        period: src.spikes.day,
        id: String(r.appId),
        rank: 1,
        hint: "收起今天這則提醒。明天還在暴增，或別的軟體暴增時會再出現。",
      },
    });
  }

  for (const a of src.keyGaps) {
    if (a.gaps.length === 0) continue;
    const texts = a.gaps.map((g) => KEY_GAP_TEXT[g]);
    out.push({
      id: `key:${a.appId}`,
      level: "critical",
      tag: "金鑰設定不一致",
      text: `「${a.name}」${texts.map((t) => t.what).join("")}`,
      action: { href: "/apps", label: "前往軟體" },
      howto: {
        label: "怎麼修",
        lead: "剛剛才改過設定的話，先等一分鐘再重新整理。還在的話，照下面做。",
        steps: [`到「軟體」頁，按「${a.name}」的「詳細」。`, ...texts.map((t) => t.fix)],
        ordered: true,
      },
      dismiss: {
        key: KEY.key,
        period,
        id: `${a.appId}:${a.gaps.join("+")}`,
        rank: 1,
        hint: "收起這則提醒。出現別的不一致，或換月時會再出現。",
      },
    });
  }

  if (src.check.kind === "stopped") {
    out.push({
      id: "check",
      level: "critical",
      tag: "自動檢查停了",
      text: `主機最後一次檢查預算是 ${formatTaipei(src.check.at)}，之後就沒有再跑。現在超過預算不會寄信。`,
      action: { href: "/manual#auto-check-stopped", label: "看怎麼修" },
      howto: null,
      dismiss: {
        key: KEY.check,
        period,
        id: src.check.at,
        rank: 1,
        hint: "收起這則提醒。恢復之後又停掉，或換月時會再出現。",
      },
    });
  }

  for (const p of src.credits) {
    if (!p.enabled || (p.level !== "low" && p.level !== "empty")) continue;
    const empty = p.level === "empty";
    out.push({
      id: `credit:${p.id}`,
      level: empty ? "over" : "critical",
      tag: empty ? "贈金用完" : "贈金快用完",
      text: empty
        ? `「${p.label}」預估已用完（帳單資料到 ${p.dataThrough ?? "未知"}）。先到控制台核對，真的不夠就換帳號。`
        : `「${p.label}」預估只剩 NT$${twd(p.estimateTwd ?? 0)}（警示線 NT$${twd(p.warnBelowTwd)}）。先到控制台核對，真的不夠就換帳號。`,
      action: { href: "/usage/billing#credits", label: "看餘額" },
      howto: null,
      dismiss: {
        key: KEY.credit,
        period,
        // 校正或補記贈金之後是新的一輪，再次見底時要重新提醒
        id: `${p.id}@${p.anchorDay}+${p.grantsTwd}`,
        rank: empty ? 2 : 1,
        hint: "收起這則提醒。贈金用完、重新校正後又快用完，或換月時會再出現。",
      },
    });
  }

  for (const m of src.models) {
    const calls = src.modelCalls === null ? null : (src.modelCalls[m.modelName] ?? 0);
    // OpenRouter 的日期是它自己平台的宣告；接別家時那邊不一定同一天停。
    const who =
      m.expiresFrom === "openrouter"
        ? m.backendModel.startsWith("openrouter/")
          ? "停用日是 OpenRouter 宣告的。"
          : "停用日是 OpenRouter 對它自己平台的宣告。這個模型設定接的是別家，不一定同一天停。"
        : "停用日是供應商宣告的。";
    out.push({
      id: `model:${m.modelName}:${m.backendModel}`,
      level: m.days < 0 ? "over" : "warn",
      tag: m.days < 0 ? "模型已停用" : "模型快停用",
      text: `「${m.modelName}」${m.expires} 停用，${dueText(m.days, "已過期")}${calls === null ? "" : `；最近 30 天用了 ${calls} 次`}`,
      action: { href: "/keys", label: "去換模型" },
      howto: {
        label: "怎麼處理",
        lead: null,
        steps: [
          `實際模型是 ${m.backendModel}。${who}`,
          calls === 0
            ? "最近都沒人在用。到「金鑰與模型」找到它，按「換掉」改成還在服務的模型，這條提醒就會消失。"
            : "到「金鑰與模型」找到它，按「換掉」改成還在服務的模型。",
          "如果軟體送的名稱就是舊模型名，換掉之後名稱會和實際模型不一樣。想整個拿掉，要改安裝資料夾裡的 litellm-config.yaml。",
        ],
        ordered: false,
      },
      dismiss: {
        key: KEY.model,
        period,
        id: `${m.modelName}|${m.backendModel}@${m.expires}`,
        rank: dueRank(m.days),
        hint: "收起這則提醒。到了停用當天、過期後，或換月時會再出現。",
      },
    });
  }

  for (const r of src.reminders) {
    out.push({
      id: `reminder:${r.kind}:${r.href}:${r.name}`,
      level: r.days < 0 ? "over" : "warn",
      tag: r.days < 0 ? "已逾期" : "即將到期",
      text: `「${r.name}」${r.detail}，${dueText(r.days, "已過")}`,
      action: { href: r.href, label: r.href === "/subscriptions" ? "前往訂閱" : "前往軟體" },
      howto: null,
      dismiss: {
        key: KEY.reminder,
        period,
        id: `${r.kind}:${r.href}:${r.name}@${addDays(src.today, r.days)}`,
        rank: dueRank(r.days),
        hint: "收起這則提醒。到期當天、逾期後，或換月時會再出現。",
      },
    });
  }

  // sort 是穩定排序：同一級內維持上面的順序（預算、暴增、贈金、模型、到期日）。
  return out.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
}

/**
 * 手機收成一行時寫的字。清單已照嚴重程度排好，第一件就是最嚴重的；
 * 它是紅色等級時要寫出標題，讀不到的來源也要說，不能因為收起來就看不到。
 */
export function foldText(
  items: Pick<TodoItem, "level" | "tag">[],
  failedCount: number
): { count: string | null; severe: string | null; unread: string | null } {
  const top = items[0];
  return {
    count: items.length > 0 ? `待處理 ${items.length} 件` : null,
    severe: top && top.level !== "warn" ? `嚴重：${top.tag}` : null,
    unread: failedCount > 0 ? "有提醒讀不到" : null,
  };
}

// ── 「知道了」────────────────────────────────

export type StoredDismiss = { period: string; ranks: Record<string, number> };

export function parseStored(raw: string | null): StoredDismiss | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as StoredDismiss;
    if (typeof v?.period !== "string" || typeof v?.ranks !== "object" || v.ranks === null) return null;
    return v;
  } catch {
    return null;
  }
}

/** 換了期間、變得更嚴重、或收起時還沒有這一項，就要再顯示。 */
export function shouldShow(stored: StoredDismiss | null, d: TodoDismiss): boolean {
  if (!stored || stored.period !== d.period) return true;
  return d.rank > (stored.ranks[d.id] ?? -1);
}

export function withDismissed(stored: StoredDismiss | null, d: TodoDismiss): StoredDismiss {
  const ranks = stored && stored.period === d.period ? { ...stored.ranks } : {};
  ranks[d.id] = Math.max(ranks[d.id] ?? -1, d.rank);
  return { period: d.period, ranks };
}
