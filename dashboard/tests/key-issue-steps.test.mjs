// 發金鑰的每一個步驟各失敗一次：舊金鑰要能用、不可留下不受限制的新金鑰、訊息要與實況相符。
// 閘道與資料庫都是有狀態的替身，不連任何外部服務。
import { test } from "node:test";
import assert from "node:assert/strict";
import { fake, reset, req, ctx } from "./fake-api.mjs";

const rotate = await import("../app/api/apps/[id]/rotate-key/route.ts");
const apps = await import("../app/api/apps/route.ts");
const appRoute = await import("../app/api/apps/[id]/route.ts");
// 修正前沒有這個模組；讓同一份測試也能拿去跑舊版，確認它真的會失敗。
const timing = await import("../lib/issue-key.ts").catch(() => null);
if (timing) timing.issueTiming.waitsMs = [0, 0, 0];

const MODELS = ["gemini-2.5-flash", "claude-opus-5", "expensive-x", "sub-claude"];
const UNLIMITED = "不受限制";
let keys, app, appRows, seq, faults, tooOld, before;

/**
 * faults：{ 步驟: 行為 或 [第 1 次, 第 2 次…] }。
 * before＝閘道沒做就斷線；after＝做完才斷線；reject＝閘道明確拒絕；ignore＝回成功但限制沒寫進去。
 */
function hit(step) {
  const f = faults[step];
  if (!Array.isArray(f)) return f;
  return f.shift();
}
/** 把一把金鑰改成幾分鐘前發的。 */
const age = (k, minutes) => {
  k.metadata.costscale_issued_at = new Date(Date.now() - minutes * 60_000).toISOString();
  return k;
};
/** 上一個交易沒有完成的話，把狀態還原。 */
const rollback = () => {
  if (before) before.row.status = before.status;
  before = null;
};
const refuse = (message) => Object.assign(new Error(message), { status: 400 });

function gateway(path, body) {
  if (path === "/model/info") return { data: MODELS.map((model_name) => ({ model_name })) };
  const step =
    path === "/key/generate"
      ? "generate"
      : path === "/key/delete"
        ? body.keys.includes("tok-old") ? "deleteOld" : "deleteNew"
        : body.key_alias
          ? body.key_alias.includes("-retired-") ? "renameOld" : "restoreOld"
          : body.models ? "patchLimits" : "max_budget" in body ? "patchBudget" : "seedSpend";
  const f = hit(step);
  if (f === "before") throw new Error("逾時");
  if (f === "reject") throw refuse("rejected");
  let out = { ok: true };
  if (step === "generate") {
    if ([...keys.values()].some((k) => k.key_alias === body.key_alias)) {
      throw refuse(`Key with alias '${body.key_alias}' already exists.`);
    }
    const token = `tok-new${++seq}`;
    keys.set(token, { token, models: [], aliases: {}, max_budget: null, budget_duration: null, spend: 0, ...body, ...(f === "ignore" ? { models: [], max_budget: null } : {}) });
    out = { key: `sk-new${seq}`, token };
  } else if (path === "/key/delete") {
    for (const t of body.keys) keys.delete(t);
  } else {
    const k = keys.get(body.key);
    if (!k) throw refuse("Key not found");
    if (body.key_alias && [...keys.values()].some((x) => x !== k && x.key_alias === body.key_alias)) throw refuse("already exists");
    if (f !== "ignore") Object.assign(k, body);
  }
  if (f === "after") throw new Error("逾時");
  return out;
}

const db = (step, fn) => (params, sql) => {
  const f = hit(step);
  if (f === "before") throw new Error("連線中斷");
  const rows = fn(params, sql);
  if (f === "after") throw new Error("連線中斷");
  return rows;
};

function world({ limit = 7, vkey = "tok-old", fail = {} } = {}) {
  faults = structuredClone(fail);
  tooOld = false;
  before = null;
  seq = 0;
  keys = new Map(vkey ? [["tok-old", { token: "tok-old", key_alias: "beta", models: ["gemini-2.5-flash"], aliases: { default: "gemini-2.5-flash" }, max_budget: limit, budget_duration: limit && "1mo", spend: 3 }]] : []);
  app = { id: 2, name: "beta", status: "active", vkey_id: vkey, retired_vkey_ids: [], hard_limit_usd: limit, vertex_passthrough: false, subs: [] };
  appRows = [app];
  reset({
    gateway,
    rows: [
      [/array_remove/, db("undoKey", ([id, next, old]) => {
        const row = appRows.find((a) => a.id === id && a.vkey_id === next && a.status === "active");
        return row ? [Object.assign(row, { vkey_id: old, retired_vkey_ids: [] })] : [];
      })],
      [/AS too_old/, () => (tooOld ? [{}] : [])],
      // 封存：交易取消時要還原，所以先記下原本的狀態
      [/SET name = COALESCE/, db("archive", ([id, name, , status]) => {
        const row = appRows.find((a) => a.id === id && a.name === name);
        if (!row) return [];
        before = { row, status: row.status };
        row.status = status ?? row.status;
        return [{ ...row }];
      })],
      [/^BEGIN/, () => { rollback(); return []; }],
      [/^COMMIT/, db("commit", () => { before = null; return []; })],
      [/metadata->>'app'/, db("liveKeys", ([owned, name]) =>
        [...keys.values()]
          .filter((k) => owned.includes(k.token) || k.metadata?.app === name)
          .map((k) => ({ token: k.token, metadata: k.metadata, db_now: new Date() })))],
      [/UPDATE costscale\.apps\s+SET vkey_id/, db("saveKey", ([, next, old]) => {
        if (app.vkey_id !== old || app.status !== "active") return [];
        Object.assign(app, { vkey_id: next, retired_vkey_ids: old ? [old] : [] });
        return [app];
      })],
      [/UPDATE costscale\.apps/, []],
      // 占名的金鑰能不能清掉，判斷本身在 abandoned-key.test.mjs
      [/AS has_logs/, db("facts", ([tokens]) =>
        [...keys.values()].filter((k) => tokens.includes(k.token)).map((k) => ({
          token: k.token, metadata: k.metadata, spend: k.spend ?? 0, active: false, has_logs: !!k.used, db_now: new Date(),
          owned: appRows.some((a) => [a.vkey_id, ...(a.retired_vkey_ids ?? [])].includes(k.token)),
        })))],
      [/SELECT now\(\) AS db_now/, db("dbTime", () => [{ db_now: new Date() }])],
      [/INSERT INTO costscale\.apps/, db("saveApp", ([name, , vkey_id]) => {
        appRows.push({ id: 3, name, vkey_id, status: "active" });
        return [appRows.at(-1)];
      })],
      [/FROM costscale\.apps/, () => appRows],
      // 舊版也用得到的查詢（只有模型與別名）
      [/SELECT token, models, aliases/, ([tokens]) => [...keys.values()].filter((k) => tokens.includes(k.token))],
      [/SELECT token, key_alias/, db("readKey", ([value], sql) =>
        [...keys.values()].filter((k) =>
          /key_alias = \$1/.test(sql) ? k.key_alias === value
            : /metadata::text/.test(sql) ? JSON.stringify(k.metadata ?? {}).includes(value)
              : k.token === value))],
      [/budget_reset_at/, db("resetAt", () => [{ budget_reset_at: new Date("2027-01-01T00:00:00Z") }])],
      [/SUM\("spend"\)/, [{ s: 3 }]],
    ],
  });
}

/** 閘道上除了舊金鑰以外的金鑰，寫成「模型｜上限」。 */
const newKeys = () =>
  [...keys.values()]
    .filter((k) => k.token !== "tok-old")
    .map((k) => `${k.models.length ? k.models.join(",") : UNLIMITED}｜${k.max_budget}`);
const post = async () => {
  const res = await rotate.POST(req("POST", "/x"), ctx(2));
  return { status: res.status, body: await res.json() };
};
const MOVED = ["gemini-2.5-flash｜7"];
const NONE = [];

// 失敗而且收拾乾淨：舊金鑰照用、名稱改回來、沒有新金鑰，再按一次就會成功。
const CLEAN = { status: 503, old: "beta", left: NONE, retry: 200, says: /沒有換成新金鑰.*舊金鑰照常可用，不用更換/ };
const DONE = { status: 200, old: null, left: MOVED, warning: null };

// [步驟, 哪裡失敗, 預期]
const STEPS = [
  ["全部正常", {}, DONE],
  ["改舊名：斷線，沒改", { renameOld: "before" }, { ...CLEAN, says: /什麼都沒有變動，舊金鑰照常可用/ }],
  ["改舊名：閘道拒絕", { renameOld: "reject" }, { ...CLEAN, says: /什麼都沒有變動/ }],
  ["改舊名：逾時但其實已改，要改回來", { renameOld: "after" }, CLEAN],
  ["改舊名：逾時但已改，又改不回來", { renameOld: "after", restoreOld: "before" }, { ...CLEAN, old: "retired", says: /舊金鑰照常可用.*名稱暫時是「beta-retired-\d+-[0-9a-f]{8}」，不影響使用/ }],
  ["改舊名：逾時但已改，改回也逾時但其實已改回", { renameOld: "after", restoreOld: "after" }, CLEAN],
  ["發新的：斷線，沒發", { generate: "before" }, CLEAN],
  ["發新的：閘道拒絕", { generate: "reject" }, CLEAN],
  ["發新的：逾時但其實已發出", { generate: "after" }, CLEAN],
  ["發新的：逾時已發出，第一次刪除失敗", { generate: "after", deleteNew: ["before"] }, CLEAN],
  ["發新的：逾時已發出，刪除也逾時但其實已刪", { generate: "after", deleteNew: "after" }, CLEAN],
  ["發新的：逾時已發出，而且一直刪不掉", { generate: "after", deleteNew: "before" }, {
    status: 503, old: "retired", left: MOVED, retry: 409,
    says: /舊金鑰照常可用.*新金鑰刪不掉，還留在閘道上，占住了「beta」.*請照說明頁的「到閘道的管理頁處理留下的金鑰」做.*再回來按一次.*名稱暫時是「beta-retired-/,
  }],
  ["限制：第一次沒寫進去，補寫成功", { generate: "ignore" }, DONE],
  ["限制：第一次沒寫進去，補寫逾時但其實已寫", { generate: "ignore", patchLimits: "after" }, DONE],
  ["限制：沒寫進去，補寫斷線", { generate: "ignore", patchLimits: "before" }, { ...CLEAN, says: /無法確認新金鑰的可用模型與每月硬上限已經套上.*舊金鑰照常可用/ }],
  ["限制：沒寫進去，補寫回成功但還是沒寫", { generate: "ignore", patchLimits: "ignore" }, { ...CLEAN, says: /無法確認/ }],
  // 前兩次是動手前的讀取（舊金鑰、同名檢查）
  ["限制：讀回一次失敗，第二次確認成功", { readKey: [null, null, "before"] }, DONE],
  ["限制：一直讀不回來，無從確認", { readKey: [null, null, "before", "before"] }, { ...CLEAN, says: /無法確認/ }],
  ["限制：從此都讀不到，仍要刪掉剛發的那一把", { readKey: [null, null, ...Array(20).fill("before")] }, { ...CLEAN, retry: undefined, says: /無法確認/ }],
  ["寫資料庫：失敗", { saveKey: "before" }, { ...CLEAN, says: /新金鑰存不進資料庫.*舊金鑰照常可用/ }],
  ["寫資料庫：斷線但其實已寫入，要繼續走完", { saveKey: "after" }, DONE],
  ["發新的：讀不到資料庫時間，不發", { dbTime: "before" }, { ...CLEAN, says: /暫時讀不到資料庫.*舊金鑰照常可用/ }],
  // 第 3 次是確認限制，之後是確認新金鑰還在
  ["寫資料庫之後：一直讀不到新金鑰還在不在，要改回舊的", { readKey: [null, null, null, "before", "before", "before"] }, { ...CLEAN, says: /無法確認新金鑰還在閘道上.*舊金鑰照常可用/ }],
  ["寫資料庫之後：讀一次失敗，第二次確認還在", { readKey: [null, null, null, "before"] }, DONE],
  ["寫資料庫：失敗，新金鑰又刪不掉", { saveKey: "before", deleteNew: "before" }, { status: 503, old: "retired", left: MOVED, retry: 409, says: /刪不掉.*占住了「beta」/ }],
  ["精算本月花費：讀不到歸零時間", { resetAt: "before" }, { ...DONE, warning: /每月硬上限已套到新金鑰.*US\$3/ }],
  ["精算本月花費：寫不進閘道", { seedSpend: "before" }, { ...DONE, warning: /每月硬上限已套到新金鑰/ }],
  ["撤舊的：斷線，沒撤", { deleteOld: "before" }, { ...DONE, old: "retired", warning: /舊金鑰撤銷失敗.*仍然有效/ }],
  ["撤舊的：逾時但其實已撤", { deleteOld: "after" }, DONE],
];

for (const [title, fail, want] of STEPS) {
  test(`重新簽發｜${title}`, async () => {
    world({ fail });
    const { status, body } = await post();
    assert.equal(status, want.status);

    const old = keys.get("tok-old");
    assert.equal(old ? old.key_alias.replace(/^beta-retired-\d+-[0-9a-f]{8}$/, "retired") : null, want.old, "舊金鑰的名稱（null＝已撤銷）");
    assert.deepEqual(newKeys(), want.left, "閘道上的新金鑰與它的限制");

    if (status === 200) {
      const now = keys.get(app.vkey_id);
      assert.equal(body.key, app.vkey_id.replace("tok-", "sk-"), "交給使用者的就是資料庫指著的那一把");
      assert.deepEqual([now.aliases, now.spend], [{ default: "gemini-2.5-flash" }, 3]);
      assert.deepEqual(app.retired_vkey_ids, ["tok-old"]);
      if (want.warning === null) assert.equal(body.warning, null);
      else assert.match(body.warning, want.warning);
      return;
    }
    assert.equal(body.key, undefined, "失敗時不可以交出新金鑰");
    assert.equal(app.vkey_id, "tok-old", "資料庫仍指著舊金鑰");
    assert.match(body.error, want.says);

    // 使用者再按一次（這次沒有任何故障）
    if (!want.retry) return;
    faults = {};
    const again = await post();
    assert.equal(again.status, want.retry);
    if (want.retry === 200) assert.deepEqual([keys.has("tok-old"), newKeys()], [false, MOVED]);
    else {
      assert.match(again.body.error, /剛產生、叫「beta」的金鑰.*請等兩分鐘/);
      // 過了兩分鐘再按：先清掉留下的那一把，再照常換好
      for (const k of keys.values()) if (k.metadata) age(k, 5);
      assert.equal((await post()).status, 200);
      assert.deepEqual([keys.has("tok-old"), newKeys()], [false, MOVED]);
    }
    assert.ok(keys.has(app.vkey_id), "資料庫指著的金鑰一定要存在");
  });
}

test("重新簽發｜別人的同名金鑰：不動它，也不動舊金鑰", async () => {
  world();
  keys.get("tok-old").key_alias = "beta-old-name";
  keys.set("tok-other", { token: "tok-other", key_alias: "beta", models: ["x"], aliases: {}, max_budget: 1, used: true, metadata: { costscale_issue_id: "以前的" } });
  assert.equal((await post()).status, 409);
  assert.deepEqual([keys.size, keys.get("tok-old").key_alias, fake.calls.filter((c) => c.path !== "/model/info").length], [2, "beta-old-name", 0]);
});

test("重新簽發｜查完名稱之後才冒出同名金鑰：只收自己的，別人的不刪", async () => {
  world();
  const real = fake.gateway;
  fake.gateway = (path, body) => {
    if (path === "/key/generate") keys.set("tok-other", { token: "tok-other", key_alias: "beta", models: ["x"], aliases: {}, max_budget: 1, metadata: { costscale_issue_id: "別次的" } });
    return real(path, body);
  };
  const { status, body } = await post();
  assert.equal(status, 503);
  assert.match(body.error, /有另一把金鑰也叫「beta」.*請等兩分鐘.*請照說明頁的「到閘道的管理頁處理留下的金鑰」做/);
  assert.doesNotMatch(body.error, /換一個名稱|already/);
  assert.ok(keys.has("tok-other"));
  assert.ok(keys.has("tok-old"));
});

test("重新簽發｜限制在簽發的同一次請求就帶上，另外附一次性識別碼", async () => {
  world();
  await post();
  const { metadata, ...body } = fake.calls.find((c) => c.path === "/key/generate").body;
  assert.deepEqual(body, { key_alias: "beta", models: ["gemini-2.5-flash"], aliases: { default: "gemini-2.5-flash" }, max_budget: 7, budget_duration: "1mo", spend: 3 });
  assert.deepEqual([metadata.app, metadata.rotatedFrom], ["beta", "tok-old"]);
  assert.match(metadata.costscale_issue_id, /^[0-9a-f-]{36}$/);
});

test("重新簽發｜沒有上限的軟體：不送上限，也不因此算成沒套上", async () => {
  world({ limit: null });
  assert.equal((await post()).status, 200);
  assert.deepEqual(newKeys(), ["gemini-2.5-flash｜null"]);
});

test("重新簽發｜本來就沒有金鑰的軟體：發出逾時也收乾淨", async () => {
  world({ vkey: null, limit: null, fail: { generate: "after" } });
  const { status, body } = await post();
  assert.equal(status, 503);
  assert.doesNotMatch(body.error, /舊金鑰/);
  assert.equal(keys.size, 0);
});

// ── 新增軟體 ──
const OPEN = ["claude-opus-5,expensive-x,gemini-2.5-flash｜null"];
const create = async () => {
  const res = await apps.POST(req("POST", "/api/apps", { body: { name: "新軟體" } }));
  return { status: res.status, body: await res.json() };
};
const GONE = { status: 503, left: NONE, retry: 201, says: /沒有新增軟體.*可以直接再按一次/ };

for (const [title, fail, want] of [
  ["全部正常", {}, { status: 201, left: OPEN }],
  ["發金鑰：斷線，沒發", { generate: "before" }, { ...GONE, says: /閘道沒有正常回應.*現在沒有留下金鑰.*晚一點才處理完.*請等兩分鐘再按一次/ }],
  ["發金鑰：閘道拒絕", { generate: "reject" }, GONE],
  ["發金鑰：逾時但其實已發出", { generate: "after" }, GONE],
  ["發金鑰：逾時已發出，又刪不掉", { generate: "after", deleteNew: "before" }, { status: 503, left: OPEN, retry: 409, says: /刪不掉.*占住了「新軟體」.*請照說明頁的「到閘道的管理頁處理留下的金鑰」做/ }],
  ["限制：沒寫進去，補寫成功", { generate: "ignore" }, { status: 201, left: OPEN }],
  ["限制：沒寫進去，補寫也失敗", { generate: "ignore", patchLimits: "before" }, GONE],
  ["寫資料庫：失敗", { saveApp: "before" }, { ...GONE, says: /存不進資料庫.*已經收回，可以直接再按一次/ }],
  ["寫資料庫：斷線但其實已寫入", { saveApp: "after" }, { status: 201, left: OPEN }],
]) {
  test(`新增軟體｜${title}`, async () => {
    world({ fail });
    const { status, body } = await create();
    assert.equal(status, want.status);
    assert.deepEqual(newKeys(), want.left);
    if (status === 201) {
      assert.deepEqual([body.key, body.app.vkey_id, body.aclWarning], ["sk-new1", "tok-new1", null]);
      return;
    }
    assert.equal(body.key, undefined);
    assert.equal(appRows.length, 1);
    assert.match(body.error, want.says);
    faults = {};
    assert.equal((await create()).status, want.retry);
  });
}

test("新增軟體｜名稱已經用過（資料庫或閘道上）：不發金鑰，請使用者換名稱", async () => {
  world();
  appRows.push({ id: 4, name: "新軟體", vkey_id: null, status: "archived" });
  assert.equal((await create()).status, 409);
  world();
  keys.set("tok-other", { token: "tok-other", key_alias: "新軟體", models: [], aliases: {} });
  const { status, body } = await create();
  assert.equal(status, 409);
  assert.match(body.error, /請換一個名稱/);
  assert.equal(fake.calls.length, 0);
});

/** 逾時當下查不到、訊息也回了，閘道才把金鑰寫進去。 */
async function lateKey(name) {
  world({ fail: { generate: "before" } });
  await create();
  const { body } = fake.calls.find((c) => c.path === "/key/generate");
  const key = age({ token: "tok-late", aliases: {}, max_budget: null, budget_duration: null, spend: 0, ...body, key_alias: name }, 5);
  keys.set("tok-late", key);
  faults = {};
  fake.calls.length = 0;
  return key;
}

test("新增軟體｜上次逾時的金鑰後來才冒出來：下次同名新增時自動清掉", async () => {
  await lateKey("新軟體");
  const { status, body } = await create();
  assert.deepEqual([status, body.key, keys.has("tok-late")], [201, "sk-new1", false]);
});

for (const [title, change] of [
  ["用過", (k) => { k.used = true; }],
  ["沒有我們的識別碼", (k) => { k.metadata = { app: "新軟體" }; }],
  ["資料庫有軟體指著它", (k) => { appRows.push({ id: 9, name: "別的", vkey_id: k.token, status: "active" }); }],
  ["讀不到使用紀錄", () => { faults = { facts: "before" }; }],
  ["舊版發的，沒有簽發時間", (k) => { delete k.metadata.costscale_issued_at; }],
]) {
  test(`新增軟體｜占名的金鑰不符合條件（${title}）：不刪，維持 409`, async () => {
    change(await lateKey("新軟體"));
    const { status, body } = await create();
    assert.equal(status, 409);
    assert.match(body.error, /請換一個名稱/);
    assert.deepEqual([keys.has("tok-late"), fake.calls.length], [true, 0]);
  });
}

test("新增軟體｜占名的金鑰剛產生：是另一次操作正在進行的話不能刪", async () => {
  age(await lateKey("新軟體"), 1);
  const { status, body } = await create();
  assert.equal(status, 409);
  assert.match(body.error, /請等兩分鐘/);
  assert.deepEqual([keys.has("tok-late"), fake.calls.length], [true, 0]);
});

for (const [title, how, left, says] of [
  ["閘道逾時，沒刪", "before", ["tok-late"], /閘道沒有正常回應，所以先停在這裡.*請等兩分鐘.*再按一次/],
  ["閘道逾時，其實刪了", "after", [], /閘道沒有正常回應，所以先停在這裡.*請等兩分鐘.*再按一次/],
  ["閘道拒絕", "reject", ["tok-late"], /請換一個名稱/],
]) {
  test(`新增軟體｜占名的金鑰清不掉（${title}）：停在這裡回 409，不發新的`, async () => {
    await lateKey("新軟體");
    faults = { deleteNew: how };
    const { status, body } = await create();
    assert.equal(status, 409);
    assert.match(body.error, says);
    assert.deepEqual([...keys.keys()].filter((t) => t !== "tok-old"), left);
    assert.equal(fake.calls.filter((c) => c.path === "/key/generate").length, 0);
    faults = {};
    assert.equal((await create()).status, 201, "之後再按就會成功");
  });
}

test("重新簽發｜清占名的金鑰時閘道逾時：停在這裡回 409，舊金鑰不動", async () => {
  await lateSeeded();
  faults = { deleteNew: "after" };
  const { status, body } = await post();
  assert.equal(status, 409);
  assert.match(body.error, /先停在這裡/);
  assert.equal(app.vkey_id, null);
  faults = {};
  assert.equal((await post()).status, 200);
});

// ── 發出來太久才輪到寫資料庫：可能已經被清過，不准寫 ──
test("重新簽發｜發出來超過兩分鐘才輪到寫：回 409，收掉新的，舊的照用", async () => {
  world();
  tooOld = true;
  const { status, body } = await post();
  assert.equal(status, 409);
  assert.match(body.error, /這次處理太久.*舊金鑰照常可用/);
  assert.deepEqual([newKeys(), app.vkey_id, keys.get("tok-old").key_alias], [[], "tok-old", "beta"]);
});

test("新增軟體｜發出來超過兩分鐘才輪到寫：回 409，收掉金鑰，不新增", async () => {
  world();
  tooOld = true;
  const { status, body } = await create();
  assert.equal(status, 409);
  assert.match(body.error, /這次處理太久/);
  assert.deepEqual([newKeys(), appRows.length], [[], 1]);
});

// ── 封存 ──
const archive = async () => {
  const res = await appRoute.PATCH(req("PATCH", "/x", { body: { status: "archived" } }), ctx(2));
  rollback();
  return { status: res.status, body: await res.json() };
};
const RETRY = /請過一分鐘.*再按一次封存/;

for (const [title, fail, want] of [
  ["全部正常", {}, { status: 200 }],
  ["閘道逾時但其實停用了", { deleteOld: "after" }, { status: 200 }],
  ["最後存檔斷線但其實存進去了", { commit: ["after"] }, { status: 200 }],
  ["閘道逾時，沒停用", { deleteOld: "before" }, { status: 503, alive: true, says: /沒有封存.*現在使用的這一把仍然有效.*晚一點處理完的話，這些金鑰也會失效.*請照說明頁的「檢查服務有沒有在執行」做/ }],
  ["閘道拒絕", { deleteOld: "reject" }, { status: 503, alive: true, says: /沒有封存.*現在使用的這一把仍然有效/ }],
  ["資料庫寫不進去", { archive: "before" }, { status: 503, alive: true, says: /沒有封存.*金鑰沒有動，照常可用/ }],
  ["讀不到有哪些金鑰", { liveKeys: "before" }, { status: 503, alive: true, says: /沒有封存.*金鑰沒有動，照常可用/ }],
  ["停用之後讀不回來", { liveKeys: [null, "before"] }, { status: 503, alive: false, says: /沒有封存.*不確定金鑰有沒有停用/ }],
  ["停用之後存不進資料庫", { commit: "before" }, { status: 503, alive: false, says: /金鑰已經全部停用.*不確定封存有沒有存進去/ }],
]) {
  test(`封存｜${title}`, async () => {
    world({ fail });
    const { status, body } = await archive();
    assert.equal(status, want.status);
    if (status === 200) {
      assert.deepEqual([app.status, keys.size], ["archived", 0]);
      return;
    }
    assert.deepEqual([app.status, keys.has("tok-old")], ["active", want.alive]);
    assert.match(body.error, want.says);
    assert.match(body.error, RETRY);
    faults = {};
    assert.equal((await archive()).status, 200, "再按一次就會成功");
    assert.deepEqual([app.status, keys.size], ["archived", 0]);
  });
}

test("封存｜上次沒撤掉的舊金鑰也要停用；停不掉時說清楚剩幾把", async () => {
  world();
  app.retired_vkey_ids = ["tok-r1", "已經不在的"];
  keys.set("tok-r1", { token: "tok-r1", key_alias: "beta-retired-1", models: [], aliases: {} });
  const real = fake.gateway;
  fake.gateway = (path, body) => (path === "/key/delete" ? (keys.delete("tok-old"), { ok: true }) : real(path, body));
  const { status, body } = await archive();
  assert.equal(status, 503);
  assert.match(body.error, /現在使用的這一把已經停用.*還有 1 把以前的金鑰仍然有效/);
  assert.equal(app.status, "active");
  fake.gateway = real;
  assert.equal((await archive()).status, 200);
  assert.equal(keys.size, 0);
});

test("封存｜已經封存的不能改回啟用", async () => {
  world();
  app.status = "archived";
  assert.equal((await appRoute.PATCH(req("PATCH", "/x", { body: { status: "active" } }), ctx(2))).status, 400);
});

// ── 換到一半，另一次操作先完成了 ──
/** 在指定的閘道呼叫發生時，資料庫改成指向另一把，舊金鑰也被撤掉。 */
function otherWins(path) {
  const real = fake.gateway;
  fake.gateway = (p, body) => {
    if (p === path && keys.delete("tok-old")) {
      Object.assign(app, { vkey_id: "tok-other", retired_vkey_ids: ["tok-old"] });
      keys.set("tok-other", { token: "tok-other", key_alias: "beta", models: ["x"], aliases: {} });
    }
    return real(p, body);
  };
}
for (const path of ["/key/update", "/key/generate"]) {
  test(`重新簽發｜同時有另一次操作先換好（${path}）：不說舊金鑰照常可用`, async () => {
    world();
    otherWins(path);
    const { status, body } = await post();
    assert.equal(status, 503);
    assert.match(body.error, /已經被另一次操作換掉，請用那一次拿到的新金鑰/);
    assert.doesNotMatch(body.error, /照常可用|不影響使用/);
    assert.deepEqual([...keys.keys()], ["tok-other"], "另一次操作的金鑰不能動");
  });
}

/** 第一次要寫進資料庫的前一刻，讓別的事情先發生。 */
function beforeSave(change) {
  const row = fake.rows.find(([re]) => re.source.includes("\\s+SET vkey_id"));
  const real = row[1];
  row[1] = (...args) => {
    row[1] = real;
    change();
    return real(...args);
  };
}
const TAKEN = /被另一次操作/;

for (const vkey of ["tok-old", null]) {
  test(`重新簽發｜寫進資料庫之前，另一次操作先換好（原本${vkey ? "有" : "沒有"}金鑰）：回 409，只收自己的`, async () => {
    world({ vkey, limit: null });
    beforeSave(() => {
      keys.delete("tok-old");
      Object.assign(app, { vkey_id: "tok-other" });
      keys.set("tok-other", { token: "tok-other", key_alias: "別名", models: ["x"], aliases: {} });
    });
    const { status, body } = await post();
    assert.equal(status, 409);
    assert.match(body.error, TAKEN);
    assert.equal(body.key, undefined);
    assert.deepEqual([[...keys.keys()], app.vkey_id], [["tok-other"], "tok-other"]);
  });
}

test("重新簽發｜寫進資料庫之前，軟體被封存：不把新金鑰掛上去", async () => {
  world();
  beforeSave(() => { app.status = "archived"; keys.delete("tok-old"); });
  const { status, body } = await post();
  assert.equal(status, 409);
  assert.match(body.error, /被另一次操作封存了，金鑰已經全部停用/);
  assert.doesNotMatch(body.error, /再按一次|照常可用/);
  assert.deepEqual([keys.size, app.vkey_id], [0, "tok-old"]);
});

for (const vkey of ["tok-old", null]) {
  test(`重新簽發｜剛發的金鑰在存好之前被清掉（原本${vkey ? "有" : "沒有"}金鑰）：改回原狀，回 409`, async () => {
    world({ vkey, limit: null });
    beforeSave(() => keys.delete("tok-new1"));
    const { status, body } = await post();
    assert.equal(status, 409);
    assert.match(body.error, vkey ? /被另一次操作清掉了.*舊金鑰照常可用/ : /被另一次操作清掉了/);
    assert.deepEqual([app.vkey_id, app.retired_vkey_ids, keys.get("tok-old")?.key_alias], [vkey, [], vkey ? "beta" : undefined]);
    assert.equal((await post()).status, 200, "再按一次就會成功");
    assert.ok(keys.has(app.vkey_id));
  });
}

test("重新簽發｜新金鑰不見了，資料庫又改不回去：不說成功，舊金鑰不撤", async () => {
  world({ fail: { undoKey: "before" } });
  beforeSave(() => keys.delete("tok-new1"));
  const { status, body } = await post();
  assert.equal(status, 503);
  assert.match(body.error, /沒有撤掉舊金鑰，已經在用的地方不受影響.*請照說明頁的「到閘道的管理頁處理留下的金鑰」做/);
  assert.ok(keys.has("tok-old"));
});

test("重新簽發｜寫資料庫斷線，之後一直讀不到：新金鑰可能正在用，不可以刪", async () => {
  world({ fail: { saveKey: "after" } });
  beforeSave(() => { fake.failOn = /FROM costscale\.apps WHERE id/; });
  const { status, body } = await post();
  assert.equal(status, 503);
  assert.match(body.error, /不確定新金鑰有沒有存進去/);
  assert.deepEqual([keys.has(app.vkey_id), keys.has("tok-old")], [true, true]);
  // 資料庫恢復後再按一次
  Object.assign(fake, { failOn: null });
  faults = {};
  assert.equal((await post()).status, 200);
  assert.ok(keys.has(app.vkey_id));
});

test("重新簽發｜同一毫秒內換兩次：舊金鑰的暫時名稱不會撞在一起", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  // 撤舊金鑰那一步都沒做成，兩把舊的才會同時留在閘道上
  world({ fail: { deleteOld: "before", deleteNew: "before" } });
  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 200);
  const retired = [...keys.values()].map((k) => k.key_alias).filter((a) => a.startsWith("beta-retired-"));
  assert.equal(retired.length, 2);
  assert.equal(new Set(retired).size, 2);
});

test("重新簽發｜交出去之前又被另一次操作換掉：不說成功", async () => {
  world();
  const real = fake.gateway;
  fake.gateway = (path, body) => {
    if (path === "/key/delete" && body.keys.includes("tok-old")) app.vkey_id = "tok-other";
    return real(path, body);
  };
  const { status, body } = await post();
  assert.equal(status, 409);
  assert.match(body.error, /又被另一次操作換掉/);
  assert.equal(body.key, undefined);
});

/** 沒有舊金鑰、但本月有花費的軟體，換金鑰逾時，當下查不到，後來才冒出來的那一把。 */
async function lateSeeded() {
  world({ vkey: null, fail: { generate: "before" } });
  app.retired_vkey_ids = ["更早以前的"];
  await post();
  const { body } = fake.calls.find((c) => c.path === "/key/generate");
  faults = {};
  const key = age({ token: "tok-late", budget_duration: null, ...body }, 5);
  keys.set("tok-late", key);
  return key;
}

test("重新簽發｜沒有舊金鑰、有花費：逾時留下的金鑰沒有用過，下次自動清掉", async () => {
  const key = await lateSeeded();
  assert.deepEqual([key.spend, key.metadata.rotatedFrom, key.metadata.costscale_seed_spend], [3, null, 3]);
  assert.equal((await post()).status, 200);
  assert.deepEqual([keys.has("tok-late"), keys.has(app.vkey_id)], [false, true]);
});

for (const [title, change] of [
  ["花費比帶進去的多", (k) => { k.spend = 3.5; }],
  ["有使用紀錄", (k) => { k.used = true; }],
  ["舊版發的，不知道帶了多少", (k) => { delete k.metadata.costscale_seed_spend; }],
]) {
  test(`重新簽發｜沒有舊金鑰、有花費，證明不了沒用過（${title}）：留著，並說怎麼處理`, async () => {
    change(await lateSeeded());
    const { status, body } = await post();
    assert.equal(status, 409);
    assert.match(body.error, /沒辦法確認它有沒有被用過.*請照說明頁的「到閘道的管理頁處理留下的金鑰」做，看名稱是「beta」的那把金鑰有沒有用量：沒有就刪掉它；有就先把它改成別的名稱.*再回來按一次/);
    assert.ok(keys.has("tok-late"));
  });
}

test("新增軟體｜金鑰在存好之前被清掉：軟體留著，請使用者重新簽發，不交出不能用的金鑰", async () => {
  world();
  const row = fake.rows.find(([re]) => re.source.includes("INSERT INTO"));
  const real = row[1];
  row[1] = (...args) => { keys.delete("tok-new1"); return real(...args); };
  const { status, body } = await create();
  assert.equal(status, 409);
  assert.match(body.error, /已經新增.*按重新簽發/);
  assert.deepEqual([body.key, appRows.at(-1).vkey_id], [undefined, null]);
});

test("新增軟體｜寫資料庫斷線，之後讀不到：不刪金鑰，請使用者先看清單", async () => {
  world({ fail: { saveApp: "after" } });
  const row = fake.rows.find(([re]) => re.source.includes("INSERT INTO"));
  const real = row[1];
  row[1] = (...args) => { fake.failOn = /FROM costscale\.apps/; return real(...args); };
  const { status, body } = await create();
  assert.equal(status, 503);
  assert.match(body.error, /不確定有沒有新增成功/);
  assert.ok(keys.has(appRows.at(-1).vkey_id));
});

test("重新簽發｜失敗後讀不到資料庫：說不確定，不保證舊金鑰能用", async () => {
  world({ fail: { generate: "reject" } });
  const real = fake.gateway;
  fake.gateway = (p, body) => {
    if (p === "/key/generate") fake.failOn = /FROM costscale\.apps WHERE id/;
    return real(p, body);
  };
  const { body } = await post();
  assert.match(body.error, /不確定它還能不能用/);
  assert.doesNotMatch(body.error, /照常可用/);
  assert.equal(keys.get("tok-old").key_alias, "beta", "名稱仍要改回來");
});

test("新增軟體｜資料庫讀不到：不發金鑰", async () => {
  world();
  fake.failOn = /./;
  assert.equal((await create()).status, 503);
  assert.equal(fake.calls.length, 0);
});
