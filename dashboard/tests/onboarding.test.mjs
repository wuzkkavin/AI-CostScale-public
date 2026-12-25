// 上手清單：步驟判斷、三種狀態、本機模式的說法、可以直接貼上的測試指令。
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOnboarding, FALLBACK_MODEL, summarizeProviderKeys } from "../lib/onboarding.ts";

const ok = (value) => ({ ok: true, value });
const bad = (error = "connect ECONNREFUSED") => ({ ok: false, error });
const keys = (realCount, model = null) => ok({ realCount, totalCount: 12, model });
const ctx = { gatewayUrl: "https://gw.example.com/" };
const nothing = { providerKeys: keys(0), appCount: ok(0), successCalls: ok(0), fxAgeHours: ok(null), subscriptionCount: ok(0) };
const everything = { providerKeys: keys(2, "groq-fast"), appCount: ok(3), successCalls: ok(5), fxAgeHours: ok(3.5), subscriptionCount: ok(1) };
const states = (o) => o.steps.map((s) => (s.done === true ? "done" : s.done === null ? "unknown" : "todo")).join(",");
const step = (o, id) => o.steps.find((s) => s.id === id);

test("全新安裝：從放供應商金鑰開始", () => {
  const o = buildOnboarding(nothing, ctx);
  assert.equal(states(o), "todo,todo,todo,todo,todo");
  assert.equal(o.current, "key");
  assert.equal(o.doneCount, 0);
  assert.equal(o.remaining, 4, "選做的不算在沒完成的步數裡");
});

test("依完成狀況推進到第一個還沒做的步驟", () => {
  assert.equal(buildOnboarding({ ...nothing, providerKeys: keys(1) }, ctx).current, "app");
  assert.equal(buildOnboarding({ ...everything, successCalls: ok(0) }, ctx).current, "call");
  assert.equal(buildOnboarding({ ...everything, fxAgeHours: ok(30) }, ctx).current, "schedule");
  assert.equal(buildOnboarding({ ...everything, subscriptionCount: ok(0) }, ctx).current, "subscription");
});

test("全部做完就不顯示；從說明頁點回來看時照樣列出", () => {
  assert.equal(buildOnboarding(everything, ctx), null);
  const o = buildOnboarding(everything, { ...ctx, force: true });
  assert.equal(o.current, null);
  assert.equal(o.doneCount, 5);
  assert.equal(o.remaining, 0);
});

test("查不到的那一步是無法確認，其他步驟照常", () => {
  const o = buildOnboarding({ ...nothing, appCount: bad(), successCalls: bad() }, ctx);
  assert.equal(states(o), "todo,unknown,unknown,todo,todo");
  assert.match(step(o, "app").note, /查不到/);
});

test("只有查不到的步驟時不顯示，免得閘道重啟時叫設定好的人從頭再做", () => {
  assert.equal(buildOnboarding({ ...everything, providerKeys: bad("閘道逾時") }, ctx), null);
  const all = { providerKeys: bad(), appCount: bad(), successCalls: bad(), fxAgeHours: bad(), subscriptionCount: bad() };
  assert.equal(buildOnboarding(all, ctx), null);
  assert.equal(states(buildOnboarding(all, { ...ctx, force: true })), "unknown,unknown,unknown,unknown,unknown");
});

test("匯率 26 小時內算有在跑；空的與過期是兩種說法", () => {
  assert.equal(step(buildOnboarding({ ...nothing, fxAgeHours: ok(26) }, ctx), "schedule").done, true);
  assert.match(step(buildOnboarding(nothing, ctx), "schedule").note, /還沒有更新過/);
  assert.match(step(buildOnboarding({ ...nothing, fxAgeHours: ok(40) }, ctx), "schedule").note, /超過 26 小時/);
});

test("測試指令：網址、模型、編碼都正確", () => {
  const [ps, sh] = step(buildOnboarding({ ...nothing, providerKeys: keys(1, "groq-fast") }, ctx), "call").commands.map((c) => c.command);
  for (const c of [ps, sh]) {
    assert.ok(c.includes("https://gw.example.com/v1/chat/completions"));
    assert.ok(c.includes('"model":"groq-fast"'));
    assert.ok(c.includes("Bearer sk-你的金鑰"));
  }
  // Git Bash 轉送含中文的指令列會壞掉，所以 bash 版除了要替換的那一段，都要是 ASCII
  assert.ok(!/[^\x00-\x7f]/.test(sh.replace("sk-你的金鑰", "")));
  // PowerShell 的 curl 是別名、不認得 -H；中文要用 UTF-8 位元組送、用 UTF-8 讀回
  assert.ok(ps.includes("Invoke-RestMethod") && !/(^|\s)curl(\s|$)/m.test(ps) && !ps.includes(" -H "));
  assert.ok(ps.includes("[System.Text.Encoding]::UTF8.GetBytes") && ps.includes("-Encoding UTF8"));
  assert.ok(step(buildOnboarding(nothing, ctx), "call").commands[0].command.includes(`"model":"${FALLBACK_MODEL}"`));
});

test("沒設定閘道網址時不編一個假的網址，改說要填哪一行", () => {
  const call = step(buildOnboarding(nothing, { gatewayUrl: null }), "call");
  assert.deepEqual(call.commands, []);
  assert.match(call.note, /PUBLIC_GATEWAY_URL/);
  assert.doesNotMatch(JSON.stringify(call), /https?:\/\//);
});

test("本機模式：教設定工具與排程容器，不叫人去主機", () => {
  const o = buildOnboarding(nothing, { ...ctx, local: true });
  assert.ok(step(o, "key").commands.some((c) => c.command.includes("docker-compose.setup.yml")));
  assert.match(step(o, "key").note, /新增 AI 金鑰/);
  assert.ok(step(o, "schedule").commands.some((c) => c.command.includes("logs --tail 50 scheduler")));
  assert.doesNotMatch(JSON.stringify(o), /INSTALL\.md 第 7 節|crontab|到主機/);
  assert.match(step(buildOnboarding({ ...nothing, fxAgeHours: ok(40) }, { ...ctx, local: true }), "schedule").note, /Docker Desktop/);
  const vps = buildOnboarding(nothing, ctx);
  assert.match(step(vps, "key").note, /新增供應商金鑰/);
  assert.match(step(vps, "schedule").note, /INSTALL\.md 第 7 節/);
});

test("說明文字沒有模糊詞", () => {
  for (const local of [false, true]) {
    for (const sig of [nothing, everything, { ...nothing, fxAgeHours: ok(40) }]) {
      const o = buildOnboarding(sig, { ...ctx, local, force: true });
      assert.doesNotMatch(o.steps.map((s) => s.title + s.desc + s.note).join(""), /也許|可能|大概|通常/);
    }
  }
});

// ── 金鑰盤點 ──
const row = (envName, kind, tail, models, id = "d1") => ({ envName, kind, tail, deployments: models.map((modelName) => ({ modelName, deploymentId: id })) });
const inv = (keyRows, extra = {}) => ({ configError: null, gatewayError: null, keys: keyRows, ...extra });

test("金鑰盤點：閘道或設定檔讀不到就丟錯，變成無法確認", () => {
  assert.throws(() => summarizeProviderKeys(inv([], { gatewayError: "fetch failed" })), /閘道暫時沒回應/);
  assert.throws(() => summarizeProviderKeys(inv([], { configError: "ENOENT" })), /讀不到閘道設定/);
  assert.throws(() => summarizeProviderKeys(inv([row("GROQ_KEY_1", "provider", null, ["groq-fast"])])), /尾碼表/);
});

test("金鑰盤點：訂閱橋接與範本佔位字不算供應商金鑰", () => {
  const only = summarizeProviderKeys(inv([row("BRIDGE_TOKEN", "bridge", "7d21", ["sub-claude"]), row("GEMINI_FREE_KEY_1", "provider", "lder", ["gemini-flash-free"])]));
  assert.deepEqual(only, { realCount: 0, totalCount: 1, model: null });
  // 類別被誤判成 provider 時，仍靠變數名排除橋接
  const mixed = summarizeProviderKeys(inv([row("BRIDGE_TOKEN", "provider", "7d21", ["sub-claude"]), row("GROQ_KEY_1", "provider", "abcd", ["groq-*", "groq-fast"])]));
  assert.deepEqual(mixed, { realCount: 1, totalCount: 1, model: "groq-fast" });
});
