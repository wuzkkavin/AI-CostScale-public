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
import { skip, writeHostTails } from "./host-tails.mjs";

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
process.env.BRIDGE_HEALTH_URL = process.env.LITELLM_BASE_URL;
process.env.UPSTREAM_KEY_SPOOL = dir;

const { default: KeysPage } = await import("../app/(app)/keys/page.tsx");
const { default: RemoveKeyBody } = await import("../app/(app)/keys/RemoveKeyBody.tsx");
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

const removeBody = (usage) => text(renderToStaticMarkup(h(RemoveKeyBody, { usage, modelNames: ["fast"] })));
test("移除金鑰的確認視窗：讀不到用量要先講", () => {
  for (const usage of ["failed", "unmatched"]) {
    assert.match(removeBody(usage), /目前讀不到用量，無法確認有沒有人在用/);
    assert.match(removeBody(usage), /先不要移除/);
  }
  assert.doesNotMatch(removeBody("known"), /讀不到用量/);
});

test("移除還沒填金鑰的那一格：說不影響軟體，不說讀不到用量；閘道會重啟照樣要講", () => {
  const shown = removeBody("unfilled");
  assert.match(shown, /這一格還沒填金鑰，移除不影響軟體/);
  assert.doesNotMatch(shown, /讀不到用量|先不要移除|供應商的後台停用/);
  assert.match(shown, /閘道會重新啟動/);
});

test("還沒填金鑰的那一格：今天寫「—」，不寫看不出來、讀不到或 0 次，也沒有測試按鈕", async () => {
  const tails = path.join(dir, "_tails.json");
  fs.writeFileSync(tails, JSON.stringify({ tails: { KEY_ONE: "a1B2", KEY_TWO: "lder" } }));
  const { default: KeysPageAgain } = await import("../app/(app)/keys/page.tsx");
  const rowOf = async (name) => {
    const html = renderToStaticMarkup(h(UiProvider, null, await KeysPageAgain()));
    return text(html.split("<tr").find((r) => r.includes(`<code>${name}</code>`)).replace(/<\/td>/g, "｜"));
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    // 閘道兩格都載入、少載一格、用量查詢失敗，三種情況都一樣
    for (const [ids, failOn] of [[["d1", "d2"], null], [["d1"], null], [["d1", "d2"], /GROUP BY model_id/]]) {
      live = ids;
      db.failOn = failOn;
      const row = await rowOf("KEY_TWO");
      assert.match(row, /還沒填金鑰/);
      assert.match(row, /fast｜—｜—｜/);
      assert.doesNotMatch(row, /看不出來|讀不到|0 次|從未成功|測試/);
    }
    // 有填的那一把，真的讀不到時維持原本的寫法
    assert.match(await rowOf("KEY_ONE"), /讀不到/);
    db.failOn = null;
    live = [];
    assert.match(await rowOf("KEY_ONE"), /看不出來/);
  } finally {
    console.warn = warn;
    live = ["d1", "d2"];
    db.failOn = null;
    fs.rmSync(tails);
  }
});

/** 設定檔、金鑰結尾、供應商清單（模型 a 三天後停用）都換掉再跑，跑完還原。 */
async function withFiles({ tails, configText = twoKeys, ids = ["d1", "d2"] }, run) {
  const entry = { provider: "gemini", ok: true, count: 1, models: ["a"], error: null };
  const files = { "_tails.json": { tails }, "_models.json": { fetchedAt: new Date().toISOString(), keys: { KEY_ONE: entry, KEY_TWO: entry }, providers: { gemini: { models: ["a"], meta: { a: { label: "", group: "文字", tags: [], stage: "ga", expires: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10), expiresFrom: "api" } } } } } };
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), JSON.stringify(body));
  writeConfig(configText);
  live = ids;
  const warn = console.warn;
  console.warn = () => {};
  try {
    await run();
  } finally {
    console.warn = warn;
    live = ["d1", "d2"];
    writeConfig(twoKeys);
    for (const name of Object.keys(files)) fs.rmSync(path.join(dir, name));
  }
}
const render = async (node) => text(renderToStaticMarkup(h(UiProvider, null, await node)).replace(/<\/td>/g, "｜"));
const NONE = { KEY_ONE: "lder", KEY_TWO: "lder" };
const HALF = { KEY_ONE: "a1B2", KEY_TWO: "lder" };

test("模型表：一把都沒填寫不能用，不寫正常，也不列進要處理的；填一部分或看不出來的照原本判斷", async () => {
  const row = async () => {
    const html = renderToStaticMarkup(h(UiProvider, null, await KeysPage()));
    const table = html.slice(html.indexOf('id="models"'));
    const cells = table.split("<tr").slice(1).find((r) => r.includes("<code>fast</code>")).split("</td>");
    return { state: text(cells[4]), html: cells[4], todo: /個模型要處理/.test(table) };
  };
  await withFiles({ tails: NONE }, async () => {
    const r = await row();
    assert.equal(r.state.replace(/^.*?>/, ""), "不能用還沒填金鑰");
    assert.match(r.html, /keys-warn/);
    assert.equal(r.todo, false);
  });
  // 只填一部分；查不到有沒有填
  for (const tails of [HALF, {}]) {
    await withFiles({ tails }, async () => {
      const r = await row();
      assert.match(r.state, /快要停用/);
      assert.equal(r.todo, true);
    });
  }
});

test("待處理事項：一把都沒填的模型停用不提醒；有填的、看不出來的照樣提醒", async () => {
  const { listExpiringGatewayModels } = await import("../lib/upstream-models.ts");
  for (const [tails, names] of [[NONE, []], [HALF, ["fast"]], [{}, ["fast"]]]) {
    await withFiles({ tails }, async () => assert.deepEqual((await listExpiringGatewayModels(10)).map((m) => m.modelName), names));
  }
  // 同一個實際模型，沒填的名稱排在前面，也不可以蓋掉有填的那一個
  const two = twoKeys.replace("model_name: fast", "model_name: empty").replace("KEY_ONE", "KEY_NONE");
  await withFiles({ tails: { KEY_NONE: "lder", KEY_TWO: "a1B2" }, configText: two }, async () =>
    assert.deepEqual((await listExpiringGatewayModels(10)).map((m) => m.modelName), ["fast"])
  );
});

test("選模型的說明寫不能用，接入範例不預設挑它", async () => {
  const { getModelCatalog, notesOf } = await import("../lib/model-catalog.ts");
  const { exampleModel } = await import("../lib/apps-models.ts");
  await withFiles({ tails: NONE }, async () => assert.match(notesOf(await getModelCatalog()).fast, /還沒填金鑰，不能用$/));
  for (const tails of [HALF, {}]) await withFiles({ tails }, async () => assert.doesNotMatch(notesOf(await getModelCatalog()).fast, /不能用/));
  const notes = { a: "Groq · 免費額度 · 還沒填金鑰，不能用", b: "OpenAI · 隨用隨付", c: "Google AI Studio · 免費額度" };
  assert.equal(exampleModel(["a", "b", "c"], ["a", "b", "c"], notes), "c");
  assert.equal(exampleModel(["a", "b"], ["a", "b"], notes), "b");
  assert.equal(exampleModel(["a"], ["a", "b"], notes), "b");
  assert.equal(exampleModel(["a"], ["a"], notes), "a");
});

test("接入範例不預設挑專案還沒設定的 Vertex 模型；全都不能用時照原本的順序，免費的優先", async () => {
  const { getModelCatalog, notesOf } = await import("../lib/model-catalog.ts");
  const { exampleModel } = await import("../lib/apps-models.ts");
  const vertex = "  - { model_name: vx, litellm_params: { model: vertex_ai/g, vertex_project: os.environ/VERTEX_PROJECT } }\n";
  const ready = "  - { model_name: ready, litellm_params: { model: vertex_ai/g, vertex_project: my-project } }\n";
  const before = process.env.VERTEX_PROJECT;
  process.env.VERTEX_PROJECT = "";
  const pick = async (names) => exampleModel(names, names, notesOf(await getModelCatalog()));
  try {
    const free = twoKeys.replaceAll("KEY_ONE }", "KEY_ONE }, model_info: { pricing_type: free }");
    await withFiles({ tails: NONE, configText: free + vertex }, async () => {
      assert.equal(await pick(["vx", "fast"]), "fast");
      assert.equal(await pick(["vx"]), "vx");
    });
    await withFiles({ tails: NONE, configText: free + vertex + ready }, async () => assert.equal(await pick(["fast", "vx", "ready"]), "ready"));
  } finally {
    if (before === undefined) delete process.env.VERTEX_PROJECT;
    else process.env.VERTEX_PROJECT = before;
  }
});

test("整格留空又跟能用的金鑰輪流：閘道啟動時已經跳過它，寫還沒填就好，不說會失敗，也不說還沒生效", { skip }, async () => {
  const page = async () => renderToStaticMarkup(h(UiProvider, null, await KeysPage()));
  const host = (env) => writeHostTails({ config, env: `OTHER=1\n${env}`, spool: dir });
  // 主機的表不能是空的，才算可靠
  const withMaster = `${twoKeys}general_settings: { master_key: os.environ/LITELLM_MASTER_KEY }\n`;
  // 閘道只載入有填的那一把，跟 scripts/litellm-entry.py 的結果一樣
  await withFiles({ tails: {}, configText: withMaster, ids: ["d1"] }, async () => {
    for (const blank of ["KEY_TWO=", 'KEY_TWO=""', "KEY_TWO='  '", "KEY_TWO=placeholder", ""]) {
      host(`KEY_ONE=test-a1B2\n${blank}\n`);
      const html = await page();
      const row = text(html.split("<tr").find((r) => r.includes("<code>KEY_TWO</code>")));
      assert.match(row, /還沒填金鑰/, blank);
      assert.doesNotMatch(text(html), /請求失敗，請移除或填上|還沒生效/, blank);
    }
  });
});

test("沒填的是僅有的一格：一般模型叫人按停用，萬用規則不叫人按停用", async () => {
  const { onlySlotReason } = await import("../lib/keys-view.ts");
  assert.match(onlySlotReason(["fast"]), /不想用 fast，到下面的「模型」把它停用/);
  assert.doesNotMatch(onlySlotReason(["fast"]), /萬用規則/);
  const rule = onlySlotReason(["openrouter-*"]);
  assert.match(rule, /openrouter-\* 是萬用規則，不能在畫面上停用。不想用就不用處理/);
  assert.doesNotMatch(rule, /把它停用/);
  const both = onlySlotReason(["or-one", "openrouter-*"]);
  assert.match(both, /不想用 or-one，到下面的「模型」把它停用。openrouter-\* 是萬用規則/);
  // 頁面真的把這段話交給移除按鈕
  const wild = "model_list:\n  - { model_name: 'openrouter-*', litellm_params: { model: 'openrouter/*', api_key: os.environ/KEY_ONE } }\n";
  const { default: Remove } = await import("../app/(app)/keys/RemoveUpstreamKeyClient.tsx");
  const found = [];
  const walk = (n) => {
    if (Array.isArray(n)) n.forEach(walk);
    else if (n?.props) {
      if (n.type === Remove) found.push(n.props.blocked);
      walk(typeof n.type === "function" && n.type.name === "KeyTable" ? n.type(n.props) : n.props.children);
    }
  };
  await withFiles({ tails: { KEY_ONE: "lder" }, configText: wild, ids: [] }, async () => walk(await KeysPage()));
  assert.deepEqual(found, [{ reason: rule, link: { href: "/manual#remove-key", label: "看怎麼拿掉萬用規則" } }]);
});

test("說明書：沒填的格子可以移除，但只有這一格時要改按停用", () => {
  const manual = fs.readFileSync(new URL("../content/manual.md", import.meta.url), "utf8");
  const lines = manual.split("\n").filter((l) => /^\| 還沒填金鑰 \||還沒填金鑰的那一格可以直接移除/.test(l));
  assert.equal(lines.length, 2);
  for (const l of lines) assert.match(l, /只有這一格時.*改到「模型」按.*「停用」/);
});

test("通道狀態：把數只算有填的，一把都沒填的另外寫不能用", async () => {
  const { default: RoutingSection } = await import("../app/(app)/usage/RoutingSection.tsx");
  const shown = () => render(RoutingSection());
  await withFiles({ tails: NONE }, async () => {
    const s = await shown();
    assert.match(s, /還有 1 個模型還沒填金鑰，現在不能用：fast。/);
    assert.match(s, /只有一把金鑰的模型（0 個）/);
  });
  // 閘道已經拿掉沒填的那一格，載入的這一把不能再被扣掉
  await withFiles({ tails: HALF, ids: ["d1"] }, async () => {
    const s = await shown();
    assert.match(s, /只有一把金鑰的模型（1 個）/);
    assert.doesNotMatch(s, /還沒填金鑰|2 把/);
  });
  await withFiles({ tails: {} }, async () => assert.match(await shown(), /2 把/));
});

test("新增金鑰的選單：把數只算有填的，一把都沒填寫還沒填金鑰；代號照樣避開沒填的格子", async () => {
  // 視窗要按了才會開，所以直接看頁面送進去的資料，再把選單畫出來
  const optionsOf = (node) => {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) return node.map(optionsOf).find(Boolean) ?? null;
    const p = node.props ?? {};
    if (p.usedEnvNames) return p.options;
    return optionsOf(p.actions) ?? optionsOf(p.children);
  };
  const at = async (tails) => {
    let options;
    await withFiles({ tails }, async () => (options = optionsOf(await KeysPage())));
    return options.map((o) => [o.modelName, o.keyCount, o.envNames]);
  };
  const both = ["KEY_ONE", "KEY_TWO"];
  assert.deepEqual(await at(HALF), [["fast", 1, both]]);
  assert.deepEqual(await at(NONE), [["fast", 0, both]]);
  assert.deepEqual(await at({ KEY_ONE: "a1B2", KEY_TWO: "c3D4" }), [["fast", 2, both]]);
  const source = fs.readFileSync(new URL("../app/(app)/keys/AddUpstreamKeyClient.tsx", import.meta.url), "utf8");
  assert.match(source, /o\.keyCount > 0 \? `現有 \$\{o\.keyCount\} 把` : "還沒填金鑰"/);
});

test("畫面上的把數不能用格子數或部署數去算，沒填的也會被算進去", () => {
  const root = new URL("../", import.meta.url);
  const bad = [];
  for (const dir of ["app", "lib", "components"])
    for (const f of fs.readdirSync(new URL(dir, root), { recursive: true })) {
      if (!/\.tsx?$/.test(f)) continue;
      const s = fs.readFileSync(new URL(`${dir}/${f.replaceAll("\\", "/")}`, root), "utf8");
      if (/(envNames|deployments|envs|slots|[kK]eys)\.(length|size)\} ?把|\.deployments\} ?把/.test(s.replaceAll("filledKeys.length", ""))) bad.push(`${dir}/${f}`);
    }
  assert.deepEqual(bad, []);
});

test("換模型試算：一把都沒填的模型不當候選", async () => {
  const { default: SavingSection } = await import("../app/(app)/usage/SavingSection.tsx");
  const { default: ModelSwapPanel } = await import("../app/(app)/usage/ModelSwapPanel.tsx");
  /** 面板拿到的候選名稱。 */
  const names = async () => {
    const found = [];
    const walk = (n) => {
      if (Array.isArray(n)) n.forEach(walk);
      else if (n?.props) {
        if (n.type === ModelSwapPanel) found.push(...n.props.gateway.configNames);
        walk(n.props.children);
      }
    };
    walk(await SavingSection());
    return [...new Set(found)];
  };
  await withFiles({ tails: NONE }, async () => assert.deepEqual(await names(), []));
  for (const tails of [HALF, {}]) await withFiles({ tails }, async () => assert.deepEqual(await names(), ["fast"]));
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
