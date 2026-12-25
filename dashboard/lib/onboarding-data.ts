import { getPool } from "@/lib/db/core";
import { getKeyInventory } from "@/lib/keys";
import { isLocalMode } from "@/lib/mode";
import { buildOnboarding, summarizeProviderKeys, type Onboarding, type OnboardingSignals, type Probe } from "@/lib/onboarding";
import { gatewayUrl } from "@/lib/public-urls";

/** 單一訊號最多等幾毫秒。閘道掛住時，總覽頁最多多等這麼久。 */
const PROBE_TIMEOUT_MS = 5_000;

/** 每個訊號各自查、各自降級：一個失敗，只有那一步變成「無法確認」。 */
async function probe<T>(name: string, fn: () => Promise<T>): Promise<Probe<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("查詢逾時")), PROBE_TIMEOUT_MS);
      }),
    ]);
    return { ok: true, value };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.warn(`[onboarding] ${name} 查詢失敗：${error}`);
    return { ok: false, error };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function count(sql: string): Promise<number> {
  const r = await getPool().query(sql);
  return Number(r.rows[0]?.n ?? 0);
}

async function readSuccessCalls(): Promise<number> {
  try {
    return await count(
      `SELECT COUNT(*)::int AS n
         FROM "LiteLLM_SpendLogs" s
        WHERE s.status IS DISTINCT FROM 'failure'
          AND s.api_key IN (
            SELECT vkey_id FROM costscale.apps WHERE vkey_id IS NOT NULL
            UNION
            SELECT unnest(retired_vkey_ids) FROM costscale.apps
          )`
    );
  } catch (err) {
    // 閘道第一次啟動完成後才會建這張表。表不存在（42P01）就是「還沒有任何請求」，不是查詢失敗。
    if ((err as { code?: string })?.code === "42P01") return 0;
    throw err;
  }
}

async function readFxAgeHours(): Promise<number | null> {
  const r = await getPool().query(
    `SELECT EXTRACT(EPOCH FROM (now() - MAX(fetched_at))) / 3600 AS age_h FROM costscale.fx_rates`
  );
  const v = r.rows[0]?.age_h;
  return v === null || v === undefined ? null : Number(v);
}

/** 依現況算出上手清單。不用顯示時回 null。保證不丟例外。 */
export async function loadOnboarding(force = false): Promise<Onboarding | null> {
  const [providerKeys, appCount, successCalls, fxAgeHours, subscriptionCount] = await Promise.all([
    probe("供應商金鑰", async () => summarizeProviderKeys(await getKeyInventory())),
    probe("軟體", () =>
      count(`SELECT COUNT(*)::int AS n FROM costscale.apps WHERE vkey_id IS NOT NULL OR cardinality(retired_vkey_ids) > 0`)
    ),
    probe("成功的呼叫", readSuccessCalls),
    probe("匯率更新時間", readFxAgeHours),
    probe("訂閱", () => count(`SELECT COUNT(*)::int AS n FROM costscale.subscriptions`)),
  ]);
  const signals: OnboardingSignals = { providerKeys, appCount, successCalls, fxAgeHours, subscriptionCount };
  return buildOnboarding(signals, { gatewayUrl: gatewayUrl(), local: isLocalMode(), force });
}
