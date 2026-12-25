// 會動到閘道金鑰的 API：舊設定讀不到時什麼都不動，不可發出不受限制的金鑰。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fake, reset, req, ctx, queries, writes } from "./fake-api.mjs";

const load = (p) => import(`../app/api/${p}/route.ts`);
const rotate = await load("apps/[id]/rotate-key");
const subs = await load("app-subscriptions");
const resync = await load("app-subscriptions/resync");
const hardLimit = await load("apps/[id]/hard-limit");
const models = await load("apps/[id]/models");
const app = await load("apps/[id]");
const { friendlyError } = await import("../lib/apps-view.ts");

const Q = {
  apps: /FROM costscale\.apps a\s+LEFT JOIN costscale\.app_subscriptions/,
  limit: /vkey_id, COALESCE\(retired_vkey_ids.*hard_limit_usd/,
  anyApp: /FROM costscale\.apps/,
  keyModels: /SELECT token, (key_alias, )?models, aliases/,
  resetAt: /budget_reset_at/,
  spend: /SUM\("spend"\)/,
};
const GATEWAY = ["gemini-2.5-flash", "claude-opus-5", "expensive-x", "sub-claude", "sub-claude-x"];
const gateway = (path) =>
  path === "/model/info"
    ? { data: GATEWAY.map((m) => ({ model_name: m })) }
    : path === "/key/generate"
      ? { key: "sk-new", token: "tok-new" }
      : { ok: true };

/** 閘道的金鑰表：舊金鑰固定一把，新金鑰照簽發請求寫進去。逐步失敗的情形在 key-issue-steps.test.mjs。 */
const keyTable = (keyModels) => (params, sql) => {
  const issued = fake.calls.find((c) => c.path === "/key/generate")?.body;
  const all = [
    ...(keyModels === null ? [] : [{ token: "tok-old", key_alias: "beta", models: keyModels, aliases: { default: "gemini-2.5-flash" } }]),
    ...(issued ? [{ token: "tok-new", ...issued }] : []),
  ];
  if (/key_alias = \$1/.test(sql)) return all.filter((k) => k.key_alias === params[0]);
  if (/metadata::text/.test(sql)) return all.filter((k) => JSON.stringify(k.metadata ?? {}).includes(params[0]));
  return all.filter((k) => [params[0]].flat().includes(k.token));
};

function world({ keyModels = ["gemini-2.5-flash"], limit = null, vkey = "tok-old", failOn = null, gw = gateway } = {}) {
  const row = { id: 2, name: "beta", status: "active", vkey_id: vkey, retired_vkey_ids: [], hard_limit_usd: limit, vertex_passthrough: false, subs: [] };
  reset({
    failOn,
    gateway: gw,
    rows: [
      [/UPDATE costscale\.apps\s+SET vkey_id/, ([, next]) => [Object.assign(row, { vkey_id: next })]],
      [/UPDATE costscale\.apps/, [{ id: 2, name: "beta" }]],
      [/SELECT now\(\) AS db_now/, [{ db_now: new Date() }]],
      [Q.apps, [row]],
      [Q.anyApp, [row]],
      [Q.keyModels, keyTable(vkey ? keyModels : null)],
      [Q.resetAt, [{ budget_reset_at: new Date("2027-01-01T00:00:00Z") }]],
      [Q.spend, [{ s: 3 }]],
    ],
  });
}
const paths = () => writes().map((c) => c.path);
const newKeyUpdate = (field) => writes().filter((c) => c.path === "/key/update" && c.body.key === "tok-new" && field in c.body);
const issued = () => writes().find((c) => c.path === "/key/generate").body;
const doRotate = () => rotate.POST(req("POST", "/x"), ctx(2));
const setSubs = (list) => subs.POST(req("POST", "/x", { body: { appId: 2, subs: list } }));
// 名稱鎖的 BEGIN 不算寫入
const dbWrites = () => queries(/^\s*(INSERT|UPDATE|DELETE)/);

beforeEach(() => reset());

test("重新簽發：設定都讀得到時照舊權限搬過去，最後才撤舊的", async () => {
  world({ limit: 7 });
  const res = await doRotate();
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual([body.key, body.warning], ["sk-new", null]);
  assert.deepEqual(issued().models, ["gemini-2.5-flash"]);
  assert.deepEqual(issued().aliases, { default: "gemini-2.5-flash" });
  assert.deepEqual([issued().max_budget, issued().budget_duration, issued().spend], [7, "1mo", 3]);
  assert.equal(newKeyUpdate("spend")[0].body.spend, 3);
  assert.equal(paths().at(-1), "/key/delete");
});

for (const [title, failOn, limit] of [
  ["軟體清單", Q.apps, null],
  ["可用模型", Q.keyModels, null],
  ["每月硬上限", Q.limit, null],
  ["本月花費（有設上限）", Q.spend, 7],
]) {
  test(`重新簽發：讀不到${title}時回 503，不發新金鑰、不動舊金鑰`, async () => {
    world({ failOn, limit });
    const res = await doRotate();
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.key, undefined);
    assert.match(body.error, /讀不到/);
    assert.deepEqual(paths(), []);
    assert.equal(dbWrites().length, 0);
  });
}

test("重新簽發：讀不到閘道的模型清單時回 503，不動任何金鑰", async () => {
  world({
    gw: (p) => {
      if (p === "/model/info") throw new Error("逾時");
      return gateway(p);
    },
  });
  assert.equal((await doRotate()).status, 503);
  assert.deepEqual(paths(), []);
});

const confirmRotate = (body = { confirmDefaultModels: true }) => rotate.POST(req("POST", "/x", { body }), ctx(2));

test("重新簽發：確定閘道上沒有這把舊金鑰，先回 409 與代號，不發新金鑰", async () => {
  for (const body of [undefined, {}, { confirmDefaultModels: false }, { confirmDefaultModels: "true" }, null, []]) {
    world({ keyModels: null });
    const res = await (body === undefined ? doRotate() : confirmRotate(body));
    assert.equal(res.status, 409);
    const { code, error } = await res.json();
    assert.equal(code, "old_key_missing");
    assert.match(error, /舊金鑰已經不在閘道上.*變回預設清單.*訂閱額度與每月硬上限會照舊.*請重新設定可用模型/);
    assert.deepEqual(paths(), []);
  }
});

test("重新簽發：舊金鑰不在，使用者同意後照發，用預設清單，上限照舊，附提醒", async () => {
  world({ keyModels: null, limit: 7 });
  const res = await confirmRotate();
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.key, "sk-new");
  assert.match(body.warning, /請重新設定可用模型/);
  assert.deepEqual([issued().models, issued().max_budget], [["claude-opus-5", "expensive-x", "gemini-2.5-flash"], 7]);
  assert.deepEqual(paths().filter((p) => p !== "/key/update"), ["/key/generate"], "沒有舊的可以撤");
});

test("重新簽發：讀取失敗不算舊金鑰不在，就算同意了也回 503", async () => {
  for (const failOn of [Q.keyModels, Q.apps, Q.limit]) {
    world({ keyModels: null, failOn });
    const res = await confirmRotate();
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, undefined);
    assert.deepEqual(paths(), []);
  }
  world({ keyModels: null, gw: () => { throw new Error("逾時"); } });
  const res = await confirmRotate();
  assert.equal(res.status, 503);
  assert.doesNotMatch((await res.json()).error, /照常可用/);
  assert.deepEqual(paths(), []);
});

test("重新簽發：舊金鑰還在時，帶了同意也照搬原本的可用模型", async () => {
  world();
  const res = await confirmRotate();
  assert.deepEqual([res.status, issued().models, (await res.json()).warning], [200, ["gemini-2.5-flash"], null]);
});

test("改上限、改可用模型：金鑰已經不在閘道上時，請使用者先重新簽發", async () => {
  for (const put of [() => hardLimit.PUT(req("PUT", "/x", { body: { usd: 5 } }), ctx(2)), () => models.PUT(req("PUT", "/x", { body: { allowed: null } }), ctx(2))]) {
    world({ keyModels: null });
    const res = await put();
    assert.equal(res.status, 409);
    const { error } = await res.json();
    assert.match(error, /已經不在閘道上.*請先重新簽發金鑰/);
    assert.doesNotMatch(error, /安裝/);
    assert.deepEqual([paths(), dbWrites().filter((q) => /UPDATE/.test(q.sql))], [[], []]);
  }
});

test("改可用模型：閘道沒回應時說不確定，明確拒絕才說沒有接受", async () => {
  const say = async (err) => {
    world({ gw: (p) => { if (p === "/key/update") throw err; return gateway(p); } });
    const res = await models.PUT(req("PUT", "/x", { body: { allowed: null } }), ctx(2));
    assert.equal(res.status, 503);
    return (await res.json()).error;
  };
  for (const err of [new Error("fetch failed"), Object.assign(new Error("x"), { status: 502 })]) {
    const error = await say(err);
    assert.match(error, /^閘道沒有正常回應，不確定可用模型有沒有改成.*核對可用模型，再按一次「儲存可用模型」。$/);
    assert.equal(friendlyError(error), error, "畫面要原樣顯示");
  }
  assert.match(await say(Object.assign(new Error("x"), { status: 400 })), /^閘道沒有接受這次設定/);
});

test("訊息不叫人去找安裝的人；指到說明頁的段落名稱跟說明書一字不差", async () => {
  const root = new URL("../", import.meta.url);
  for (const dir of ["app", "lib", "components"]) {
    for (const f of readdirSync(new URL(dir, root), { recursive: true }).filter((x) => /\.tsx?$/.test(x))) {
      const code = readFileSync(new URL(`${dir}/${f.replaceAll("\\", "/").split("/").map(encodeURIComponent).join("/")}`, root), "utf8");
      assert.doesNotMatch(code, /找安裝(這套)?(系統|軟體)?的人/, `${dir}/${f}`);
    }
  }
  const { GATEWAY_ADMIN_HELP, CHECK_SERVICES_HELP, unprovenKeyText, leftoverText } = await import("../lib/issue-key.ts");
  const manual = readFileSync(new URL("content/manual.md", root), "utf8");
  for (const [help, anchor] of [[GATEWAY_ADMIN_HELP, "gateway-admin"], [CHECK_SERVICES_HELP, "check-services"]]) {
    const title = help.match(/^說明頁的「(.+)」$/)[1];
    assert.ok(manual.includes(`### ${title} {#${anchor}}`), title);
  }
  const texts = [unprovenKeyText("甲"), ...["left", "unknown"].map((l) => leftoverText(l, "甲")), leftoverText("late", "甲", true)];
  for (const t of texts) {
    assert.ok(t.includes(GATEWAY_ADMIN_HELP), t);
    assert.equal(friendlyError(t), t, "畫面要原樣顯示");
  }
});

test("設上限失敗的訊息全是白話，不帶閘道原文", async () => {
  const PLAIN = /budget|\*\*|\{|litellm|[A-Za-z_]{4,}/i;
  const deny = Object.assign(new Error('{"error":"budget_x"}'), { status: 400 });
  const say = async (usd, fails) => {
    let n = 0;
    world({ limit: 7, gw: (p) => { const f = p === "/key/update" ? fails[n++] : null; if (f) throw f; return gateway(p); } });
    const res = await hardLimit.PUT(req("PUT", "/x", { body: { usd } }), ctx(2));
    assert.equal(res.status, 503);
    const { error } = await res.json();
    assert.doesNotMatch(error, PLAIN);
    return error;
  };
  const lost = new Error("fetch failed");
  // 閘道沒回應：晚幾秒還是會生效，不可以說已經改回去；畫面要原樣顯示這段話
  const LATE =
    "沒有設定成功：閘道沒有正常回應。已經請閘道改回原本的上限，但剛才那次設定有晚幾秒才生效的情形。" +
    "請過一分鐘重新整理，核對「閘道上的上限」，再按一次「儲存上限」。";
  const bad = Object.assign(new Error("x"), { status: 502 });
  for (const fails of [[lost], [bad], [null, lost]]) assert.equal(await say(5, fails), LATE);
  assert.equal(friendlyError(LATE), LATE);
  assert.match(await say(5, [deny]), /閘道不接受這次的設定.*已經改回原本的設定/);
  assert.match(await say(5, [null, lost, lost]), /也不確定原本的上限有沒有改回來.*再按一次「儲存上限」.*請照說明頁的「檢查服務有沒有在執行」做/);
  assert.match(await say(5, [lost, deny]), /原本的上限也沒有改回來/);
  assert.match(await say(null, [lost]), /不確定上限有沒有解除.*再按一次「解除上限」/);
  assert.match(await say(null, [deny]), /上限沒有變動/);
  world({ limit: 7, failOn: Q.resetAt });
  const { error } = await (await hardLimit.PUT(req("PUT", "/x", { body: { usd: 5 } }), ctx(2))).json();
  assert.match(error, /讀不到閘道的每月歸零時間.*已經改回原本的設定/);
  assert.doesNotMatch(error, PLAIN);
});

test("重新簽發：讀得到但真的沒有限制，不算讀不到，照常簽發", async () => {
  world({ keyModels: [] });
  const res = await doRotate();
  assert.equal(res.status, 200);
  assert.equal((await res.json()).warning, null);
  assert.deepEqual(issued().models, ["claude-opus-5", "expensive-x", "gemini-2.5-flash"]);
  assert.equal("max_budget" in issued(), false);
});

test("重新簽發：讀得到但閘道上沒有任何非訂閱模型，照常簽發", async () => {
  world({ gw: (p) => (p === "/model/info" ? { data: [{ model_name: "sub-claude" }] } : gateway(p)) });
  assert.equal((await doRotate()).status, 200);
  assert.deepEqual(issued().models, ["gemini-2.5-flash"]);
});

test("重新簽發：本來就沒有金鑰的軟體，照常發第一把", async () => {
  world({ vkey: null });
  assert.equal((await doRotate()).status, 200);
  assert.deepEqual(paths().slice(0, 1), ["/key/generate"]);
});

test("重新簽發：發出之後才讀不到歸零時間，上限仍留在新金鑰上，計數用簽發前讀到的金額", async () => {
  world({ limit: 7, failOn: Q.resetAt });
  const res = await doRotate();
  assert.equal(res.status, 200);
  assert.deepEqual([issued().max_budget, issued().spend], [7, 3]);
  assert.match((await res.json()).warning, /每月硬上限已套到新金鑰.*先用簽發前讀到的 US\$3/);
});

test("勾訂閱：讀得到時只加訂閱，原本勾選的模型不變", async () => {
  world();
  const res = await setSubs(["sub-claude"]);
  assert.equal((await res.json()).warning, undefined);
  assert.deepEqual(writes()[0].body.models, ["gemini-2.5-flash", "sub-claude", "sub-claude-x"]);
});

for (const [title, failOn] of [["軟體清單", Q.apps], ["可用模型", Q.keyModels]]) {
  test(`勾訂閱：讀不到${title}時回 503，不儲存也不推送`, async () => {
    world({ failOn });
    assert.equal((await setSubs(["sub-claude"])).status, 503);
    assert.deepEqual(paths(), []);
    assert.equal(dbWrites().length, 0);
  });
}

test("勾訂閱：讀得到但金鑰上沒有清單，才用閘道全部的非訂閱模型", async () => {
  world({ keyModels: [] });
  await setSubs([]);
  assert.deepEqual(writes()[0].body.models, ["claude-opus-5", "expensive-x", "gemini-2.5-flash"]);
});

test("勾訂閱：金鑰上沒有清單、閘道清單又讀不到時，不把萬用樣式推上去", async () => {
  let n = 0;
  world({
    keyModels: ["sub-claude"],
    // 只有第一次讀清單失敗，後面都正常
    gw: (p) => {
      if (p === "/model/info" && n++ === 0) throw new Error("逾時");
      return gateway(p);
    },
  });
  const res = await setSubs(["sub-claude"]);
  assert.match((await res.json()).warning, /推送到閘道失敗/);
  assert.deepEqual(paths(), []);
});

test("勾訂閱：閘道上沒有這把金鑰時不推送，並回警告", async () => {
  world({ keyModels: null });
  assert.match((await (await setSubs([])).json()).warning, /找不到這把金鑰/);
  assert.deepEqual(paths(), []);
});

for (const [title, failOn] of [["軟體清單", Q.apps], ["各軟體的可用模型", Q.keyModels]]) {
  test(`重新同步：讀不到${title}時回 503，不推送、不改同步狀態`, async () => {
    world({ failOn });
    const res = await resync.POST();
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /沒有更動任何軟體/);
    assert.deepEqual(paths(), []);
    assert.equal(dbWrites().length, 0);
  });
}

test("重新同步：讀得到時照常推送", async () => {
  world();
  const res = await resync.POST();
  assert.deepEqual((await res.json()).synced, ["beta"]);
  assert.deepEqual(writes()[0].body.models, ["gemini-2.5-flash"]);
});

test("重新同步：閘道連續兩次沒有回應就停，其餘列成還沒試；有回應的失敗不算", async () => {
  const many = [1, 2, 3, 4].map((id) => ({ id, name: `app-${id}`, status: "active", vkey_id: "tok-old", retired_vkey_ids: [], hard_limit_usd: null, vertex_passthrough: false, subs: [] }));
  for (const [status, tried] of [[null, 2], [400, 4]]) {
    world({
      gw: (p) => {
        if (p !== "/key/update") return gateway(p);
        throw status ? Object.assign(new Error("拒絕"), { status }) : new Error("逾時");
      },
    });
    fake.rows.unshift([Q.apps, many], [Q.limit, ([id]) => many.filter((a) => a.id === id)]);
    const { synced, failed } = await (await resync.POST()).json();
    assert.deepEqual([synced.length, failed.length, paths().length], [0, 4, tried]);
    assert.equal(failed.filter((f) => /還沒有試，設定沒有變動/.test(f.error)).length, 4 - tried);
  }
});

// 下面三支原本就會擋，這裡鎖住
test("設上限：本期花費或歸零時間讀不到時回 503，上限還原，資料庫不變", async () => {
  for (const failOn of [Q.spend, Q.resetAt]) {
    world({ limit: 7, failOn });
    assert.equal((await hardLimit.PUT(req("PUT", "/x", { body: { usd: 5 } }), ctx(2))).status, 503);
    assert.deepEqual(writes().map((c) => c.body.max_budget), [5, 7]);
    assert.equal(dbWrites().length, 0);
  }
});

test("設定可用模型：目前的設定讀不到時回 503，不寫閘道", async () => {
  world({ failOn: Q.keyModels });
  assert.equal((await models.PUT(req("PUT", "/x", { body: { allowed: null } }), ctx(2))).status, 503);
  assert.deepEqual(paths(), []);
});

test("封存：軟體讀不到時回 503，不撤金鑰", async () => {
  world({ failOn: Q.anyApp });
  assert.equal((await app.PATCH(req("PATCH", "/x", { body: { status: "archived" } }), ctx(2))).status, 503);
  assert.deepEqual(paths(), []);
});
