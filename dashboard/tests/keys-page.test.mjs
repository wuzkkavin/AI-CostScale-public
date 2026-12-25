// 「金鑰與模型」整頁：用量查詢真的失敗、設定檔真的讀不到時，畫面、合計、移除視窗怎麼寫。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installHooks } from "./ts-hooks.mjs";

globalThis.__h = h;
const db = { failOn: null };
globalThis.__FakePool = class {
  on() {}
  async query(sql) {
    if (db.failOn?.test(sql)) throw new Error("模擬查詢失敗");
    return { rows: [], rowCount: 0 };
  }
};
const ui = new URL("../components/ui/index.tsx", import.meta.url).href;
installHooks({
  fakePg: true,
  stubs: {
    "next/link": "export default (p) => globalThis.__h('a', p);",
    "next/navigation": "export const usePathname = () => '/keys'; export const useRouter = () => ({ refresh() {} }); export const useSearchParams = () => new URLSearchParams();",
  },
});
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "@/components/ui") return { url: ui, shortCircuit: true };
    if (spec.endsWith(".css")) return { url: "data:text/javascript,", shortCircuit: true };
    const base = spec.startsWith("@/") ? new URL("../" + spec.slice(2), import.meta.url) : spec.startsWith("./") && ctx.parentURL?.startsWith("file:") ? new URL(spec, ctx.parentURL) : null;
    if (base && fs.existsSync(new URL(base.href + ".tsx"))) return { url: base.href + ".tsx", shortCircuit: true };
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

// 換到空的資料夾，才不會讀到真的設定檔。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keys-page-"));
const home = process.cwd();
process.chdir(dir);
process.on("exit", () => {
  process.chdir(home);
  fs.rmSync(dir, { recursive: true, force: true });
});
const config = path.join(dir, "config.yaml");
const writeConfig = (text) => fs.writeFileSync(config, text);
const twoKeys = `model_list:
  - { model_name: fast, litellm_params: { model: gemini/a, api_key: os.environ/KEY_ONE } }
  - { model_name: fast, litellm_params: { model: gemini/a, api_key: os.environ/KEY_TWO } }
`;
writeConfig(twoKeys);
let live = ["d1", "d2"];
const server = http.createServer((q, r) =>
  r.end(JSON.stringify({ data: live.map((id) => ({ model_name: "fast", litellm_params: { model: "gemini/a" }, model_info: { id } })) }))
);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
server.unref();
process.env.LITELLM_CONFIG_PATH = config;
process.env.LITELLM_BASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.LITELLM_MASTER_KEY = "test-only";
process.env.UPSTREAM_KEY_SPOOL = dir;

const { default: KeysPage } = await import("../app/(app)/keys/page.tsx");
const { default: UsageUnknownNotice } = await import("../app/(app)/keys/UsageUnknownNotice.tsx");
const { UiProvider } = await import("../components/ui/UiProvider.tsx");
const { getUsageByDeployment } = await import("../lib/keys.ts");
const { isLoadFailed } = await import("../lib/load-state.ts");

const text = (html) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
async function page() {
  const logs = [];
  const warn = console.warn;
  console.warn = (...a) => logs.push(a.map(String).join(" "));
  try {
    return { shown: text(renderToStaticMarkup(h(UiProvider, null, await KeysPage()))), logs: logs.join("\n") };
  } finally {
    console.warn = warn;
  }
}
const NEVER = /還沒用過|從未成功|從沒成功|0 次/;

test("真的沒有用過：照實寫從沒成功過", async () => {
  db.failOn = null;
  const { shown } = await page();
  assert.match(shown, /2 把從沒成功用過/);
  assert.match(shown, /從未成功/);
  assert.doesNotMatch(shown, /讀不到金鑰的用量/);
});

test("只有金鑰用量那一條查詢失敗：清單與合計都寫讀不到，不可以說成沒用過", async () => {
  db.failOn = /GROUP BY model_id/;
  const { shown } = await page();
  db.failOn = null;
  assert.doesNotMatch(shown, NEVER);
  assert.match(shown, /用量讀不到/);
  assert.match(shown, /這不代表金鑰沒有人在用/);
  assert.equal(shown.split("KEY_ONE").length > 1, true);
});

test("用量查詢失敗要登記，查到空的不登記", async () => {
  db.failOn = /GROUP BY model_id/;
  const warn = console.warn;
  console.warn = () => {};
  assert.equal(isLoadFailed(await getUsageByDeployment()), true);
  console.warn = warn;
  db.failOn = null;
  assert.equal(isLoadFailed(await getUsageByDeployment()), false);
});

test("閘道只載入一把：另一把看不出用量，不算進從沒用過", async () => {
  live = ["d1"];
  const { shown } = await page();
  live = ["d1", "d2"];
  assert.match(shown, /1 把從沒成功用過/);
  assert.match(shown, /看不出來/);
});

test("移除金鑰的確認視窗：讀不到用量要先講", () => {
  const shown = text(renderToStaticMarkup(h(UsageUnknownNotice)));
  assert.match(shown, /目前讀不到用量，無法確認有沒有人在用/);
  assert.match(shown, /先不要移除/);
  const src = fs.readFileSync(new URL("../app/(app)/keys/RemoveUpstreamKeyClient.tsx", import.meta.url), "utf8");
  assert.match(src, /usageUnknown \? <UsageUnknownNotice \/>/);
});

test("設定檔找不到或內容有錯：畫面用白話，路徑只進伺服器紀錄", async () => {
  for (const [prepare, why] of [
    [() => fs.rmSync(config), /儀表板打不開閘道的設定檔/],
    [() => writeConfig("model_list: [oops"), /閘道的設定檔內容有錯/],
    [() => writeConfig(""), /閘道的設定檔內容有錯/],
  ]) {
    prepare();
    const { shown, logs } = await page();
    writeConfig(twoKeys);
    assert.match(shown, why);
    assert.doesNotMatch(shown, /litellm-config|config\.yaml|\/app\/|還沒有任何供應商金鑰/);
    assert.ok(logs.includes("config.yaml"));
  }
});

test("這一頁不叫人去找安裝的人", async () => {
  const at = new URL("../app/(app)/keys/", import.meta.url);
  for (const f of fs.readdirSync(at)) assert.doesNotMatch(fs.readFileSync(new URL(f, at), "utf8"), /安裝這套(軟體|系統)的人|安裝的人/, f);
});
