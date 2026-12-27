/**
 * 「金鑰與模型」頁的判斷邏輯：一把金鑰現在好不好、快不快到期，一個模型名稱要不要處理。
 * 只整理已經讀好的資料，不讀檔、不問閘道、不查資料庫。
 */
import type { KeyDeployment, UpstreamKeyRow } from "@/lib/keys";
import {
  catalogFor,
  checkDeployments,
  isExpiringSoon,
  metaOf,
  STAGE_LABEL,
  type ModelMeta,
  type UpstreamModelEntry,
  type UpstreamModels,
} from "@/lib/upstream-models";
import { isPlaceholderTail } from "@/lib/placeholder-pool";

/** ok 正常、idle 沒有判斷依據或還沒用過、warn 要留意、bad 要處理。 */
export type Tone = "ok" | "idle" | "warn" | "bad";
export type StateView = { tone: Tone; label: string; detail: string | null };

/** 供應商明確說金鑰不能用才算失效；逾時、限流、連不上都不是金鑰的問題。 */
export function isKeyRejected(entry: UpstreamModelEntry): boolean {
  return !entry.ok && /^HTTP (400|401|403)\b/.test(entry.error ?? "");
}

export function keyState(
  row: Pick<UpstreamKeyRow, "tail" | "deployments" | "usage">,
  entry: UpstreamModelEntry | null,
  opts: { gatewayDown: boolean; usageUnknown: boolean }
): StateView {
  if (isPlaceholderTail(row.tail)) return { tone: "warn", label: "還沒填金鑰", detail: "填了才能用" };
  if (entry && isKeyRejected(entry)) {
    return { tone: "bad", label: "已失效", detail: "供應商不接受這把金鑰，請移除或換一把" };
  }
  if (opts.gatewayDown) return { tone: "idle", label: "看不出來", detail: "現在連不上閘道" };
  const missing = row.deployments.filter((d) => !d.deploymentId).length;
  if (missing > 0) return { tone: "warn", label: "還沒生效", detail: `${missing} 個模型設定閘道還沒載入` };
  if (entry && !entry.ok) {
    return { tone: "warn", label: "這次沒檢查到", detail: "供應商沒有回覆，下次檢查會再試" };
  }
  const passed = entry?.ok ? "供應商檢查通過" : null;
  if (opts.usageUnknown) {
    return passed ? { tone: "ok", label: "正常", detail: passed } : { tone: "idle", label: "看不出來", detail: "讀不到用量" };
  }
  if (!row.usage.lastSuccessAt) {
    return row.usage.totalFailures > 0
      ? { tone: "warn", label: "從沒成功過", detail: `失敗 ${row.usage.totalFailures.toLocaleString("zh-TW")} 次` }
      : { tone: "idle", label: "還沒用過", detail: passed };
  }
  return { tone: "ok", label: "正常", detail: passed };
}

/** 沒填的這一格是模型僅有的一格，不能移除時怎麼說。萬用規則沒有「停用」可以按，要另外講。 */
export function onlySlotReason(names: string[]): string {
  const rules = names.filter((n) => n.includes("*")).join("、");
  const models = names.filter((n) => !n.includes("*")).join("、");
  return [
    `這一格還沒填金鑰，但 ${names.join("、")} 只有這一格，所以不能移除。`,
    "想用的話，按「新增供應商金鑰」補一把到同一個模型名稱，再回來移除這一格。",
    models ? `不想用 ${models}，到下面的「模型」把它停用。` : "",
    rules ? `${rules} 是萬用規則，不能在畫面上停用。不想用就不用處理，留著不影響其他模型；要整條拿掉，照說明在主機上改。` : "",
  ].join("");
}

/** 看不看得到這把金鑰用了多少。看不到時一律不能當成沒用過；還沒填的那一格沒有金鑰，談不上用量。 */
export function usageState(
  row: Pick<UpstreamKeyRow, "tail" | "deployments">,
  opts: { gatewayDown: boolean; usageUnknown: boolean }
): "known" | "failed" | "unmatched" | "unfilled" {
  if (isPlaceholderTail(row.tail)) return "unfilled";
  if (opts.usageUnknown) return "failed";
  // 用量是照閘道給的編號對的：連不上閘道，或有模型設定還沒載入，就對不齊。
  if (opts.gatewayDown || row.deployments.some((d) => !d.deploymentId)) return "unmatched";
  return "known";
}

export type KeyExpiry = {
  /** 供應商已經沒有的模型名稱。 */
  gone: string[];
  /** 最早停用的那一個。 */
  first: { modelName: string; date: string; soon: boolean } | null;
  /** 有沒有拿到供應商的模型清單；沒有就不能說「沒有停用日」。 */
  known: boolean;
};

/** 金鑰本身沒有到期日，會到期的是它底下的模型。 */
export function keyExpiry(row: Pick<UpstreamKeyRow, "envName" | "deployments">, data: UpstreamModels): KeyExpiry {
  const entry = catalogFor(data, row.envName);
  const checks = checkDeployments(data, entry, row.deployments);
  let first: KeyExpiry["first"] = null;
  for (const c of checks) {
    const date = c.meta?.expires;
    if (date && (!first || date < first.date)) first = { modelName: c.modelName, date, soon: isExpiringSoon(date) };
  }
  return { gone: checks.filter((c) => c.present === false).map((c) => c.modelName), first, known: entry?.ok ?? false };
}

export type ModelBackend = { backendModel: string; present: boolean | null; meta: ModelMeta | null };
export type ModelFact = {
  modelName: string;
  /** 正常只有一個；同一個名稱底下指向不同模型時會有好幾個。 */
  backends: ModelBackend[];
  deployment: KeyDeployment;
  /** 用來挑替代模型的供應商清單。沒有任何一把金鑰拿得到清單時是 null。 */
  entry: UpstreamModelEntry | null;
};

/** 把每把金鑰底下的模型設定，收成「一個模型名稱一筆」。 */
export function modelFacts(rows: UpstreamKeyRow[], data: UpstreamModels): Map<string, ModelFact> {
  const out = new Map<string, ModelFact>();
  for (const row of rows) {
    const entry = catalogFor(data, row.envName);
    for (const d of row.deployments) {
      const cur = out.get(d.modelName);
      if (!cur) {
        out.set(d.modelName, { modelName: d.modelName, backends: [], deployment: d, entry: entry?.ok ? entry : null });
      } else {
        if (cur.deployment.effInputPerMTok == null && d.effInputPerMTok != null) cur.deployment = d;
        if (!cur.entry && entry?.ok) cur.entry = entry;
      }
    }
    for (const c of checkDeployments(data, entry, row.deployments)) {
      const fact = out.get(c.modelName);
      if (!fact) continue;
      const same = fact.backends.find((b) => b.backendModel === c.backendModel);
      if (!same) fact.backends.push({ backendModel: c.backendModel, present: c.present, meta: c.meta });
      // 任何一把金鑰查得到就算還在；都查不到才算沒有。
      else if (c.present === true || (c.present === false && same.present === null)) {
        same.present = c.present;
        same.meta = c.meta ?? same.meta;
      }
    }
  }
  return out;
}

export type ModelState = StateView & { date: string | null; dateFrom: string | null };

/** 一個實際模型現在的狀態。todo＝要處理（已下架，或 120 天內停用）。 */
export function backendState(b: ModelBackend): ModelState & { todo: boolean } {
  const none = { date: null, dateFrom: null };
  if (b.backendModel.includes("*")) return { tone: "idle", label: "萬用規則，不判斷", detail: null, todo: false, ...none };
  if (b.present === false) {
    return { tone: "bad", label: "供應商已經沒有", detail: "請換成別的模型", todo: true, ...none };
  }
  if (b.present === null) return { tone: "idle", label: "還沒檢查", detail: null, todo: false, ...none };
  const stage = b.meta ? (STAGE_LABEL[b.meta.stage] ?? null) : null;
  if (b.meta?.expires) {
    const soon = isExpiringSoon(b.meta.expires);
    return {
      tone: soon ? "bad" : "ok",
      label: soon ? "快要停用" : "正常",
      detail: stage,
      date: b.meta.expires,
      dateFrom: b.meta.expiresFrom === "openrouter" ? "OpenRouter 宣告" : "供應商宣告",
      todo: soon,
    };
  }
  return { tone: "ok", label: "正常", detail: stage, todo: false, ...none };
}

export type Candidate = { id: string; group: string; tags: string[]; stage: string; expires: string; soon: boolean };

/** 可以換成哪些模型：同一類的排前面（最多 80 個），其他類的接在後面（最多 40 個）。 */
export function candidatesFor(data: UpstreamModels, fact: ModelFact): Candidate[] {
  const entry = fact.entry;
  if (!entry) return [];
  const want = fact.backends[0]?.meta?.group ?? null;
  const same: Candidate[] = [];
  const other: Candidate[] = [];
  for (const id of entry.models) {
    const m = metaOf(data, entry, id);
    const item: Candidate = {
      id,
      group: m?.group ?? "其他",
      tags: m?.tags ?? [],
      stage: m?.stage ?? "",
      expires: m?.expires ?? "",
      soon: m?.expires ? isExpiringSoon(m.expires) : false,
    };
    if (!want || item.group === want) {
      if (same.length < 80) same.push(item);
    } else if (other.length < 40) {
      other.push(item);
    }
  }
  return [...same, ...other];
}

/**
 * 移除這一把之後，哪些模型名稱就沒有金鑰可用了。
 * 還沒填的欄位接不了手：剩下的都沒填時，有填的這一把就是最後一把。
 */
export function lastKeyModels(
  rows: Pick<UpstreamKeyRow, "envName" | "tail" | "deployments">[],
  row: Pick<UpstreamKeyRow, "envName" | "tail" | "deployments">
): string[] {
  const filled = !isPlaceholderTail(row.tail);
  const others = rows.filter((r) => r.envName !== row.envName && !(filled && isPlaceholderTail(r.tail)));
  return [...new Set(row.deployments.map((d) => d.modelName))].filter(
    (name) => !others.some((r) => r.deployments.some((d) => d.modelName === name))
  );
}
