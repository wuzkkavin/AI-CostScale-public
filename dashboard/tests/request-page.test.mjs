// 請求紀錄頁：匯率讀不到時台幣不顯示，但要講原因。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installHooks } from "./ts-hooks.mjs";

globalThis.__h = h;
let fxFails = false;
globalThis.__FakePool = class {
  on() {}
  async query(text) {
    if (text.includes("fx_rates")) {
      if (fxFails) throw new Error("測試：匯率讀不到");
      return { rows: [{ rate: "32", source: "test", day: "2026-12-23" }] };
    }
    if (text.includes("bool_or(tagged)")) {
      return {
        rows: [{
          feature: "feature:chat", tagged: true, calls: 2, failures: 0, prompt_tokens: 100, completion_tokens: 20,
          spend_usd: 10, apps: ["測試軟體"], last_at: "2026-12-23T00:00:00Z",
        }],
      };
    }
    return { rows: [] };
  }
};
const ui = new URL("../components/ui/index.tsx", import.meta.url).href;
installHooks({
  fakePg: true,
  stubs: {
    "next/link": "export default ({ scroll, prefetch, ...p }) => globalThis.__h('a', p);",
    "next/navigation":
      "export const usePathname = () => '/usage/requests'; export const useRouter = () => ({ push() {}, replace() {}, refresh() {} }); export const useSearchParams = () => new URLSearchParams();",
  },
});
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "@/components/ui") return { url: ui, shortCircuit: true };
    if (spec.endsWith(".css")) return { url: "data:text/javascript,", shortCircuit: true };
    if (/^\.\.?\//.test(spec) && ctx.parentURL?.endsWith(".tsx")) {
      const u = new URL(spec + ".tsx", ctx.parentURL);
      if (fs.existsSync(u)) return { url: u.href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.endsWith(".tsx")) return next(url, ctx);
    const { outputText } = ts.transpileModule(fs.readFileSync(fileURLToPath(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

const { default: RequestsPage } = await import("../app/(app)/usage/requests/page.tsx");
async function pageText() {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const html = renderToStaticMarkup(await RequestsPage({ searchParams: Promise.resolve({}) }));
    return html.replace(/<[^>]+>/g, "");
  } finally {
    console.warn = warn;
  }
}

test("匯率讀得到：美金與台幣並列，沒有多餘的提醒", async () => {
  fxFails = false;
  const text = await pageText();
  assert.match(text, /US\$10\.00/);
  assert.match(text, /約 NT\$320/);
  assert.doesNotMatch(text, /匯率讀不到/);
});

test("匯率讀不到：只留美金，並寫明原因", async () => {
  fxFails = true;
  const text = await pageText();
  assert.match(text, /US\$10\.00/);
  assert.doesNotMatch(text, /NT\$/);
  assert.match(text, /匯率讀不到，先只顯示美金/);
});
