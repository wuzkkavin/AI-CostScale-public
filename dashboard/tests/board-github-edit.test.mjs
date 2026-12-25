// 從看板編輯卡片：只動改過的欄位、別處改過不覆蓋。GitHub 與資料庫都是假的，不連網路。
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { fake, queries, req, reset } from "./fake-api.mjs";

process.env.GITHUB_TOKENS = "";
process.env.GITHUB_TOKEN = "test-token";
process.env.BOARD_PUSH_TOKEN = "test-push";
const cards = await import("../app/api/board/cards/route.ts");
const push = await import("../app/api/board/push/route.ts");
const sync = await import("../app/api/board/sync/route.ts");

/* ── 假的 GitHub：只有一個專案 me/demo ── */
let gh;
const sha = () => `sha-${gh.version}`;
const FILE = "/repos/me/demo/contents/doc/status.json";
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  assert.equal(u.host, "api.github.com", "不應該連到別的地方");
  const method = init.method ?? "GET";
  gh.calls.push(`${method} ${u.pathname}`);
  const reply = (body, status = 200) => Response.json(body, { status });
  if (u.pathname === "/user") return reply({ login: "me" });
  if (u.pathname === "/user/repos") {
    return reply([{ full_name: "me/demo", name: "demo", description: "", html_url: "", created_at: "2026-01-01", pushed_at: "2026-01-01" }]);
  }
  if (u.pathname === "/repos/me/demo") return gh.repoStatus === 200 ? reply({}) : reply({}, gh.repoStatus);
  if (u.pathname === "/repos/me/demo/commits") return reply([]);
  assert.equal(u.pathname, FILE);
  if (method === "GET") {
    if (gh.readError) return reply({ message: "boom" }, gh.readError);
    if (gh.file === null) return reply({ message: "Not Found" }, 404);
    const content = Buffer.from(gh.file).toString("base64").replace(/(.{60})/g, "$1\n");
    return reply({ type: "file", encoding: gh.encoding, content: gh.encoding === "none" ? "" : content, sha: sha() });
  }
  assert.equal(method, "PUT");
  const body = JSON.parse(init.body);
  gh.beforePut?.();
  if (gh.putError) return reply({ message: "no" }, gh.putError);
  if (gh.file !== null && !body.sha) return reply({ message: "sha wasn't supplied" }, 422);
  if (gh.file !== null && body.sha !== sha()) return reply({ message: "does not match" }, 409);
  gh.version += 1;
  gh.file = Buffer.from(body.content, "base64").toString("utf8");
  return reply({ content: { sha: sha() } });
};
const puts = () => gh.calls.filter((c) => c.startsWith("PUT")).length;
/** 別的地方改了檔案。 */
const elsewhere = (text) => {
  gh.file = text;
  gh.version += 1;
};

const BASE = {
  name: "demo", title: "示範", status: "in-progress", custom: { a: 1 }, notes: "我的備註", progress: "舊進度",
  apps: [{ name: "VS Code", role: "編輯器" }], links: [{ label: "線上", url: "https://a.invalid", pinned: true }],
  completedAt: null, ratio: 1,
};
const pretty = (o) => JSON.stringify(o, null, 2) + "\n";

/* ── 假資料庫：一個 GitHub 專案的快取，加上一張卡片 ── */
let db;
beforeEach(() => {
  gh = { file: pretty(BASE), version: 1, calls: [], repoStatus: 200, encoding: "base64" };
  db = { cache: BASE, override: null, card: null };
  reset({
    rows: [
      [/SELECT[\s\S]*FROM costscale\.board_github/, () => [{ name: "demo", description: "", status_json: db.cache, created: "2026-01-01", last_activity: null }]],
      [/UPDATE costscale\.board_github/, (p) => ((db.cache = p[1] && JSON.parse(p[1])), [])],
      [/SELECT[\s\S]*FROM costscale\.board_overrides/, () => (db.override ? [db.override] : [])],
      [/DELETE FROM costscale\.board_overrides/, () => ((db.override = null), [])],
      [/UPDATE costscale\.board_overrides/, () => ((db.override.end_date = null), [])],
      [/SELECT value FROM costscale\.settings WHERE key = 'board_tracked'/, () => [{ value: '["me/demo"]' }]],
      [/SELECT[\s\S]*FROM costscale\.board_cards/, () => (db.card ? [db.card] : [])],
    ],
  });
});

const edit = async (changes, base, id = "me/demo") => {
  const res = await cards.POST(req("POST", "/api/board/cards", { body: { id, changes, base } }));
  return { status: res.status, body: await res.json() };
};

test("只改進度：不認得的欄位、備註、順序與格式都原封不動", async () => {
  const res = await edit({ progress: "新進度" }, { progress: "舊進度" });
  assert.deepEqual(res, { status: 200, body: { ok: true, target: "github" } });
  assert.equal(gh.file, pretty(BASE).replace("舊進度", "新進度"));
  assert.deepEqual(db.cache, { ...BASE, progress: "新進度" });
});

test("原文的縮排、CRLF、BOM、結尾沒有換行、數字寫法都保留", async () => {
  const raw = '\uFEFF{\r\n\t"notes" : "甲",\r\n\t"n" : 1.50,\r\n\t"tags" : ["a", "b"],\r\n\t"todo" : [ 1,2 ]\r\n}';
  gh.file = raw;
  db.cache = { notes: "甲", n: 1.5, tags: ["a", "b"], todo: [1, 2] };
  const res = await edit({ notes: '有"引號"與\\', tags: ["a", "c"], host: "PC" }, { notes: "甲", tags: ["a", "b"], host: "" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const want = raw
    .replace('"甲"', JSON.stringify('有"引號"與\\'))
    .replace('["a", "b"]', '["a", "c"]')
    .replace("[ 1,2 ]", '[ 1,2 ],\r\n\t"host" : "PC"');
  assert.equal(gh.file, want);
});

test("快取過期：別處更新過的其他欄位不會被蓋回去", async () => {
  elsewhere(pretty({ ...BASE, notes: "別處剛寫的備註", extra: "新欄位" }));
  const res = await edit({ progress: "新進度" }, { progress: "舊進度" });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(gh.file), { ...BASE, notes: "別處剛寫的備註", extra: "新欄位", progress: "新進度" });
  assert.equal(db.cache.notes, "別處剛寫的備註", "快取也要是合併後的內容");
});

test("同一欄兩邊都改：不寫，回 409 並列出兩邊的值；再送一次就用使用者填的", async () => {
  elsewhere(pretty({ ...BASE, notes: "別處的備註" }));
  const before = gh.file;
  const res = await edit({ notes: "我改的" }, { notes: "我的備註" });
  assert.equal(res.status, 409);
  assert.equal(gh.file, before);
  assert.equal(puts(), 0);
  assert.match(res.body.error, /備註：GitHub 上現在是「別處的備註」，你填的是「我改的」/);
  assert.deepEqual(res.body.conflicts, [{ field: "notes", now: "別處的備註", theirs: "別處的備註", mine: "我改的" }]);
  assert.equal(db.cache.notes, "別處的備註");

  const again = await edit({ notes: "我改的" }, { notes: res.body.conflicts[0].now });
  assert.equal(again.status, 200);
  assert.equal(JSON.parse(gh.file).notes, "我改的");
});

test("兩邊改成一樣的內容不算衝突，也不用寫", async () => {
  elsewhere(pretty({ ...BASE, notes: "同樣" }));
  assert.equal((await edit({ notes: "同樣" }, { notes: "我的備註" })).status, 200);
  assert.equal(puts(), 0);
  assert.equal(db.cache.notes, "同樣");
});

test("讀完之後檔案又被改（sha 衝突）：重抓再合併一次", async () => {
  gh.beforePut = () => {
    gh.beforePut = null;
    elsewhere(pretty({ ...BASE, notes: "中途寫的備註" }));
  };
  assert.equal((await edit({ progress: "新進度" }, { progress: "舊進度" })).status, 200);
  assert.equal(puts(), 2);
  assert.deepEqual(JSON.parse(gh.file), { ...BASE, notes: "中途寫的備註", progress: "新進度" });
});

test("sha 衝突後發現同一欄也被改過：不寫，回 409", async () => {
  gh.beforePut = () => {
    gh.beforePut = null;
    elsewhere(pretty({ ...BASE, progress: "中途的進度" }));
  };
  const res = await edit({ progress: "新進度" }, { progress: "舊進度" });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /中途的進度/);
  assert.equal(JSON.parse(gh.file).progress, "中途的進度");
});

test("連續兩次 sha 衝突：放棄，回 409", async () => {
  gh.beforePut = () => (gh.version += 1);
  const before = gh.file;
  const res = await edit({ progress: "新進度" }, { progress: "舊進度" });
  assert.equal(res.status, 409);
  assert.equal(puts(), 2);
  assert.equal(gh.file, before);
  assert.equal(db.cache.progress, "舊進度");
});

test("最新的檔不是合法 JSON 物件、不是 UTF-8：不寫", async () => {
  for (const bad of ["{ 壞掉", "[1]", "null", "", Buffer.from([0x7b, 0xff, 0xfe, 0x7d])]) {
    gh.file = bad;
    const res = await edit({ progress: "新進度" }, { progress: "舊進度" });
    assert.equal(res.status, 422, String(bad));
    assert.match(res.body.error, /格式壞了/);
  }
  assert.equal(puts(), 0);
});

test("最新的檔讀不到：不寫，也不動快取", async () => {
  for (const patch of [{ readError: 500 }, { readError: 403 }, { encoding: "none" }, { file: null, repoStatus: 404 }]) {
    Object.assign(gh, { readError: 0, encoding: "base64" }, patch);
    const res = await edit({ progress: "新進度" }, { progress: "舊進度" });
    assert.equal(res.status, 502, JSON.stringify(patch));
    assert.match(res.body.error, /沒有儲存/);
  }
  assert.equal(puts(), 0);
  assert.deepEqual(db.cache, BASE);
});

test("GitHub 不讓寫入：說清楚，快取不變", async () => {
  gh.putError = 403;
  const res = await edit({ progress: "新進度" }, { progress: "舊進度" });
  assert.equal(res.status, 502);
  assert.match(res.body.error, /寫入權限/);
  assert.deepEqual(db.cache, BASE);
});

test("檔案不存在：第一次建立，帶齊欄位", async () => {
  gh.file = null;
  db.cache = null;
  assert.equal((await edit({ notes: "第一筆" }, { notes: "" })).status, 200);
  assert.deepEqual(JSON.parse(gh.file), {
    name: "demo", title: "demo", status: "planned", category: "", host: "", path: "", summary: "", progress: "",
    notes: "第一筆", apps: [], links: [], cycles: [{ start: "2026-01-01", end: "", note: "" }], tags: [],
    updatedAt: new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10), completedAt: null,
  });
  assert.ok(gh.file.endsWith("}\n"));
});

test("檔案有 updatedAt：寫入時更新成今天，其他字不動；沒有這個欄位的不加", async () => {
  const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  const text = pretty({ updatedAt: "2026-01-01", ...BASE });
  gh.file = text;
  db.cache = JSON.parse(text);
  assert.equal((await edit({ progress: "新進度" }, { progress: "舊進度" })).status, 200);
  assert.equal(gh.file, text.replace("2026-01-01", today).replace("舊進度", "新進度"));
  assert.equal(db.cache.updatedAt, today, "卡片的內容更新日期跟著變");

  gh.file = pretty(BASE);
  db.cache = structuredClone(BASE);
  assert.equal((await edit({ progress: "新進度" }, { progress: "舊進度" })).status, 200);
  assert.ok(!gh.file.includes("updatedAt"));
});

test("內容其實沒變：不為了更新日期而寫一次", async () => {
  const text = pretty({ ...BASE, progress: "新進度", updatedAt: "2026-01-01" });
  gh.file = text;
  assert.equal((await edit({ progress: "新進度" }, { progress: "舊進度" })).status, 200);
  assert.deepEqual([puts(), gh.file], [0, text]);
});

test("第一次建立時別處剛好也建了：不蓋掉，改成合併", async () => {
  gh.file = null;
  db.cache = null;
  gh.beforePut = () => {
    gh.beforePut = null;
    elsewhere(pretty({ name: "demo", custom: 1 }));
  };
  assert.equal((await edit({ notes: "第一筆" }, { notes: "" })).status, 200);
  assert.deepEqual(JSON.parse(gh.file), { name: "demo", custom: 1, notes: "第一筆" });
});

test("看板記得有檔、GitHub 上卻沒有了：不寫，請使用者重新整理", async () => {
  gh.file = null;
  const res = await edit({ progress: "新進度" }, { progress: "舊進度" });
  assert.equal(res.status, 409);
  assert.equal(puts(), 0);
  assert.equal(db.cache, null);
});

test("清單欄位：沒改到的項目保留看板不認得的內容", async () => {
  const res = await edit(
    { apps: ["VS Code", "Cursor"], links: [{ label: "正式站", url: "https://a.invalid" }] },
    { apps: ["VS Code"], links: [{ label: "線上", url: "https://a.invalid" }] }
  );
  assert.equal(res.status, 200);
  const now = JSON.parse(gh.file);
  assert.deepEqual(now.apps, [{ name: "VS Code", role: "編輯器" }, "Cursor"]);
  assert.deepEqual(now.links, [{ label: "正式站", url: "https://a.invalid", pinned: true }]);
});

test("手動移動過的卡：只改備註不動狀態；改狀態才寫進檔案並清掉移動紀錄", async () => {
  db.override = { status: "done", end_date: "2026-02-01" };
  assert.equal((await edit({ notes: "新" }, { notes: "我的備註" })).status, 200);
  assert.ok(db.override, "移動紀錄要留著");
  assert.equal(JSON.parse(gh.file).status, "in-progress");

  assert.equal((await edit({ status: "planned" }, { status: "done" })).status, 200);
  assert.equal(db.override, null);
  assert.equal(JSON.parse(gh.file).status, "planned");
});

test("手動移動蓋住了檔案的狀態，檔案狀態在別處改過：要問", async () => {
  db.override = { status: "in-progress", end_date: null };
  elsewhere(pretty({ ...BASE, status: "done" }));
  const res = await edit({ status: "planned" }, { status: "in-progress" });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /狀態：GitHub 上現在是「已完成」，你填的是「待設計」/);
  const again = await edit({ status: "planned" }, { status: res.body.conflicts[0].now });
  assert.equal(again.status, 200, "使用者決定後要存得進去");
  assert.equal(JSON.parse(gh.file).status, "planned");
});

test("寫進 GitHub 後看板更新失敗：說清楚，再按一次不會重複寫", async () => {
  fake.failOn = /UPDATE costscale\.board_github/;
  const res = await edit({ progress: "新進度" }, { progress: "舊進度" });
  assert.equal(res.status, 500);
  assert.match(res.body.error, /已經寫進 GitHub/);
  fake.failOn = null;
  assert.equal((await edit({ progress: "新進度" }, { progress: "舊進度" })).status, 200);
  assert.equal(puts(), 1);
  assert.equal(db.cache.progress, "新進度");
});

test("舊版頁面整張送、格式不對、不能改的欄位：400，不碰 GitHub", async () => {
  const bodies = [
    { id: "me/demo", ...BASE },
    { id: "me/demo", changes: { notes: null }, base: { notes: "x" } },
    { id: "me/demo", changes: { notes: "x" }, base: {} },
    { id: "me/demo", changes: { status: "x" }, base: { status: "done" } },
    { id: "me/demo", changes: { completedAt: "x" }, base: { completedAt: "" } },
  ];
  for (const body of bodies) {
    assert.equal((await cards.POST(req("POST", "/api/board/cards", { body }))).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(gh.calls, []);
});

test("移動 GitHub 卡片只記在看板，不寫 GitHub", async () => {
  const res = await cards.PATCH(req("PATCH", "/api/board/cards", { body: { id: "me/demo", action: "complete" } }));
  assert.equal(res.status, 200);
  assert.equal(puts(), 0);
  assert.equal((await cards.DELETE(req("DELETE", "/api/board/cards", { body: { id: "me/demo" } }))).status, 400);
});

/* ── 同步 ── */

const synced = async () => {
  const res = await sync.POST(req("POST", "/api/board/sync", { token: "test-cron-token" }));
  assert.equal(res.status, 200);
  const params = queries(/INSERT INTO costscale\.board_github/).at(-1).params;
  return { body: await res.json(), statusJson: params[6], replace: params[8] };
};

test("同步：回應格式不變；沒讀到或壞掉時留著上次的進度", async () => {
  let r = await synced();
  assert.deepEqual(r.body, { ok: true, synced: 1, tracked: 1, missing: [] });
  assert.deepEqual([JSON.parse(r.statusJson), r.replace], [BASE, true]);

  gh.file = "{ 壞掉";
  r = await synced();
  assert.deepEqual([r.replace, r.body.synced], [false, 0]);
  gh.readError = 500;
  assert.equal((await synced()).replace, false);

  Object.assign(gh, { readError: 0, file: null });
  r = await synced();
  assert.deepEqual([r.statusJson, r.replace], [null, true], "真的沒有這個檔才清掉");
});

/* ── 電腦推送的卡片 ── */

const PUSHED = { name: "pc", title: "PC", status: "in-progress", notes: "檔案備註", progress: "一", custom: 1, updatedAt: "2026-01-01" };
const COLS = ["name", "title", "status", "category", "host", "path", "summary", "progress", "notes", "apps", "links", "cycles", "tags"];
/** 推送一次，並把寫進資料庫的內容套回假的卡片。 */
const pushCard = async (project) => {
  const res = await push.POST(req("POST", "/api/board/push", { body: { token: "test-push", project } }));
  assert.deepEqual([res.status, await res.json()], [200, { ok: true, name: "pc", id: "push:pc" }]);
  const p = queries(/INSERT INTO costscale\.board_cards/).at(-1).params;
  db.card = { source: "pushed", created_at: null, raw: JSON.parse(p[15]) };
  COLS.forEach((c, i) => (db.card[c] = i >= 9 ? JSON.parse(p[i + 1]) : p[i + 1]));
  return db.card;
};
/** 在看板上編輯推送的卡片，並套回假的卡片。 */
const editCard = async (changes, base) => {
  const res = await edit(changes, base, "push:pc");
  const q = queries(/UPDATE costscale\.board_cards/).at(-1);
  if (res.status === 200 && q) {
    db.card.raw = JSON.parse(q.params[2]);
    [...q.sql.matchAll(/(\w+) = \$(\d+)/g)].forEach(([, c, n]) => {
      if (Number(n) >= 4) db.card[c] = q.params[n - 1];
    });
  }
  return res;
};

test("編輯推送的卡片：只動改過的欄位；中途又有新推送時不蓋回舊值", async () => {
  await pushCard(PUSHED);
  await pushCard({ ...PUSHED, progress: "二" });
  assert.equal((await editCard({ title: "改名" }, { title: "PC" })).status, 200);
  const q = queries(/UPDATE costscale\.board_cards/).at(-1);
  assert.match(q.sql, /SET title = \$4, updated_at/);
  assert.equal(db.card.progress, "二");
  assert.equal(db.card.raw.custom, 1);

  const res = await editCard({ progress: "我的" }, { progress: "一" });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /進度：看板上現在是「二」，你填的是「我的」/);
});

test("推送：在看板上寫的備註不會被電腦上的舊檔蓋掉，推送的新進度照樣進來", async () => {
  await pushCard(PUSHED);
  await editCard({ notes: "看板備註" }, { notes: "檔案備註" });
  let card = await pushCard({ ...PUSHED, progress: "二" });
  assert.deepEqual([card.notes, card.progress, card.raw.custom], ["看板備註", "二", 1]);
  card = await pushCard({ ...PUSHED, progress: "三" });
  assert.equal(card.notes, "看板備註", "再推一次也要留著");
  card = await pushCard({ ...PUSHED, notes: "檔案也改了", progress: "三" });
  assert.equal(card.notes, "看板備註", "兩邊都改過，留看板這份");
});

test("推送：沒在看板上改過時，跟以前一樣整份更新", async () => {
  await pushCard(PUSHED);
  const next = { ...PUSHED, notes: "檔案新備註", status: "done" };
  const card = await pushCard(next);
  assert.deepEqual([card.notes, card.status], ["檔案新備註", "done"]);
  assert.deepEqual(card.raw, next);
});

test("推送：同一份內容重推不會把移動過的狀態改回去；有新內容才照檔案", async () => {
  await pushCard(PUSHED);
  db.card.status = "done";
  assert.equal((await pushCard(PUSHED)).status, "done");
  assert.equal((await pushCard({ ...PUSHED, progress: "又開工" })).status, "in-progress");
});

test("舊版編輯過的推送卡片（不知道上次推了什麼）：至少保住備註", async () => {
  await pushCard(PUSHED);
  Object.assign(db.card, { notes: "看板備註", raw: { ...PUSHED, notes: "看板備註", id: "push:pc", source: "pushed" } });
  assert.equal((await pushCard({ ...PUSHED, progress: "二" })).notes, "看板備註");
});

test("卡片已被刪掉：不會又長出來", async () => {
  const res = await edit({ title: "x" }, { title: "PC" }, "push:pc");
  assert.equal(res.status, 404);
  assert.equal(queries(/INSERT INTO|UPDATE costscale/).length, 0);
});
