/**
 * 測試一把已經在用的供應商金鑰：請閘道用它真的問一句很短的話。
 *
 * 為什麼不只查供應商的模型清單：清單有列不代表打得通（2026-11-20 實測，免費金鑰的模型
 * 還在清單裡，連打 20 次沒有一次成功）。金鑰內容也不經過儀表板，由閘道自己去打。
 */
import { kindOfDeployment, type ModelKind } from "@/lib/model-kind";

export type KeyTestResult = {
  /** quota：金鑰有效但額度用完；model：金鑰有效但這個模型不能用；unsure：看不出來是不是金鑰的問題。 */
  verdict: "ok" | "invalid" | "quota" | "model" | "unsure";
  title: string;
  text: string;
};

/** 圖片、影片、語音一測就會真的產生內容，費用高；訂閱會用掉訂閱額度。都不提供測試。 */
const COSTLY: ModelKind[] = ["生圖", "影片", "語音", "訂閱"];
/** 測了只會回幾個字或一串數字的用途。其他用途（含以後新增的）一律不測。 */
const CHEAP_MODES = ["chat", "completion", "responses", "embedding"];

/**
 * 我們取的名稱看不出用途（例如 draw），所以實際模型與閘道認得的用途也要一起看。
 * 萬用規則不測：它沒有固定的模型，不知道會打到哪一個。
 */
export function canTest(d: { modelName: string; backendModel: string; mode?: string | null }): boolean {
  if (d.modelName.includes("*") || d.backendModel.includes("*")) return false;
  if (d.mode && !CHEAP_MODES.includes(d.mode)) return false;
  return [d.modelName, d.backendModel].every((n) => !COSTLY.includes(kindOfDeployment(n)));
}

const INVALID = /api[_ ]?key not valid|invalid[_ ]api[_ ]key|api_key_invalid|incorrect api key|invalid x-api-key|no auth credentials|user not found/i;
const NO_CREDIT = /RateLimitError|RESOURCE_EXHAUSTED|insufficient_quota|credit balance|insufficient credits|payment required/i;

/** 錯誤原文會夾帶金鑰片段與內部路徑，只留第一行，長字串一律遮掉。 */
function brief(raw: string): string {
  return raw
    .split(/\n|stack trace/i)[0]
    .replace(/litellm\./g, "")
    .replace(/(key|token|secret|password|bearer)(["'\s:=]+)\S+/gi, "$1$2…")
    .replace(/[A-Za-z0-9_\-*.]{24,}/g, "…")
    .slice(0, 160)
    .trim();
}

/** 把閘道的檢查結果換成白話。body 是 GET /health?model_id= 的內容。 */
export function judgeHealth(status: number, body: unknown): KeyTestResult {
  const b = (body ?? {}) as { healthy_endpoints?: unknown[]; unhealthy_endpoints?: { error?: unknown }[] };
  const bad = Array.isArray(b.unhealthy_endpoints) ? b.unhealthy_endpoints : [];
  const good = Array.isArray(b.healthy_endpoints) ? b.healthy_endpoints : [];
  if (good.length > 0 && bad.length === 0) {
    return { verdict: "ok", title: "測試成功", text: "供應商收下這把金鑰，模型也有回應。" };
  }
  if (bad.length === 0) {
    return {
      verdict: "unsure",
      title: "沒有測到",
      text: `閘道沒有回報結果（HTTP ${status}）。設定剛改過的話，等兩分鐘重新整理再測。`,
    };
  }
  const error = String(bad[0]?.error ?? "");
  // LiteLLM 的錯誤開頭是類別名稱。Google 對無效金鑰回 400，所以先看內容再看類別。
  if (INVALID.test(error) || /AuthenticationError|PermissionDenied/.test(error)) {
    return {
      verdict: "invalid",
      title: "供應商不接受這把金鑰",
      text: "金鑰失效、被停用，或沒有使用這個模型的權限。請到供應商後台確認，需要的話新增一把再移除這一把。",
    };
  }
  if (NO_CREDIT.test(error)) {
    return {
      verdict: "quota",
      title: "金鑰有效，但現在不能用",
      text: "供應商說額度用完，或短時間內用太多次。免費金鑰等額度重設；付費金鑰請到後台看餘額。",
    };
  }
  if (/NotFoundError|no longer available|is not found/i.test(error)) {
    return {
      verdict: "model",
      title: "這個模型打不通",
      text: "供應商找不到這個模型，多半是已經下架，或沒有開放給這把金鑰。可以在下面的「模型」按「換掉」。",
    };
  }
  return {
    verdict: "unsure",
    title: "測試失敗，但不一定是金鑰的問題",
    text: `供應商或網路暫時有狀況，過幾分鐘再測一次。${error ? `原因：${brief(error)}` : ""}`,
  };
}

/** 請閘道測一個部署。連不到閘道時丟錯，由呼叫端換成白話。 */
export async function testDeployment(deploymentId: string): Promise<KeyTestResult> {
  const base = process.env.LITELLM_BASE_URL || "http://litellm:4000";
  const r = await fetch(`${base}/health?model_id=${encodeURIComponent(deploymentId)}`, {
    headers: { Authorization: `Bearer ${process.env.LITELLM_MASTER_KEY || ""}` },
    cache: "no-store",
    signal: AbortSignal.timeout(75_000),
  });
  // 測不過時閘道回 503，內容仍然是結果，所以不看 r.ok。
  return judgeHealth(r.status, await r.json().catch(() => null));
}
