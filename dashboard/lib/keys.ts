import { listQuotaPools, type QuotaPoolStatus } from "@/lib/db";
import { badStatus, connectFailure } from "@/lib/connect-problem";
import { isLoadFailed, markLoadFailed } from "@/lib/load-state";
/**
 * 上游金鑰盤點（「金鑰與模型」頁的資料來源）。
 *
 * 為什麼要用「解析 litellm-config.yaml ＋ 現場問閘道」兩邊對照，
 * 而不是任何一邊單獨來源：
 *
 *   - 閘道的 /model/info **刻意不外露 api_key**，所以只問閘道，
 *     拿得到部署 id 卻對不回「這是 .env 裡的哪一把」。
 *   - 只讀 yaml 則會說謊：yaml 寫了不代表閘道真的載入
 *     （設計原則第 7 條：手寫的靜態模型清單會說謊）。
 *
 * 對照方法：同一個 model_name 底下，yaml 的第 N 筆對應 /model/info 的第 N 筆。
 * 這個順序假設**已實證**（2026-08-23）：在閘道容器內用 LiteLLM 自己的
 * _generate_model_id 演算法（sha256(model_group + 逐一串接 litellm_params 的鍵值)）
 * 重算 gemini-flash-free 五把金鑰的部署 id，五個雜湊與 /model/info 回的五個 id
 * 依序完全吻合：GEMINI_FREE_KEY_1→d234c0f9…、2→f2a1e685…、3→aaa6fbe8…、
 * 4→225a7347…、5→584abcd2…。所以 yaml 順序＝閘道載入順序。
 *
 * 對不上的時候（yaml 有 3 筆、閘道只有 2 筆）不猜，標成「閘道未載入」讓人看見。
 *
 * 金鑰值本身永遠不會出現在這裡——只讀環境變數的「名字」。
 */

import { readFile, stat } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { parseDisabledModels, type DisabledModel } from "@/lib/keys-disabled";
import { getPool } from "@/lib/db";
import { isLocalMode } from "@/lib/mode";
import { fillBlankTails, isPlaceholderTail, skippedPlaceholderIndexes } from "@/lib/placeholder-pool";

const CONFIG_CANDIDATES = [
  process.env.LITELLM_CONFIG_PATH,
  "/app/litellm-config.yaml",
  "../litellm-config.yaml",
].filter((p): p is string => !!p);

const LITELLM_URL = process.env.LITELLM_BASE_URL || "http://litellm:4000";

/** 主機端寫的尾碼表。讀不到不讓整頁掛掉，但要標記：少了它，連哪些欄位還沒填都分不出來。 */
const TAILS_PATH = process.env.UPSTREAM_KEY_SPOOL
  ? `${process.env.UPSTREAM_KEY_SPOOL}/_tails.json`
  : "/app/spool/upstream-keys/_tails.json";

async function readTails({ entries, changedAt }: Pick<ConfigFile, "entries" | "changedAt">): Promise<Record<string, string>> {
  try {
    const raw = await readFile(TAILS_PATH, "utf8");
    const { tails, at } = JSON.parse(raw) as { tails?: Record<string, string>; at?: string };
    if (!tails || Object.keys(tails).length === 0) return markLoadFailed({});
    // 裝在自己電腦上時，對照表由設定工具寫，留空的欄位本來就在表裡，缺的不能推成沒填。
    if (!isLocalMode()) fillBlankTails(tails, entries.flatMap(providerSlotOf), { writtenAt: at, configChangedAt: changedAt, now: Date.now() });
    return tails;
  } catch (err) {
    console.warn("[keys] 讀不到金鑰結尾對照表:", err instanceof Error ? err.message : err);
    return markLoadFailed({});
  }
}

export type PricingType = "free" | "payg" | "subscription" | "unknown";

/** 憑證的種類。橋接 token 與服務帳戶不是供應商金鑰，介面要分開講。 */
export type CredentialKind = "provider" | "bridge" | "service-account";

export type KeyDeployment = {
  modelName: string;
  backendModel: string;
  /** 閘道上的部署 id。null＝yaml 有寫但閘道沒載入。 */
  deploymentId: string | null;
  /**
   * 設定檔裡自訂的單價（每百萬 token 美元）。null＝沒設，用 LiteLLM 內建價目。
   * 自架模型與剛出的型號內建價目沒有，不設的話花費會記成 0。
   */
  inputPerMTok: number | null;
  outputPerMTok: number | null;
  /**
   * 閘道**實際會用**的單價（每百萬），也就是「自訂有就用自訂、沒有就用內建」的結果。
   * null＝問不到閘道。0／0＝LiteLLM 不認得這支模型，花費會被記成 0。
   */
  effInputPerMTok: number | null;
  effOutputPerMTok: number | null;
  /** 計價型態。訂閱通道本來就不按 token 計費，單價 0 是正常的，不該標成警告。 */
  pricing: PricingType;
  /** 模型用途（chat、image_generation…）。設定檔沒寫就用閘道認得的，都沒有是 null。 */
  mode?: string | null;
  /**
   * 這個名稱在設定檔與閘道的筆數一樣，deploymentId 才確定是這一把金鑰。
   * 不一樣時第 N 筆對第 N 筆會錯位，不能拿來下結論。
   */
  certain?: boolean;
};

export type DeploymentUsage = {
  todayCalls: number;
  todayTokens: number;
  todaySpend: number;
  totalCalls: number;
  totalFailures: number;
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
};

export const EMPTY_USAGE: DeploymentUsage = {
  todayCalls: 0,
  todayTokens: 0,
  todaySpend: 0,
  totalCalls: 0,
  totalFailures: 0,
  lastSuccessAt: null,
  lastFailureAt: null,
};

export type UpstreamKeyRow = {
  /** .env 裡的變數名，例如 GEMINI_FREE_KEY_1。這不是機密。 */
  envName: string;
  provider: string;
  pricing: PricingType;
  kind: CredentialKind;
  deployments: KeyDeployment[];
  /**
   * 金鑰值的**尾 4 碼**。null＝拿不到，空字串＝整格留空。
   *
   * 為什麼要有：儀表板刻意沒有掛 `.env`，所以只知道變數名。
   * 但要去供應商後台停用一把，人認的是尾碼不是變數名。
   * 沒有尾碼的話，某一把失敗時沒辦法知道要換哪一把。
   *
   * 來源是主機端 apply-upstream-key.py 每分鐘寫的 `_tails.json`（只有尾 4 碼）。
   * 完整金鑰值仍然一個位元組都不會到瀏覽器。
   */
  tail: string | null;
  /** 同池第幾把（依 yaml 順序），單把的池為 null。 */
  slot: number | null;
  poolSize: number;
  usage: DeploymentUsage;
};

export type KeyInventory = {
  ok: boolean;
  /** yaml 讀不到、或閘道問不到時的原因。兩者都各自降級，不整頁爆掉。 */
  configError: string | null;
  gatewayError: string | null;
  /** 用量查詢失敗。這時每把金鑰的 usage 都是 0，不能當成沒用過。 */
  usageFailed: boolean;
  /** 金鑰結尾讀不到。這時 tail 全是 null，也分不出哪些欄位還沒填。 */
  tailsFailed: boolean;
  keys: UpstreamKeyRow[];
  /** 在畫面上停用的模型。設定還留在檔案裡，可以再啟用。 */
  disabledModels: DisabledModel[];
  /** yaml 寫了但閘道沒載入的部署數。>0 代表設定檔與線上不一致，要當成警訊。 */
  unloaded: number;
  totalDeployments: number;
  checkedAt: Date;
};

// ── yaml ────────────────────────────────────────────────────────────

type ConfigEntry = {
  modelName: string;
  backendModel: string;
  envName: string | null;
  pricing: PricingType;
  isWildcard: boolean;
  /** 設定檔自訂的單價，每百萬 token 美元。null＝沒設，用 LiteLLM 內建價目。 */
  inputPerMTok: number | null;
  outputPerMTok: number | null;
  /** Vertex 部署記帳的 GCP 專案。不是 Vertex 就是 null；寫了要讀環境變數、但那個變數沒有值時是空字串。 */
  vertexProject: string | null;
  apiBase: string | null;
  mode: string | null;
};

function pricingOf(v: unknown): PricingType {
  return v === "free" || v === "payg" || v === "subscription" ? v : "unknown";
}

/** 設定檔寫的是 os.environ/名稱，要換成那個變數的值，畫面才不會出現變數的寫法。 */
function vertexProjectOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  return v.startsWith("os.environ/") ? (process.env[v.slice("os.environ/".length)] ?? "").trim() : v;
}

/** 從 litellm_params.model 的前綴判供應商。前綴就是 LiteLLM 自己的分類法。 */
export function providerOfModel(backendModel: string, apiBase?: string): string {
  const m = backendModel;
  if (m.startsWith("vertex_ai/")) return "Vertex AI";
  if (m.startsWith("gemini/")) return "Google AI Studio";
  if (m.startsWith("openrouter/")) return "OpenRouter";
  if (m.startsWith("groq/")) return "Groq";
  if (m.startsWith("anthropic/")) return "Anthropic";
  if (m.startsWith("openai/") && apiBase && apiBase.includes("8788")) return "訂閱橋接";
  if (m.startsWith("openai/")) return "OpenAI";
  if (m.startsWith("xai/")) return "xAI";
  if (m.startsWith("deepseek/")) return "DeepSeek";
  return m.split("/")[0] || "其他";
}

/** 這一筆的供應商金鑰欄位。訂閱橋接的通行碼與 Vertex 的憑證不是供應商金鑰，不判斷有沒有留空。 */
function providerSlotOf(e: ConfigEntry): string[] {
  const provider = providerOfModel(e.backendModel, e.apiBase ?? undefined);
  return e.envName && provider !== "訂閱橋接" && provider !== "Vertex AI" ? [e.envName] : [];
}

type ConfigFile = {
  entries: ConfigEntry[];
  disabled: DisabledModel[];
  /** 設定檔最後一次修改的時間（毫秒）。讀不到是 Infinity。 */
  changedAt: number;
  error: string | null;
};

/** error 會顯示在畫面上，只寫白話；檔案路徑與原始錯誤寫進伺服器紀錄。 */
async function readConfig(): Promise<ConfigFile> {
  const tried: string[] = [];
  for (const path of CONFIG_CANDIDATES) {
    let text: string;
    let changedAt: number;
    try {
      changedAt = (await stat(path)).mtimeMs;
      text = await readFile(path, "utf8");
    } catch (err) {
      tried.push(`${path}（${(err as NodeJS.ErrnoException)?.code ?? String(err)}）`);
      continue;
    }
    try {
      const doc = parseYaml(text) as { model_list?: unknown[] } | null;
      if (typeof doc !== "object" || doc === null) throw new Error("檔案是空的，或內容不是設定");
      const list = Array.isArray(doc.model_list) ? doc.model_list : [];
      const entries: ConfigEntry[] = [];
      for (const raw of list) {
        const o = raw as Record<string, unknown>;
        const modelName = typeof o.model_name === "string" ? o.model_name : "";
        if (!modelName) continue;
        const params = (o.litellm_params ?? {}) as Record<string, unknown>;
        const info = (o.model_info ?? {}) as Record<string, unknown>;
        const backendModel = typeof params.model === "string" ? params.model : "";
        const apiKey = typeof params.api_key === "string" ? params.api_key : "";
        const envName = apiKey.startsWith("os.environ/") ? apiKey.slice("os.environ/".length) : null;
        // LiteLLM 的欄位是「每 token」，人看的是「每百萬」，在這裡換算一次就好。
        const perM = (v: unknown): number | null => {
          const n = Number(v);
          return Number.isFinite(n) && n > 0 ? n * 1_000_000 : null;
        };
        entries.push({
          modelName,
          backendModel,
          envName,
          pricing: pricingOf(info.pricing_type),
          isWildcard: modelName.includes("*") || backendModel.includes("*"),
          inputPerMTok: perM(info.input_cost_per_token ?? params.input_cost_per_token),
          outputPerMTok: perM(info.output_cost_per_token ?? params.output_cost_per_token),
          vertexProject: vertexProjectOf(params.vertex_project),
          apiBase: typeof params.api_base === "string" ? params.api_base : null,
          mode: typeof info.mode === "string" ? info.mode : null,
        });
      }
      return { entries, disabled: parseDisabledModels(text), changedAt, error: null };
    } catch (err) {
      console.warn(`[keys] ${path} 解析失敗:`, err instanceof Error ? err.message : err);
      return { entries: [], disabled: [], changedAt: Infinity, error: "閘道的設定檔內容有錯，讀不出來。" };
    }
  }
  console.warn(`[keys] 讀不到 litellm-config.yaml，試過 ${tried.join("、")}`);
  return { entries: [], disabled: [], changedAt: Infinity, error: "儀表板打不開閘道的設定檔。" };
}

/** 設定檔裡某個模型名稱目前打的後端模型（含萬用部署），以及它是不是停用中。新增金鑰時用。 */
export async function getGroupBackends(
  modelName: string
): Promise<{ backends: string[]; disabled: boolean; error: string | null }> {
  const { entries, disabled, error } = await readConfig();
  return {
    backends: entries.filter((e) => e.modelName === modelName).map((e) => e.backendModel),
    disabled: disabled.some((d) => d.modelName === modelName),
    error,
  };
}

/** 在畫面上停用的模型名稱。讀不到設定檔回 null，不能當成一個都沒有。 */
export async function listDisabledModelNames(): Promise<string[] | null> {
  const { disabled, error } = await readConfig();
  return error ? null : disabled.map((d) => d.modelName);
}

/**
 * 只從 litellm-config.yaml 讀「有哪些部署、各自打到哪個後端模型」。
 *
 * 與 getKeyInventory 的差別：這支**不問閘道、不查資料庫**，所以可以放在
 * 每頁都會跑的橫幅裡。萬用部署（gemini-*）不算具體型號，直接濾掉。
 */
export async function listConfigDeployments(): Promise<
  { modelName: string; backendModel: string; envName: string | null; pricing: PricingType; noKey: boolean }[]
> {
  const { entries } = await listConfigCatalog();
  const noKey = namesWithoutKey(entries);
  return entries
    .filter((e) => !e.isWildcard)
    .map((e) => ({
      modelName: e.modelName,
      backendModel: e.backendModel,
      envName: e.envName,
      pricing: e.pricing,
      noKey: noKey.has(e.modelName),
    }));
}

/**
 * 底下每一格金鑰都還沒填的模型名稱：選了也叫不到。金鑰頁、選模型的地方、通道狀態、
 * 模型停用提醒、換模型試算都用這一條。看不出有沒有填的不算在內，不可以說成沒填。
 */
export function namesWithoutKey(entries: Pick<ConfigCatalogEntry, "modelName" | "unfilled">[]): Set<string> {
  const usable = new Set(entries.filter((e) => !e.unfilled).map((e) => e.modelName));
  return new Set(entries.map((e) => e.modelName).filter((name) => !usable.has(name)));
}

export type ConfigCatalogEntry = {
  modelName: string;
  backendModel: string;
  envName: string | null;
  /** 有對應的金鑰欄位，但還沒填。 */
  unfilled: boolean;
  pricing: PricingType;
  isWildcard: boolean;
  vertexProject: string | null;
  apiBase: string | null;
};

/**
 * 設定檔裡的每一筆部署，含萬用規則、含記帳專案（2026-11-20，模型對照表用）。
 * 同 listConfigDeployments：不問閘道、不查資料庫。
 */
export async function listConfigCatalog(): Promise<{ entries: ConfigCatalogEntry[]; error: string | null }> {
  const config = await readConfig();
  const { entries, error } = config;
  const tails = await readTails(config);
  return {
    entries: entries
      .filter((e) => e.backendModel)
      .map((e) => ({
        modelName: e.modelName,
        backendModel: e.backendModel,
        envName: e.envName,
        unfilled: e.envName !== null && isPlaceholderTail(tails[e.envName]),
        pricing: e.pricing,
        isWildcard: e.isWildcard,
        vertexProject: e.vertexProject,
        apiBase: e.apiBase,
      })),
    error,
  };
}

/** keyCount 只算真的有填的金鑰，0 代表那個模型的欄位都還沒填。 */
export type QuotaCandidate = { modelName: string; provider: string; keyCount: number; free: boolean };

/**
 * 可以建立免費額度項目的模型：用供應商金鑰的才算，訂閱、Vertex 憑證與萬用規則都不算。
 * 標成免費額度的排前面。
 */
export async function listQuotaCandidates(): Promise<{ items: QuotaCandidate[]; error: string | null }> {
  const { entries, error } = await listConfigCatalog();
  const byName = new Map<string, QuotaCandidate & { envs: Set<string> }>();
  for (const e of entries) {
    const provider = providerOfModel(e.backendModel, e.apiBase ?? undefined);
    if (!e.envName || e.isWildcard || provider === "訂閱橋接") continue;
    const cur = byName.get(e.modelName) ?? { modelName: e.modelName, provider, keyCount: 0, free: false, envs: new Set() };
    if (!e.unfilled) cur.envs.add(e.envName);
    cur.free ||= e.pricing === "free";
    byName.set(e.modelName, cur);
  }
  const items = [...byName.values()].map((c) => ({
    modelName: c.modelName,
    provider: c.provider,
    keyCount: c.envs.size,
    free: c.free,
  }));
  items.sort((a, b) => Number(b.free) - Number(a.free) || a.modelName.localeCompare(b.modelName));
  return { items, error };
}

// ── 閘道現場 ─────────────────────────────────────────────────────────

export type LiveDeployment = {
  modelName: string;
  backendModel: string;
  apiBase: string;
  id: string;
  /**
   * 閘道**實際會用**的單價（每百萬 token 美元）。
   *
   * 這是 LiteLLM 解析後的結果：設定檔有自訂就是自訂的，沒有就是它內建價目表查到的。
   * 兩者都沒有時是 0——而 0 代表「這支模型的花費會被記成 0」，那是最危險的狀態，
   * 因為畫面看起來完全正常（使用者回饋：「不填價格，他也會自動計算嗎？
   * 因為你一片空白，我也沒看到現在模型的價格顯示在哪裡」）。
   */
  effInputPerMTok: number;
  effOutputPerMTok: number;
  /** 快取命中輸入 token 的單價（每百萬）。閘道沒給就是 null。換模型試算用。 */
  cacheReadPerMTok: number | null;
  mode: string | null;
};

export async function readGateway(): Promise<{ live: LiveDeployment[]; error: string | null }> {
  const key = process.env.LITELLM_MASTER_KEY || "";
  if (!key) return { live: [], error: "伺服器未設定 LITELLM_MASTER_KEY" };
  try {
    const r = await fetch(`${LITELLM_URL}/model/info`, {
      headers: { Authorization: `Bearer ${key}` },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return { live: [], error: `閘道${badStatus(r.status)}。` };
    const j = (await r.json()) as { data?: unknown[] };
    const items = Array.isArray(j.data) ? j.data : [];
    const live: LiveDeployment[] = [];
    for (const it of items) {
      const o = it as Record<string, unknown>;
      const params = (o.litellm_params ?? {}) as Record<string, unknown>;
      const info = (o.model_info ?? {}) as Record<string, unknown>;
      const id = typeof info.id === "string" ? info.id : "";
      if (!id) continue;
      // 閘道回的是「每 token」，人看的是「每百萬」，在這裡換算一次。
      const perM = (v: unknown): number => {
        const n = Number(v);
        return Number.isFinite(n) ? n * 1_000_000 : 0;
      };
      live.push({
        modelName: typeof o.model_name === "string" ? o.model_name : "",
        backendModel: typeof params.model === "string" ? params.model : "",
        apiBase: typeof params.api_base === "string" ? params.api_base : "",
        id,
        effInputPerMTok: perM(info.input_cost_per_token),
        effOutputPerMTok: perM(info.output_cost_per_token),
        cacheReadPerMTok: Number.isFinite(Number(info.cache_read_input_token_cost)) && info.cache_read_input_token_cost != null
          ? perM(info.cache_read_input_token_cost)
          : null,
        mode: typeof info.mode === "string" ? info.mode : null,
      });
    }
    return { live, error: null };
  } catch (err) {
    return { live: [], error: connectFailure("閘道", "keys gateway", err) };
  }
}

// ── 用量（依部署 id） ─────────────────────────────────────────────────

/**
 * 每個部署的用量。日界線與 listQuotaPools 用同一個算式（台北當日），
 * 不要另外發明一套，否則同一頁上兩個「今日」會對不起來。
 *
 * 查詢失敗時回空的並登記失敗，呼叫端要先用 isLoadFailed 檢查：查不到不等於沒用過。
 */
export async function getUsageByDeployment(): Promise<Map<string, DeploymentUsage>> {
  const out = new Map<string, DeploymentUsage>();
  try {
    const client = getPool();
    // 日界線：台北當日 00:00。與 listQuotaPools 用同一個算式，不要另外發明一套，
    // 否則同一頁上兩個「今日」會對不起來。startTime 是 naive UTC、伺服器 TimeZone=UTC，
    // 直接與 timestamptz 比較是對的（2026-08-23 在正式庫確認過邊界值）。
    const DAY0 = `date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'`;
    const { rows } = await client.query(
      `SELECT model_id,
              COUNT(*) FILTER (WHERE "startTime" >= ${DAY0})::int                          AS today_calls,
              COALESCE(SUM(total_tokens) FILTER (WHERE "startTime" >= ${DAY0}), 0)::bigint AS today_tokens,
              COALESCE(SUM(spend)        FILTER (WHERE "startTime" >= ${DAY0}), 0)::float8 AS today_spend,
              COUNT(*)::int                                                                AS total_calls,
              COUNT(*) FILTER (WHERE status = 'failure')::int                              AS total_failures,
              (MAX("startTime") FILTER (WHERE status = 'success') AT TIME ZONE 'UTC')      AS last_success,
              (MAX("startTime") FILTER (WHERE status = 'failure') AT TIME ZONE 'UTC')      AS last_failure
         FROM "LiteLLM_SpendLogs"
        WHERE model_id IS NOT NULL AND model_id <> ''
        GROUP BY model_id`
    );
    for (const r of rows) {
      out.set(String(r.model_id), {
        todayCalls: Number(r.today_calls) || 0,
        todayTokens: Number(r.today_tokens) || 0,
        todaySpend: Number(r.today_spend) || 0,
        totalCalls: Number(r.total_calls) || 0,
        totalFailures: Number(r.total_failures) || 0,
        lastSuccessAt: r.last_success ? new Date(r.last_success) : null,
        lastFailureAt: r.last_failure ? new Date(r.last_failure) : null,
      });
    }
  } catch (err) {
    console.warn("[keys] getUsageByDeployment failed:", err instanceof Error ? err.message : err);
    markLoadFailed(out);
  }
  return out;
}

function mergeUsage(parts: DeploymentUsage[]): DeploymentUsage {
  const acc: DeploymentUsage = { ...EMPTY_USAGE };
  for (const p of parts) {
    acc.todayCalls += p.todayCalls;
    acc.todayTokens += p.todayTokens;
    acc.todaySpend += p.todaySpend;
    acc.totalCalls += p.totalCalls;
    acc.totalFailures += p.totalFailures;
    if (p.lastSuccessAt && (!acc.lastSuccessAt || p.lastSuccessAt > acc.lastSuccessAt)) {
      acc.lastSuccessAt = p.lastSuccessAt;
    }
    if (p.lastFailureAt && (!acc.lastFailureAt || p.lastFailureAt > acc.lastFailureAt)) {
      acc.lastFailureAt = p.lastFailureAt;
    }
  }
  return acc;
}

// ── 組裝 ─────────────────────────────────────────────────────────────

/** 把 `openrouter/*` 這種 glob 轉成前綴比對。只支援尾端一個星號，夠用。 */
function globMatches(pattern: string, value: string): boolean {
  const star = pattern.indexOf("*");
  if (star < 0) return pattern === value;
  return value.startsWith(pattern.slice(0, star));
}

export async function getKeyInventory(): Promise<KeyInventory> {
  const checkedAt = new Date();
  const [[{ entries, disabled, error: configError }, tails], { live, error: gatewayError }, usage] = await Promise.all([
    readConfig().then(async (config) => [config, await readTails(config)] as const),
    readGateway(),
    getUsageByDeployment(),
  ]);
  // 閘道啟動時（scripts/litellm-entry.py）已把「金鑰是佔位值、同組還有真金鑰」的部署拿掉，
  // 這裡用同一條規則預先算出來，對照第 N 筆時跳過它們，不然後面的部署會對錯位。
  // 尾碼表查不到的金鑰一律不跳過（查不到就不假設）。
  const skipped = skippedPlaceholderIndexes(entries, (env) => isPlaceholderTail(tails[env]));

  // 同名 model_name 底下的線上部署，維持閘道回傳的順序。
  const liveByName = new Map<string, LiveDeployment[]>();
  for (const d of live) {
    const arr = liveByName.get(d.modelName) ?? [];
    arr.push(d);
    liveByName.set(d.modelName, arr);
  }
  const claimed = new Set<string>();
  // 閘道「應該」載入幾筆。刻意不載入的不能算進來，不然只填一部分金鑰的那一組永遠對不上。
  const configCount = new Map<string, number>();
  for (const [i, e] of entries.entries()) {
    if (!skipped.has(i)) configCount.set(e.modelName, (configCount.get(e.modelName) ?? 0) + 1);
  }

  // 第一輪：非萬用字元的設定，依 yaml 順序對到閘道同名部署的第 N 筆。
  const cursor = new Map<string, number>();
  const resolved: { entry: ConfigEntry; id: string | null; notLoadedByDesign?: boolean }[] = [];
  for (const [entryIdx, e] of entries.entries()) {
    if (e.isWildcard) {
      resolved.push({ entry: e, id: null });
      continue;
    }
    if (skipped.has(entryIdx)) {
      // 金鑰還是佔位值，閘道刻意沒載入。不佔用閘道部署的順位，也不算「設定檔與線上不一致」。
      resolved.push({ entry: e, id: null, notLoadedByDesign: true });
      continue;
    }
    const arr = liveByName.get(e.modelName) ?? [];
    const i = cursor.get(e.modelName) ?? 0;
    cursor.set(e.modelName, i + 1);
    const hit = arr[i];
    if (hit) claimed.add(hit.id);
    resolved.push({ entry: e, id: hit ? hit.id : null });
  }

  // 第二輪：萬用字元設定收走「後端 model 前綴吻合、且還沒被認領」的部署。
  // openrouter-* 在閘道會被展開成 openrouter/<家族>/<模型> 一百多個名字，
  // 用 model_name 比對不會中，要比對後端 model 字串。
  const wildcardIds = new Map<number, string[]>();
  resolved.forEach((r, idx) => {
    if (!r.entry.isWildcard || !r.entry.envName) return;
    const ids: string[] = [];
    for (const d of live) {
      if (claimed.has(d.id)) continue;
      if (globMatches(r.entry.backendModel, d.backendModel)) {
        ids.push(d.id);
        claimed.add(d.id);
      }
    }
    wildcardIds.set(idx, ids);
  });

  // 依環境變數名歸戶。一把金鑰可能掛在多個模型上（GROQ_KEY_1 同時在 groq-large 與 groq-fast）。
  const byEnv = new Map<string, { rows: KeyDeployment[]; pricing: PricingType; provider: string; kind: CredentialKind; ids: Set<string> }>();
  let unloaded = 0;

  resolved.forEach((r, idx) => {
    const e = r.entry;
    if (!e.envName) return; // Vertex 走服務帳戶，另外處理
    const apiBase = live.find((d) => d.id === r.id)?.apiBase || e.apiBase || "";
    const provider = providerOfModel(e.backendModel, apiBase);
    const kind: CredentialKind = provider === "訂閱橋接" ? "bridge" : "provider";
    const cur =
      byEnv.get(e.envName) ??
      { rows: [], pricing: e.pricing, provider, kind, ids: new Set<string>() };
    if (e.isWildcard) {
      const ids = wildcardIds.get(idx) ?? [];
      const lv = ids[0] ? live.find((d) => d.id === ids[0]) : undefined;
      cur.rows.push({
        modelName: e.modelName, backendModel: e.backendModel, deploymentId: ids[0] ?? null,
        inputPerMTok: e.inputPerMTok, outputPerMTok: e.outputPerMTok,
        effInputPerMTok: lv?.effInputPerMTok ?? null,
        effOutputPerMTok: lv?.effOutputPerMTok ?? null,
        pricing: e.pricing,
      });
      ids.forEach((id) => cur.ids.add(id));
      if (ids.length === 0) unloaded += 1;
    } else {
      const lv2 = r.id ? live.find((d) => d.id === r.id) : undefined;
      cur.rows.push({
        modelName: e.modelName, backendModel: e.backendModel, deploymentId: r.id,
        inputPerMTok: e.inputPerMTok, outputPerMTok: e.outputPerMTok,
        effInputPerMTok: lv2?.effInputPerMTok ?? null,
        effOutputPerMTok: lv2?.effOutputPerMTok ?? null,
        pricing: e.pricing,
        mode: e.mode ?? lv2?.mode ?? null,
        certain: liveByName.get(e.modelName)?.length === configCount.get(e.modelName),
      });
      if (r.id) cur.ids.add(r.id);
      else if (!r.notLoadedByDesign) unloaded += 1;
    }
    // 同一把金鑰若橫跨不同計價型態（不該發生），保守取較貴的那個。
    if (cur.pricing !== e.pricing && e.pricing === "payg") cur.pricing = "payg";
    byEnv.set(e.envName, cur);
  });

  // 每個「池」（同一個 model_name 下的多把金鑰）算出第幾把。還沒填的欄位不算一把。
  const poolOf = new Map<string, { size: number; slot: number }>();
  const groupCounter = new Map<string, number>();
  for (const e of entries) {
    if (!e.envName || e.isWildcard || isPlaceholderTail(tails[e.envName])) continue;
    const n = (groupCounter.get(e.modelName) ?? 0) + 1;
    groupCounter.set(e.modelName, n);
    if (!poolOf.has(e.envName)) poolOf.set(e.envName, { size: 0, slot: n });
  }
  for (const [env, v] of poolOf) {
    const first = entries.find((e) => e.envName === env && !e.isWildcard);
    v.size = first ? (groupCounter.get(first.modelName) ?? 1) : 1;
  }

  const keys: UpstreamKeyRow[] = [...byEnv.entries()].map(([envName, v]) => {
    const pool = poolOf.get(envName);
    return {
      envName,
      provider: v.provider,
      pricing: v.pricing,
      kind: v.kind,
      deployments: v.rows,
      tail: null, // 之後由 readTails() 填
      slot: pool && pool.size > 1 ? pool.slot : null,
      poolSize: pool?.size ?? 1,
      usage: mergeUsage([...v.ids].map((id) => usage.get(id) ?? EMPTY_USAGE)),
    };
  });

  // 服務帳戶：Vertex 那些部署沒有 api_key，用的是閘道唯讀掛載的憑證檔。
  // 它是不折不扣的上游憑證，漏掉它會讓「十把金鑰」看起來就是全部。
  //
  // **要濾掉萬用部署展開出來的項目**（2026-09-21）。閘道的 /model/info 會把
  // `gemini-*` 這條萬用規則展開成 LiteLLM 自己知道的每一支 Vertex 型號
  // （model_name 直接等於後端名，例如 vertex_ai/gemini-2.0-flash），
  // 那些不是我們設定的部署，而且多半是這個 GCP 專案根本沒開通的型號。
  // 不濾的話，金鑰頁會把它們全部標成「供應商已無」——使用者看到的是
  // 「19 個要處理」，其中只有 0 個真的要處理。會跳警示的東西一旦混進雜訊，
  // 人就會開始整片略過，那比沒有警示更糟。
  //
  // 用量仍然算全部（萬用路由打出去的也是這張憑證付的錢），只有「清單與檢查」限定設定檔有寫的。
  const configNames = new Set(entries.filter((e) => !e.isWildcard).map((e) => e.modelName));
  const vertexIds = new Set<string>();
  const vertexModels: KeyDeployment[] = [];
  for (const d of live) {
    if (!d.backendModel.startsWith("vertex_ai/")) continue;
    vertexIds.add(d.id);
    if (!configNames.has(d.modelName)) continue;
    if (vertexModels.length < 40) {
      // 單價寫在設定檔，不在閘道的 /model/info，所以要回頭查一次。
      const ce = entries.find((e) => e.modelName === d.modelName && !e.isWildcard);
      vertexModels.push({
        modelName: d.modelName, backendModel: d.backendModel, deploymentId: d.id,
        inputPerMTok: ce?.inputPerMTok ?? null, outputPerMTok: ce?.outputPerMTok ?? null,
        effInputPerMTok: d.effInputPerMTok, effOutputPerMTok: d.effOutputPerMTok,
        pricing: ce?.pricing ?? "payg",
      });
    }
  }
  if (vertexIds.size > 0) {
    keys.push({
      envName: "GOOGLE_APPLICATION_CREDENTIALS",
      provider: "Vertex AI",
      pricing: "payg",
      kind: "service-account",
      deployments: vertexModels,
      tail: null, // 之後由 readTails() 填
      slot: null,
      poolSize: 1,
      usage: mergeUsage([...vertexIds].map((id) => usage.get(id) ?? EMPTY_USAGE)),
    });
  }

  // 排序：免費的排前面（那是要盯著看的），其次訂閱、隨用隨付，同組再依名字。
  const order: Record<PricingType, number> = { free: 0, subscription: 1, payg: 2, unknown: 3 };
  keys.sort((a, b) => order[a.pricing] - order[b.pricing] || a.envName.localeCompare(b.envName));

  for (const k of keys) k.tail = tails[k.envName] ?? null;

  return {
    ok: !configError,
    configError,
    gatewayError,
    usageFailed: isLoadFailed(usage),
    tailsFailed: isLoadFailed(tails),
    keys,
    disabledModels: disabled,
    unloaded,
    totalDeployments: live.length,
    checkedAt,
  };
}

/**
 * 免費額度的把數跟著閘道設定走（2026-09-12）。
 *
 * 使用者回饋：「免費額度應該是會隨著金鑰變動，而不是固定的」。quota_pools.key_count 是手填的，
 * 9/7 新增第 6、7 把之後沒有人去改，整池上限一直少算兩把（150 次，實際是 210 次）。
 * 這裡用金鑰盤點數「設定檔裡有幾把上游金鑰掛在這個模型組」覆寫手填值；
 * 新增或移除金鑰之後，上限自動跟著變。設定檔讀不到、或裡面沒有這個模型，才退回手填值並標成 manual 讓畫面講出來。
 *
 * 還沒填的欄位不算一把。一把都沒填時把數是 0、沒有合計上限，畫面要說「還沒填金鑰」，不是剩 0 次。
 */
export function applyActualKeyCounts(pools: QuotaPoolStatus[], inv: KeyInventory | null): QuotaPoolStatus[] {
  const ok = !!inv && !inv.configError;
  const out = pools.map((p) => {
    const slots = ok
      ? inv!.keys.filter((k) => k.kind === "provider" && k.deployments.some((d) => d.modelName === p.model_name))
      : [];
    if (slots.length === 0) return { ...p, keyCountSource: "manual" as const };
    const n = slots.filter((k) => !isPlaceholderTail(k.tail)).length;
    const poolLimitRpd = p.limit_rpd == null || n === 0 ? null : p.limit_rpd * n;
    const poolLimitTpd = p.limit_tpd == null || n === 0 ? null : p.limit_tpd * n;
    return {
      ...p,
      key_count: n,
      keyCountSource: "gateway" as const,
      poolLimitRpd,
      poolLimitTpd,
      pctRequests: poolLimitRpd ? (p.usedRequests / poolLimitRpd) * 100 : null,
      pctTokens: poolLimitTpd ? (p.usedTokens / poolLimitTpd) * 100 : null,
    };
  });
  return isLoadFailed(pools) ? markLoadFailed(out) : out;
}

/** listQuotaPools 加上「把數跟著閘道設定走」。總覽頁、免費額度 API 用這支。 */
export async function listQuotaPoolsLive(): Promise<QuotaPoolStatus[]> {
  const [pools, inv] = await Promise.all([listQuotaPools(), getKeyInventory().catch(() => null)]);
  return applyActualKeyCounts(pools, inv);
}
