/** 「總覽」頁的純計算：排行彙整、比較文字、圖表刻度、額度說明。不碰資料庫，方便直接測。 */
import { subLabel, subSourceOf } from "@/lib/key-models";
import { foldTop } from "@/lib/usage-rank";

export type HomeApp = {
  id: number;
  name: string;
  description?: string | null;
  status: string;
  vkey_id: string | null;
  retired_vkey_ids?: string[] | null;
};
type KeySpend = { apiKey: string; spend: number; tokens: number };
export type RankRow = { id: number; name: string; description: string | null; spend: number; tokens: number };

const sum = (rows: { spend: number; tokens: number }[]) => ({
  spend: rows.reduce((n, r) => n + r.spend, 0),
  tokens: rows.reduce((n, r) => n + r.tokens, 0),
});

/** 金鑰 → 軟體。重新簽發過的軟體，舊金鑰也算它的。 */
function appsByKey(apps: HomeApp[]): Map<string, HomeApp> {
  const byKey = new Map<string, HomeApp>();
  for (const a of apps) {
    if (a.vkey_id) byKey.set(a.vkey_id, a);
    for (const old of a.retired_vkey_ids ?? []) byKey.set(old, a);
  }
  return byKey;
}

type SubCall = { apiKey: string; model: string; calls: number; tokens: number };
export type SubUse = { appId: number | null; app: string; source: string; calls: number; tokens: number };

/** 哪個軟體用了哪種訂閱、幾次、多少 token。同一種訂閱底下的各個模型併成一列，由多到少。 */
export function subscriptionUse(apps: HomeApp[], calls: SubCall[]): SubUse[] {
  const byKey = appsByKey(apps);
  const out = new Map<string, SubUse>();
  for (const c of calls) {
    const app = byKey.get(c.apiKey);
    const source = subLabel(subSourceOf(c.model));
    const id = `${app?.id ?? ""} ${source}`;
    const row = out.get(id);
    if (row) {
      row.calls += c.calls;
      row.tokens += c.tokens;
    } else {
      const name = !app ? "未歸戶" : app.status === "active" ? app.name : `${app.name}（已封存）`;
      out.set(id, { appId: app?.id ?? null, app: name, source, calls: c.calls, tokens: c.tokens });
    }
  }
  return [...out.values()].sort((a, b) => b.tokens - a.tokens || b.calls - a.calls);
}

/**
 * 軟體花費排行。依軟體彙總，不是依金鑰：重新簽發過的軟體，舊金鑰的花費也算它的。
 * 已封存的、不在清單裡的金鑰各併成一列，全部加起來才會等於實際計費的總額。
 */
export function rankApps(apps: HomeApp[], byApiKey: KeySpend[], limit: number) {
  const byKey = appsByKey(apps);
  const byApp = new Map<number, RankRow & { active: boolean }>();
  const unknown: KeySpend[] = [];
  for (const k of byApiKey) {
    const app = byKey.get(k.apiKey);
    if (!app) {
      unknown.push(k);
      continue;
    }
    const row = byApp.get(app.id);
    if (row) {
      row.spend += k.spend;
      row.tokens += k.tokens;
    } else {
      byApp.set(app.id, {
        id: app.id,
        name: app.name,
        description: app.description ?? null,
        spend: k.spend,
        tokens: k.tokens,
        active: app.status === "active",
      });
    }
  }
  const rows = [...byApp.values()];
  const { top, other } = foldTop(rows.filter((r) => r.active), limit);
  const archived = rows.filter((r) => !r.active).sort((a, b) => b.spend - a.spend);
  const groups = {
    top,
    other,
    archived: archived.length > 0 ? { rows: archived, count: archived.length, ...sum(archived) } : null,
    unknown: unknown.length > 0 ? { count: unknown.length, ...sum(unknown) } : null,
  };
  const max = Math.max(
    ...top.map((r) => r.spend),
    other?.spend ?? 0,
    groups.archived?.spend ?? 0,
    groups.unknown?.spend ?? 0,
    0.0001
  );
  return { ...groups, max, empty: rows.length === 0 && unknown.length === 0 };
}

export type Comparison = { tone: "up" | "down" | "same" | "none"; text: string; detail: string };

/** 和上期比。previous 是已經排好格式的上期金額；null 代表讀不到匯率，不寫台幣。 */
export function comparison(input: {
  comparable: boolean;
  deltaPct: number | null;
  label: string;
  previous: string | null;
}): Comparison {
  const { comparable, deltaPct, label, previous } = input;
  if (!comparable) return { tone: "none", text: "這段期間還沒開始，沒有上期可以比", detail: "" };
  if (deltaPct === null) return { tone: "none", text: "上期沒有花費，沒辦法比", detail: label };
  const pct = Math.abs(deltaPct).toFixed(0);
  const tone = pct === "0" ? "same" : deltaPct > 0 ? "up" : "down";
  const text = tone === "same" ? "和上期差不多" : `比上期${tone === "up" ? "多" : "少"} ${pct}%`;
  return { tone, text, detail: previous === null ? label : `${label}，那段花了 ${previous}` };
}

/** 縱軸刻度：從 0 到剛好蓋過最大值，間距取 1、2、2.5、5 的倍數。 */
export function chartTicks(max: number): number[] {
  if (!(max > 0)) return [0, 1];
  const rough = max / 4;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * unit).find((s) => s >= rough * 0.999) ?? unit * 10;
  const count = Math.ceil(max / step - 1e-9);
  return Array.from({ length: count + 1 }, (_, i) => Number((i * step).toPrecision(12)));
}

/** 刻度文字：間距有小數時，每個刻度寫一樣多位。 */
export function tickText(value: number, ticks: number[]): string {
  const step = ticks[1] ?? 1;
  let digits = 0;
  while (digits < 6 && Math.abs(step * 10 ** digits - Math.round(step * 10 ** digits)) > 1e-9) digits += 1;
  return value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 2026-12-05 → 12/5；不是這個格式就原樣回傳。 */
export function shortDay(day: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  return m ? `${Number(m[1])}/${Number(m[2])}` : day;
}

type Pool = { enabled: boolean; key_count: number; poolLimitRpd: number | null; usedRequests: number; failedRequests: number };

/** 免費額度：只有填過每日上限、而且至少有一把金鑰的算得出剩多少。 */
export function freeQuota(pools: Pool[]) {
  const on = pools.filter((p) => p.enabled);
  const known = on.filter((p) => p.poolLimitRpd != null);
  const limit = known.reduce((n, p) => n + (p.poolLimitRpd ?? 0), 0);
  const used = known.reduce((n, p) => n + p.usedRequests, 0);
  return {
    measurable: known.length > 0,
    limit,
    used,
    remaining: limit - used,
    usedAll: on.reduce((n, p) => n + p.usedRequests, 0),
    failed: on.reduce((n, p) => n + p.failedRequests, 0),
    unsetCount: on.filter((p) => p.poolLimitRpd == null && p.key_count > 0).length,
    /** 模型還在，但一把金鑰都沒填。 */
    noKeyCount: on.filter((p) => p.key_count === 0).length,
  };
}

type SubQuota = {
  usedPercent: number;
  limitReached: boolean;
  burnPerDay: number | null;
  projectedAtReset: number | null;
  stale: boolean;
  ageMinutes: number;
};

/**
 * 重置時間到了或過了，手上的百分比就是上一個週期的，不能當成現況。
 * 沒回報重置時間的不算過期：舊不舊另外看 stale。
 */
export function splitQuota<T extends { resetAt: Date | null }>(rows: T[], now: Date): { current: T[]; expired: T[] } {
  const isExpired = (r: T) => r.resetAt !== null && r.resetAt.getTime() <= now.getTime();
  return { current: rows.filter((r) => !isExpired(r)), expired: rows.filter(isExpired) };
}

/** 訂閱額度那一格底下的說明。resetDay 是已經排好格式的重置日。算不出速度就不寫，不補 0。 */
export function quotaNotes(u: SubQuota, resetDay: string | null): string[] {
  const out = [`已用 ${Math.round(u.usedPercent)}%${resetDay ? `，${resetDay} 重置` : ""}`];
  if (u.limitReached) out.push("已達上限");
  if (u.burnPerDay !== null && u.burnPerDay >= 0.5) {
    const speed = `最近一天約用掉 ${u.burnPerDay.toFixed(0)}%`;
    if (u.projectedAtReset === null) out.push(speed);
    else if (u.projectedAtReset >= 100) out.push(`${speed}，照這樣重置前會用完`);
    else out.push(`${speed}，照這樣重置前約到 ${Math.round(u.projectedAtReset)}%`);
  }
  if (u.stale) out.push(staleQuotaText(u.ageMinutes));
  return out;
}

/** 訂閱額度太久沒更新的提醒。總覽與訂閱頁同一句。 */
export function staleQuotaText(ageMinutes: number): string {
  return `這是 ${ageText(ageMinutes)}前的資料，請確認訂閱橋接有在執行`;
}

function ageText(minutes: number): string {
  if (minutes < 120) return `${minutes} 分鐘`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} 小時` : `${Math.floor(hours / 24)} 天`;
}
