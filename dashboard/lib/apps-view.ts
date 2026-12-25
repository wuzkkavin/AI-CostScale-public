/**
 * 「軟體」頁的畫面判斷：上限用掉多少、可用幾個模型、現在是什麼狀態、錯誤怎麼說成白話。
 * 全部是純函式，伺服器與瀏覽器都能用。
 */

import { expandSubModels } from "./key-models";

/** 每月硬上限的畫面資料。金額一律美元，台幣在畫面上換算。 */
export type AppLimitView = {
  hardLimitUsd: number | null;
  /** 閘道上這把金鑰現在的計數，閘道拿它跟上限比。 */
  keySpendUsd: number | null;
  /** 閘道上實際生效的上限。跟 hardLimitUsd 不一致就是沒套上。 */
  keyMaxBudgetUsd: number | null;
  budgetResetAt: string | null;
  /** 本月（台北月初起）經閘道的實際花費，含換掉的舊金鑰。 */
  monthSpendUsd: number | null;
};

export type AppModelView = { allowed: string[]; defaultModel: string | null; restricted: boolean };

export type AppSubView = {
  subs: string[];
  note: string | null;
  reviewAt: string | null;
  boardName: string | null;
  billingIds: string[];
  synced: boolean;
  syncError: string | null;
  vertexPassthrough: boolean;
};

export type LimitState =
  | { kind: "none"; used: number | null }
  | { kind: "set"; limit: number; used: number | null; pct: number | null; over: boolean; drift: boolean };

/**
 * 有上限時「已用」取閘道的計數，那才是閘道拿去比的數字；
 * 沒上限時那個計數是從建立起的累計，改用本月實際花費。
 */
export function limitState(lim: AppLimitView): LimitState {
  const limit = lim.hardLimitUsd;
  if (limit == null) return { kind: "none", used: lim.monthSpendUsd };
  const used = lim.keySpendUsd ?? lim.monthSpendUsd;
  return {
    kind: "set",
    limit,
    used,
    pct: used != null && limit > 0 ? (used / limit) * 100 : null,
    over: used != null && used >= limit,
    drift: lim.keyMaxBudgetUsd == null || Math.abs(lim.keyMaxBudgetUsd - limit) > 0.00005,
  };
}

export type ModelState = {
  /** 能用的模型名稱。讀不到閘道清單時，是金鑰上記的那一份。 */
  names: string[];
  /** 萬用名稱，例如 openrouter-*。 */
  wildcards: string[];
  /** 金鑰沒有限制：閘道上的模型都能用。 */
  all: boolean;
};

export function modelState(setting: AppModelView, gateway: string[]): ModelState {
  if (!setting.restricted) return { names: gateway, wildcards: [], all: true };
  const plain = setting.allowed.filter((m) => !m.includes("*"));
  return {
    names: gateway.length > 0 ? plain.filter((m) => gateway.includes(m)) : plain,
    wildcards: setting.allowed.filter((m) => m.includes("*")),
    all: false,
  };
}

export function modelCountText(s: ModelState): string {
  if (s.all) return s.names.length > 0 ? `全部 ${s.names.length} 個` : "全部";
  if (s.wildcards.length === 0) return `${s.names.length} 個`;
  return s.names.length > 0 ? `${s.names.length} 個，另有萬用` : "萬用名稱";
}

/** 兩個 YYYY-MM-DD 相差幾天。 */
export function daysUntil(day: string, today: string): number {
  return Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export type AppIssue = {
  tone: "error" | "warn";
  /** 清單上的短標籤。 */
  label: string;
  /** 展開後的說明：發生什麼事、下一步按哪裡。 */
  text: string;
  /** 原始訊息，收在「給工程師」。 */
  raw?: string;
  /** 按「重新同步」能處理。 */
  resync?: boolean;
};

/** 閘道上的金鑰跟這裡的設定對不上的地方。 */
export type KeyGap =
  /** 金鑰已經不在閘道上，請求全部會被拒絕。 */
  | "missing"
  /** 閘道上的上限不同，或根本沒套上。 */
  | "limit"
  /** 這裡沒設上限，閘道上卻有，花到就會被擋。 */
  | "stale-limit"
  /** 金鑰沒有模型清單，什麼都能用，含訂閱額度。 */
  | "open"
  /** 金鑰能用的訂閱模型比這裡開放的多。 */
  | "extra-subs";

/**
 * 逐把比對資料庫的設定與閘道上的實況。閘道斷線後晚幾秒才做完的動作，會蓋掉之後設好的值，
 * 而且兩邊都不會報錯，只能事後比對。只看，不自動改：改錯會讓正在用的軟體突然斷線。
 * key 是 null＝閘道上沒有這把金鑰。
 */
export function keyGaps(
  app: { hardLimitUsd: number | null; subs: string[] },
  key: { models: string[]; maxBudgetUsd: number | null } | null
): KeyGap[] {
  if (!key) return ["missing"];
  const out: KeyGap[] = [];
  const { hardLimitUsd: want } = app;
  if (want == null) {
    if (key.maxBudgetUsd != null) out.push("stale-limit");
  } else if (key.maxBudgetUsd == null || Math.abs(key.maxBudgetUsd - want) > 0.00005) {
    out.push("limit");
  }
  if (key.models.length === 0) out.push("open");
  const onKey = key.models.filter((m) => m.startsWith("sub-"));
  const allowed = expandSubModels(app.subs, onKey);
  if (onKey.some((m) => !allowed.includes(m))) out.push("extra-subs");
  return out;
}

/** 清單與待處理事項共用的說法：短標籤、發生什麼事、按哪裡修。 */
export const KEY_GAP_TEXT: Record<KeyGap, { label: string; what: string; fix: string }> = {
  missing: {
    label: "金鑰不見了",
    what: "這把金鑰已經不在閘道上，用它送出的請求都會被拒絕。",
    fix: "按「重新簽發金鑰」發一把新的，再換到軟體裡。",
  },
  limit: {
    label: "上限沒生效",
    what: "閘道上的上限跟這裡設定的不一樣。",
    fix: "按「調整每月硬上限」，再儲存一次。",
  },
  "stale-limit": {
    label: "多了一個上限",
    what: "這裡沒有設每月硬上限，閘道上卻有一個，花到那個金額就會被擋。",
    fix: "按「設定每月硬上限」，再按「解除上限」。",
  },
  open: {
    label: "模型沒有限制",
    what: "這把金鑰沒有模型清單，閘道上的模型全部能用，包括你的訂閱額度。",
    fix: "按「重新同步」。",
  },
  "extra-subs": {
    label: "訂閱開太多",
    what: "這把金鑰能用的訂閱額度，比這裡開放的多。",
    fix: "按「重新同步」。",
  },
};

/** 一個軟體現在有哪些要注意的事，最急的在最前面。空陣列＝正常使用中。gaps 是 null＝讀不到。 */
export function appIssues(
  app: {
    hasKey: boolean;
    limit: AppLimitView | null;
    models: AppModelView | null;
    sub: AppSubView | null;
    gaps: KeyGap[] | null;
  },
  gateway: string[],
  today: string
): AppIssue[] {
  const out: AppIssue[] = [];
  if (!app.hasKey) {
    out.push({ tone: "error", label: "沒有金鑰", text: "這個軟體沒有金鑰，所有設定都不會生效。請按「重新簽發金鑰」發一把。" });
  }
  const lim = app.limit ? limitState(app.limit) : null;
  if (lim?.kind === "set" && lim.over) {
    out.push({
      tone: "error",
      label: "已達上限",
      text: "已經用到每月硬上限，閘道正在拒絕這個軟體的請求。要讓它繼續用，請把上限調高，或等下個月歸零。",
    });
  }
  const resyncGap = (g: KeyGap) => g === "open" || g === "extra-subs";
  for (const g of app.gaps ?? []) {
    const { label, what, fix } = KEY_GAP_TEXT[g];
    out.push({ tone: "error", label, text: `${what}請${fix}`, ...(resyncGap(g) ? { resync: true } : {}) });
  }
  const sub = app.sub;
  if (sub?.syncError) {
    out.push({
      tone: "error",
      label: "設定沒生效",
      text: `模型與訂閱的設定沒有完整套用到閘道。請按「重新同步」。原因：${friendlyError(sub.syncError)}`,
      raw: sub.syncError,
      resync: true,
    });
  } else if (sub && sub.subs.length > 0 && !sub.synced) {
    out.push({ tone: "warn", label: "還沒生效", text: "訂閱額度的設定還沒送到閘道。請按「重新同步」。", resync: true });
  }
  if (app.models && gateway.length > 0 && app.hasKey) {
    const m = modelState(app.models, gateway);
    if (!m.all && m.names.length === 0 && m.wildcards.length === 0 && (sub?.subs.length ?? 0) === 0) {
      out.push({
        tone: "warn",
        label: "沒有模型可用",
        text: "這個軟體沒有任何能用的模型，送出的請求都會被拒絕。請按「設定可用模型」，勾選至少一個。",
      });
    }
  }
  if (sub?.reviewAt) {
    const days = daysUntil(sub.reviewAt, today);
    if (days <= 7) {
      out.push({
        tone: days <= 0 ? "error" : "warn",
        label: days < 0 ? `複查過期 ${-days} 天` : days === 0 ? "今天要複查" : `${days} 天後複查`,
        text: `複查日是 ${sub.reviewAt}。請確認這個軟體還要不要用訂閱額度，看完之後按「編輯資料」改掉或清空複查日。`,
      });
    }
  }
  return out;
}

/** 清單上「狀態」那一格。連不上閘道時不能說「使用中」，但已知的嚴重狀況照樣列在前面。 */
export function rowStatus(
  issues: AppIssue[],
  unread: boolean,
  gatewayDown: boolean
): { tone: "error" | "warn" | "ok"; label: string } {
  const top = issues[0];
  const more = (n: number) => (n > 0 ? `，另 ${n} 項` : "");
  if (gatewayDown && top?.tone !== "error") return { tone: "warn", label: `看不到狀態${more(issues.length)}` };
  if (top) return { tone: top.tone, label: `${top.label}${more(issues.length - 1)}` };
  return unread ? { tone: "warn", label: "讀不到" } : { tone: "ok", label: "使用中" };
}

/** 讀不到閘道時，清單上方那一則提示。raw 是連線時的原始錯誤。 */
export function gatewayDownNotice(raw: string): { title: string; text: string } {
  return {
    title: `${/^連不到/.test(raw) ? "連不到閘道" : "讀不到閘道的資料"}，目前看不到實際狀態`,
    text: friendlyError(raw),
  };
}

/** 換成另一種幣別的金額。匯率或金額不能用時回 null，不回 0。 */
export function otherAmount(typed: number | null, from: "twd" | "usd", rate: number | null): number | null {
  if (typed == null || !(typed > 0) || rate == null || !(rate > 0)) return null;
  return from === "twd" ? typed / rate : typed * rate;
}

export type MetaForm = { note: string; reviewAt: string; boardProjectName: string; billingClientIds: string };

/** 只挑出改過的欄位。全部送的話，兩個視窗同時編輯時，後存的會用舊內容蓋掉先存的。 */
export function changedMeta(before: AppSubView, form: MetaForm): Partial<MetaForm> {
  const tidy = (s: string | null) => (s ?? "").replace(/\r\n/g, "\n").trim();
  const was: MetaForm = {
    note: tidy(before.note),
    reviewAt: tidy(before.reviewAt),
    boardProjectName: tidy(before.boardName),
    billingClientIds: normalizeTags(before.billingIds.join(",")),
  };
  const now: MetaForm = {
    note: tidy(form.note),
    reviewAt: tidy(form.reviewAt),
    boardProjectName: tidy(form.boardProjectName),
    billingClientIds: normalizeTags(form.billingClientIds),
  };
  const keys = Object.keys(was) as (keyof MetaForm)[];
  return Object.fromEntries(keys.filter((k) => now[k] !== was[k]).map((k) => [k, now[k]]));
}

/** 帳單標籤：頓號、全形逗號、換行都當成分隔，存成 API 收的半形逗號。 */
export function normalizeTags(raw: string): string {
  return [
    ...new Set(
      raw
        .split(/[,，、\n]/)
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ].join(",");
}

const plainWords = (s: string) =>
  s
    .replaceAll("虛擬金鑰", "軟體金鑰")
    .replaceAll("模型白名單", "可用模型清單")
    .replaceAll("白名單", "可用模型清單")
    .replaceAll("LiteLLM", "閘道");

function plainGatewayError(raw: string): string {
  if (/already exists|Unique key aliases/i.test(raw)) {
    return "閘道上已經有同名的金鑰，請換一個名稱。剛才若有逾時過，那一次已經建立了同名金鑰。";
  }
  if (/Key not found/i.test(raw)) return "閘道上找不到這個軟體的金鑰，代表它已經在別處被刪掉了。";
  if (/^連不到/.test(raw)) return "現在連不上閘道（負責發金鑰、轉送請求的服務）。請確認閘道有在運作，再試一次。";
  const code = raw.match(/(?:回應錯誤|非 2xx)（(\d{3})）/)?.[1];
  if (code === "401" || code === "403") return `閘道不接受儀表板的管理金鑰（${code}）。請照說明頁的「安裝時設定怎麼改」，檢查閘道的管理金鑰。`;
  return `閘道沒有接受這次操作${code ? `（${code}）` : ""}。請稍後再試一次。`;
}

/**
 * 伺服器回的錯誤裡常夾著閘道的原文（網址、英文、JSON）。
 * 保留前面說「做到哪一步」的那一句與最後的提醒，中間的原文換成白話。
 */
export function friendlyError(raw: string): string {
  // 資料庫裡還存著改字之前的同步錯誤，所以舊的寫法也要認得。
  const at = raw.search(/連不到(?: LiteLLM )?閘道|閘道回應錯誤|閘道的回應|LiteLLM 回應/);
  if (at < 0) return plainWords(raw);
  const rest = raw.slice(at);
  const tail = rest.match(/　[\s\S]*$|（[^（）]*）$/)?.[0] ?? "";
  return plainWords(raw.slice(0, at)) + plainGatewayError(rest) + plainWords(tail);
}

/** 重新簽發的警告是好幾句用「；」接起來的，逐句處理。 */
export function friendlyWarnings(raw: string | null | undefined): string[] {
  return (raw ?? "")
    .split("；")
    .filter((s) => s.trim())
    .map(friendlyError);
}

/** 給專案貼上用的接入資料。畫面顯示與複製共用同一份。 */
export function connectSnippet(key: string, base: string | null, model: string): string {
  return [
    ...(base ? [`網址（OpenAI 介面，多數軟體用這個）：${base}/v1`, `網址（Gemini 原生介面）：${base}`] : []),
    `金鑰：${key}`,
    ...(model ? [`模型名稱：${model}`] : []),
    `給工程師：Authorization: Bearer ${key}`,
  ].join("\n");
}
