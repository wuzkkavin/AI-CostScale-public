/**
 * 連線失敗的白話說法，閘道與訂閱橋接共用。
 * 原始錯誤是英文，有時還帶內部位址，只寫進伺服器紀錄，不回傳給畫面。
 */
export type ConnectProblem = "連不上" | "逾時，沒有回應" | "回應異常";

const TIMEOUT_CODES = new Set(["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

export function connectProblem(err: unknown): ConnectProblem {
  if (!(err instanceof Error)) return "連不上";
  if (err.name === "TimeoutError" || err.name === "AbortError") return "逾時，沒有回應";
  // fetch 把真正的原因放在 cause
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  if (typeof code === "string" && TIMEOUT_CODES.has(code)) return "逾時，沒有回應";
  // 有連上，但內容不是 JSON
  if (err instanceof SyntaxError) return "回應異常";
  return "連不上";
}

/** 寫一行伺服器紀錄，回傳畫面要顯示的說法。 */
export function logConnectProblem(where: string, err: unknown): ConnectProblem {
  const text = connectProblem(err);
  console.warn(`[${where}] ${text}`, err);
  return text;
}

/** 給人看的整句，例如「閘道連不上。原始錯誤寫在儀表板的執行紀錄裡。」 */
export function connectFailure(who: string, where: string, err: unknown): string {
  return `${who}${logConnectProblem(where, err)}。原始錯誤寫在儀表板的執行紀錄裡。`;
}

/** 有回應，但狀態碼不對。 */
export function badStatus(status: number): string {
  return `回應異常（HTTP ${status}）`;
}
