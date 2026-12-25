// 讓 node --test 能直接載入 lib/db：解析 "@/..." 別名與省略的 .ts 副檔名。
// fakePg 為真時，"pg" 換成 globalThis.__FakePool；stubs 是「引用名稱 → 替身原始碼」。
import { registerHooks } from "node:module";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const asTs = (p) => (existsSync(p + ".ts") && statSync(p + ".ts").isFile() ? p + ".ts" : null);

export function installHooks({ fakePg = false, stubs = {} } = {}) {
  registerHooks({
    resolve(spec, ctx, next) {
      if (Object.hasOwn(stubs, spec)) {
        return { url: "data:text/javascript," + encodeURIComponent(stubs[spec]), shortCircuit: true };
      }
      if (fakePg && spec === "pg") {
        return { url: "data:text/javascript,export const Pool = globalThis.__FakePool;", shortCircuit: true };
      }
      let target = null;
      if (spec.startsWith("@/")) target = asTs(path.join(root, spec.slice(2)));
      else if (spec.startsWith(".") && ctx.parentURL?.startsWith("file:")) {
        target = asTs(path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), spec));
      }
      return target ? { url: pathToFileURL(target).href, format: "module-typescript", shortCircuit: true } : next(spec, ctx);
    },
  });
}
