/**
 * 停用的模型。主機端 scripts/apply-upstream-key.py 停用時，在設定檔那一段的每一行前面加上
 * DISABLED_PREFIX，啟用時拿掉。純函式，不引用伺服器專用的東西。
 */

/** 要跟 apply-upstream-key.py 的 DISABLED_PREFIX 一字不差。 */
export const DISABLED_PREFIX = "#~off ";

export type DisabledModel = { modelName: string; backends: string[]; envNames: string[] };

export function parseDisabledModels(configText: string): DisabledModel[] {
  const byName = new Map<string, DisabledModel>();
  let cur: DisabledModel | null = null;
  for (const raw of configText.split(/\r?\n/)) {
    if (!raw.startsWith(DISABLED_PREFIX)) {
      // 空行的前綴會被編輯器去掉行尾空白
      if (raw.trim() && raw.trimEnd() !== DISABLED_PREFIX.trimEnd()) cur = null;
      continue;
    }
    const line = raw.slice(DISABLED_PREFIX.length);
    const name = /^ {2}- model_name:\s*['"]?([^'"\s]+)/.exec(line)?.[1];
    if (name) {
      cur = byName.get(name) ?? { modelName: name, backends: [], envNames: [] };
      byName.set(name, cur);
      continue;
    }
    if (!cur) continue;
    const backend = /^\s+model:\s*['"]?([^'"\s]+)/.exec(line)?.[1];
    if (backend && !cur.backends.includes(backend)) cur.backends.push(backend);
    const env = /^\s+api_key:\s*['"]?os\.environ\/([A-Z][A-Z0-9_]*)/.exec(line)?.[1];
    if (env && !cur.envNames.includes(env)) cur.envNames.push(env);
  }
  return [...byName.values()].sort((a, b) => a.modelName.localeCompare(b.modelName));
}

const covers = (pattern: string, name: string) =>
  pattern.includes("*") ? name.startsWith(pattern.slice(0, pattern.indexOf("*"))) : pattern === name;

/** 停用之後，這個名稱還會被哪條萬用規則接走。null＝沒有，請求會直接失敗。 */
export function wildcardFor(name: string, wildcards: string[]): string | null {
  return wildcards.filter((w) => covers(w, name)).sort((a, b) => b.length - a.length)[0] ?? null;
}

/** 金鑰可以用這個模型的軟體。沒有模型清單的金鑰什麼都能用，也算。 */
export function appsUsing(
  states: { name: string; key: { models: string[] } | null }[],
  modelName: string
): string[] {
  return states
    .filter((s) => s.key && (s.key.models.length === 0 || s.key.models.some((m) => covers(m, modelName))))
    .map((s) => s.name);
}
