/**
 * 上游金鑰要加進哪個模型，供應商必須對得上。
 * 不比對的話，Gemini 的金鑰可以被加進 Groq 的輪替，驗證照樣通過（驗的是所選供應商）。
 */
const PROVIDER_IDS = ["gemini", "openai", "anthropic", "groq", "openrouter"];

/**
 * 設定檔可以不寫前綴，只收不會認錯的命名。
 * gemini- 刻意不列：LiteLLM 把沒有前綴的 gemini 模型送到 Vertex，不是 Google AI Studio。
 */
const BARE_NAMES: [RegExp, string][] = [
  [/^(gpt-|o1|o3|o4)/, "openai"],
  [/^claude-/, "anthropic"],
];

/** 由後端模型名（例：groq/llama-x）認出可新增金鑰的供應商。認不出回 null。 */
export function providerIdOfBackend(backendModel: string | undefined): string | null {
  if (!backendModel) return null;
  if (!backendModel.includes("/")) return BARE_NAMES.find(([re]) => re.test(backendModel))?.[1] ?? null;
  const prefix = backendModel.split("/")[0];
  return PROVIDER_IDS.includes(prefix) ? prefix : null;
}

/** 不一致時回中文訊息；沒問題回 null。 */
export function providerMismatch(input: {
  provider: string;
  modelName: string;
  backendModel: string;
  newGroup: boolean;
  /** 設定檔裡這個模型名稱目前打的後端模型。 */
  groupBackends: string[];
}): string | null {
  const { provider, modelName, backendModel, newGroup, groupBackends } = input;
  if (providerIdOfBackend(backendModel) !== provider) {
    return "選的供應商和要打的模型不是同一家，請重新選一次。";
  }
  if (newGroup) {
    return groupBackends.length > 0
      ? `${modelName} 這個模型名稱已經存在。要加金鑰進去，請直接在下拉選單選它。`
      : null;
  }
  if (groupBackends.length === 0) {
    return `設定檔裡找不到 ${modelName}，請重新整理頁面後再選一次。`;
  }
  if (!groupBackends.some((b) => providerIdOfBackend(b) === provider)) {
    return `${modelName} 不是這家供應商的模型，加進去會混到別家的金鑰輪替裡。請把供應商改成和模型一致。`;
  }
  return null;
}
