// 使用者沒改的內容一個字都不能動：清單逐項合併、推送不清備註、撞名不共用卡片、日期不倒退、壞檔只跳過自己。
// GitHub 與資料庫都是假的，不連網路。
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { fake, queries, req, reset } from "./fake-api.mjs";

process.env.GITHUB_TOKENS = "";
process.env.GITHUB_TOKEN = "test-token";
process.env.BOARD_PUSH_TOKEN = "test-push";
const cards = await import("../app/api/board/cards/route.ts");
const push = await import("../app/api/board/push/route.ts");
const sync = await import("../app/api/board/sync/route.ts");
const merge = await import("../lib/board-merge.ts");
const { cardEdit, rebase, sendCardEdit } = await import("../lib/board-send.ts");
const { toEditable } = await import("../lib/board-view.ts");
const { getBoardData } = await import("../lib/db/board.ts");

/* ── 假的 GitHub（files）與假資料庫（cache、overrides、table） ── */
let files, putCount, cache, overrides, table;
globalThis.fetch = async (url, init = {}) => {
  const path = String(url);
  if (path === "/api/board/cards") return cards[init.method](new Request("http://test.local" + path, init));
  const u = new URL(path);
  assert.equal(u.host, "api.github.com", "不應該連到別的地方");
  if (u.pathname === "/user") return Response.json({ login: "me" });
  if (u.pathname === "/user/repos") {
    return Response.json(
      Object.keys(files).map((full_name) => ({ full_name, name: full_name.slice(3), description: "", html_url: "", created_at: "2026-01-02", pushed_at: "2026-01-02" }))
    );
  }
  const [, repo, rest] = u.pathname.match(/^\/repos\/(me\/\w+)(\/\w+)?/);
  if (rest !== "/contents") return Response.json([]);
  if (init.method !== "PUT") return Response.json({ encoding: "base64", content: Buffer.from(files[repo]).toString("base64"), sha: "s" });
  putCount++;
  files[repo] = Buffer.from(JSON.parse(init.body).content, "base64").toString("utf8");
  return Response.json({});
};

const COLS = ["name", "title", "status", "category", "host", "path", "summary", "progress", "notes", "apps", "links", "cycles", "tags"];
beforeEach(() => {
  files = {};
  putCount = 0;
  cache = {};
  overrides = {};
  table = new Map();
  const ghRow = (repo) => ({ repo, name: repo.slice(3), description: "", html_url: "", created: "2026-01-02", repo_pushed: null, last_activity: null, status_json: cache[repo], synced_at: new Date() });
  reset({
    rows: [
      [/INSERT INTO costscale\.board_github/, (p) => {
        // PostgreSQL 的 jsonb 不收 \u0000。
        if (p[6]?.includes("\\u0000")) throw Object.assign(new Error("unsupported Unicode escape sequence"), { code: "22P05" });
        if (p[8]) cache[p[0]] = JSON.parse(p[6]);
        return [];
      }],
      [/DELETE FROM costscale\.board_github/, []],
      [/UPDATE costscale\.board_github/, (p) => ((cache[p[0]] = p[1] && JSON.parse(p[1])), [])],
      [/FROM costscale\.board_github/, (p) => (p ? (p[0] in cache ? [ghRow(p[0])] : []) : Object.keys(cache).map(ghRow))],
      [/UPDATE costscale\.board_overrides SET end_date/, (p) => ((overrides[p[0]].end_date = null), [])],
      [/(INSERT INTO|DELETE FROM) costscale\.board_overrides/, []],
      [/FROM costscale\.board_overrides/, (p) => Object.values(overrides).filter((o) => !p || o.repo === p[0])],
      [/'board_tracked'/, () => [{ value: JSON.stringify(Object.keys(files)) }]],
      [/UPDATE costscale\.board_cards SET status/, (p) => (table.has(p[0]) ? [Object.assign(table.get(p[0]), { status: p[1] })] : [])],
      [/UPDATE costscale\.board_cards/, (p, sql) => {
        const row = table.get(p[0]);
        for (const [, c, n] of sql.matchAll(/(\w+) = \$(\d+)/g)) {
          if (c !== "id") row[c] = ["apps", "links", "cycles", "tags", "raw"].includes(c) ? JSON.parse(p[n - 1]) : p[n - 1];
        }
        return [];
      }],
      [/INSERT INTO costscale\.board_cards/, (p) => {
        const row = { id: p[0], source: "pushed", created_at: null, pushed_at: null, last_pushed_at: null, updated_at: p[14], raw: JSON.parse(p[15]) };
        COLS.forEach((c, i) => (row[c] = i >= 9 ? JSON.parse(p[i + 1]) : p[i + 1]));
        table.set(p[0], row);
        return [];
      }],
      [/FROM costscale\.board_cards/, (p) => [...table.values()].filter((r) => !p || [p[0]].flat().includes(r.id)).map((r) => structuredClone(r))],
    ],
  });
});

const setFile = (text) => {
  files["me/demo"] = text;
  cache["me/demo"] = JSON.parse(text);
};
const seen = async (id = "me/demo") => toEditable((await getBoardData()).projects.find((p) => p.id === id));
/** 像編輯視窗一樣：打開、改、按儲存。 */
const save = async (change, { id = "me/demo", tags } = {}) => {
  const before = await seen(id);
  const form = structuredClone(before);
  change(form);
  const edit = cardEdit(before, form, tags ?? form.tags.join(", "));
  return edit ? sendCardEdit(id, edit) : null;
};
const saved = { conflicts: null };
const add = { label: "新", url: "https://n" };

/* ── 1. 清單逐項合併 ── */

test("連結：沒有網址、用別的鍵名、只有一段字、數字寫法特別的項目，新增一個連結時原文不動", async () => {
  const list = `[
    {"memo": "重要", "label": "待補", "url": ""},
    {"href": "https://b", "name": "後台", "id": 12345678901234567890},
    "https://s",
    null,
    { "url":"https://a",  "v":1.0 }
  ]`;
  setFile(`{\n  "links": ${list},\n  "n": 1.50\n}\n`);
  assert.deepEqual(await save((c) => c.links.push(add)), saved);
  assert.equal(files["me/demo"], `{\n  "links": ${list.slice(0, -4)},\n    {"label": "新", "url": "https://n"}\n  ],\n  "n": 1.50\n}\n`);
});

test("連結：改一項、刪一項，只有那兩項變", async () => {
  setFile('{"links":[{"name":"後台","href":"https://b","k":1.0},{"label":"乙","url":"https://x","z":[1.0]},{"label":"丙","url":"https://y","z":2.0}]}');
  assert.deepEqual(await save((c) => {
    c.links[0].label = "新後台";
    c.links = c.links.filter((_, i) => i !== 1);
  }), saved);
  assert.equal(files["me/demo"], '{"links":[{"name":"新後台","href":"https://b","k":1.0},{"label":"丙","url":"https://y","z":2.0}]}');
});

test("連結：看起來一樣的兩項，刪哪一項就是哪一項；清空網址等於移除", async () => {
  setFile('{"links":[{"label":"站","url":"https://a","id":1},{"label":"站","url":"https://a","id":2},{"url":"https://c"}]}');
  await save((c) => (c.links = c.links.filter((_, i) => i !== 0)));
  assert.equal(files["me/demo"], '{"links":[{"label":"站","url":"https://a","id":2},{"url":"https://c"}]}');
  await save((c) => (c.links[1].url = " "));
  assert.equal(files["me/demo"], '{"links":[{"label":"站","url":"https://a","id":2}]}');
});

test("標籤：本身有逗號的、物件的、看不到的都留著，只加上新的", async () => {
  setFile('{"tags":["a, b", {"name":"c,d","id":7.0}, null, "甲、乙", 2026]}');
  assert.deepEqual(await save(() => {}, { tags: "a, b, c,d, 甲、乙, 2026, 新" }), saved);
  assert.equal(files["me/demo"], '{"tags":["a, b", {"name":"c,d","id":7.0}, null, "甲、乙", 2026, "新"]}');
  await save(() => {}, { tags: "a, b, 甲、乙, 2026, 新" });
  assert.equal(files["me/demo"], '{"tags":["a, b", null, "甲、乙", 2026, "新"]}');
});

test("工具：取消一個，看不到的項目留在原位", async () => {
  setFile('{"apps":[{"role":"x"},"Claude",{"name":"Code","v":1.0}]}');
  await save((c) => (c.apps = ["Code", "Cursor"]));
  assert.equal(files["me/demo"], '{"apps":[{"role":"x"},{"name":"Code","v":1.0},"Cursor"]}');
});

test("週期：純字串的項目留著，只改動到的那一段", async () => {
  setFile('{"cycles":["2026-01",{"start":"2026-02-01","id":1.0},{"start":"2026-02-01","id":2.0}]}');
  await save((c) => (c.cycles[2].note = "改"));
  assert.equal(files["me/demo"], '{"cycles":["2026-01",{"start":"2026-02-01","id":1.0},{"start":"2026-02-01","id":2.0,"note":"改"}]}');
});

test("週期：標記完成時記下的結束日，沒動到最後一段就不寫進檔案，也不清掉", async () => {
  overrides["me/demo"] = { repo: "me/demo", status: "done", end_date: "2026-03-01" };
  setFile('{"cycles":[{"start":"2026-01-01","end":"2026-01-31"},{"start":"2026-02-01"}]}');
  await save((c) => (c.cycles[0].note = "改"));
  assert.equal(files["me/demo"], '{"cycles":[{"start":"2026-01-01","end":"2026-01-31","note":"改"},{"start":"2026-02-01"}]}');
  assert.equal(overrides["me/demo"].end_date, "2026-03-01");

  await save((c) => c.cycles.push({ start: "2026-05-01", end: "", note: "" }));
  assert.deepEqual(JSON.parse(files["me/demo"]).cycles.slice(1), [{ start: "2026-02-01", end: "2026-03-01" }, { start: "2026-05-01", end: "", note: "" }]);
  assert.equal(overrides["me/demo"].end_date, null, "新的一段不能套上舊的結束日");
});

test("欄位原本不是清單：不寫，說清楚", async () => {
  const text = '{"tags":"甲、乙"}';
  setFile(text);
  await assert.rejects(save(() => {}, { tags: "新" }), /「標籤」原本的內容不是清單.*沒有儲存/);
  assert.equal(files["me/demo"], text);
});

test("連結在別處也改過：先問；再按一次用使用者填的，看不到內容的項目還在", async () => {
  setFile('{"links":[{"label":"站","url":"https://a","id":1}]}');
  const before = await seen();
  const form = { ...before, links: [...before.links, add] };
  files["me/demo"] = '{"links":[{"memo":"只有備忘"},{"label":"站","url":"https://a","id":1.0},{"label":"別處","url":"https://z"}]}';
  const r = await sendCardEdit("me/demo", cardEdit(before, form, ""));
  assert.equal(r.conflicts.length, 1);
  assert.deepEqual(await sendCardEdit("me/demo", cardEdit(rebase(before, r.conflicts), form, "")), saved);
  assert.match(files["me/demo"], /^\{"links":\[\{"memo":"只有備忘"\},\{"label":"站","url":"https:\/\/a","id":1\.0\},\{"label":"新","url":"https:\/\/n"\}\]\}$/);
});

/** 開著視窗時檔案被別人改成 text，按儲存、看到衝突、再按一次。 */
const saveTwice = async (change, text, tags) => {
  const before = await seen();
  const form = structuredClone(before);
  change(form);
  files["me/demo"] = text;
  const words = tags ?? form.tags.join(", ");
  const r = await sendCardEdit("me/demo", cardEdit(before, form, words));
  assert.equal(r.conflicts.length, 1);
  return sendCardEdit("me/demo", cardEdit(rebase(before, r.conflicts), form, words));
};
const link = (id, label = "名" + id) => `{"label":"${label}","url":"https://${id}","id":${id}}`;
const linksFile = (...list) => `{"links":[${list.join(",")}]}`;

test("衝突後再存：看不到的鍵跟著自己那一項，不會掛到別項", async () => {
  setFile(linksFile(link(0), link(1), link(2)));
  await saveTwice((c) => c.links.splice(1, 1), linksFile(link(3), link(0), link(1)));
  assert.equal(files["me/demo"], linksFile(link(0), '{"label":"名2","url":"https://2"}'));

  setFile(linksFile(link(0)));
  await saveTwice((c) => c.links.push(add), linksFile(link(0), link(3)));
  assert.equal(files["me/demo"], linksFile(link(0), '{"label":"新","url":"https://n"}'), "新加的不能帶到別人那項的鍵");

  setFile(linksFile(link(0), link(1)));
  await saveTwice((c) => (c.links[1].url = "https://改"), linksFile(link(1), link(0), link(3)));
  assert.equal(files["me/demo"], linksFile(link(0), link(1).replace("https://1", "https://改")), "改過網址的那一項還認得出來");

  setFile(linksFile(link(0), link(1)));
  await saveTwice((c) => (c.links[1].label = "我改"), linksFile(link(3), link(1, "別人改")));
  assert.equal(files["me/demo"], linksFile('{"label":"名0","url":"https://0"}', link(1, "我改")));
});

test("標籤衝突後再存：新標籤不會接收別人那一個的鍵；別處拿掉的含逗號標籤不會被切開", async () => {
  setFile('{"tags":["甲","a, b"]}');
  await saveTwice(() => {}, '{"tags":["甲",{"name":"別人","id":1}]}', "甲, a, b, 新");
  assert.equal(files["me/demo"], '{"tags":["甲","a, b","新"]}');
});

test("連結網址只收 http、https：只擋這次新增或改過網址的，原本就在的照留", async () => {
  const bad = '{"label":"舊","url":"javascript:alert(1)","id":1.0}';
  const text = linksFile(bad, '{"label":"相對","url":"/x"}', link(0));
  setFile(text);
  for (const url of ["javascript:alert(1)", "data:text/html,x", "www.example.com", "ftp://x"]) {
    await assert.rejects(save((c) => c.links.push({ label: "壞的", url })), /「壞的」的網址要用 https:\/\/ 或 http:\/\/ 開頭.*沒有儲存/);
    await assert.rejects(save((c) => (c.links[2].url = url)), /「名0」的網址/);
    const res = await cards.POST(req("POST", "/api/board/cards", { body: { name: "草稿", links: [{ label: "壞的", url }] } }));
    assert.deepEqual([res.status, table.size], [400, 0]);
  }
  assert.deepEqual([putCount, files["me/demo"]], [0, text]);
  assert.deepEqual(await save((c) => {
    c.links[0].label = "改名";
    c.links.push(add);
  }), saved);
  assert.equal(files["me/demo"], linksFile(bad.replace("舊", "改名"), '{"label":"相對","url":"/x"}', link(0), '{"label":"新","url":"https://n"}'));

  // 沒動的那一項在別處被拿掉，再存一次時一樣不擋。
  setFile(linksFile(bad, link(0)));
  await saveTwice((c) => (c.links[1].label = "我改"), linksFile(link(0), link(3)));
  assert.equal(files["me/demo"], linksFile('{"label":"舊","url":"javascript:alert(1)"}', link(0, "我改")));

  const pushed = await pushCard({ ...PUSHED, links: [JSON.parse(bad)] });
  assert.deepEqual(pushed.links, [JSON.parse(bad)], "推送進來的不擋也不改");
  assert.deepEqual(await save((c) => c.links.push(add), { id: "push:pc" }), saved);
});

test("請求裡的列號不合理：400", async () => {
  const link = [{ label: "a", url: "u" }];
  for (const from of [[1], [-2], [0.5], ["0"], [], 3, [0, 0]]) {
    const body = { id: "me/demo", changes: { links: link }, base: { links: link }, from: { links: from } };
    assert.equal((await cards.POST(req("POST", "/api/board/cards", { body }))).status, 400, JSON.stringify(from));
  }
});

/* ── 2～4. 電腦推送的卡片 ── */

const PUSHED = { name: "pc", status: "in-progress", notes: "備註一", progress: "一", links: [{ label: "站", url: "https://a", icon: "z" }], updatedAt: "2026-01-01" };
const pushCard = async (project) => {
  const res = await push.POST(req("POST", "/api/board/push", { body: { token: "test-push", project } }));
  const body = await res.json();
  assert.deepEqual([res.status, Object.keys(body), body.ok, body.name], [200, ["ok", "name", "id"], true, project.name]);
  return table.get(body.id);
};
const without = (o, key) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

test("推送沒帶備註或帶空字串：保留看板的備註；之後檔案寫了新備註照樣進來", async () => {
  for (const next of [without(PUSHED, "notes"), { ...PUSHED, notes: "" }, { ...PUSHED, notes: "  " }]) {
    table.clear();
    await pushCard(PUSHED);
    assert.equal((await pushCard({ ...next, progress: "二" })).notes, "備註一");
    assert.equal((await pushCard(next)).notes, "備註一", "連續兩次也要留著");
    assert.equal((await pushCard({ ...PUSHED, notes: "備註二" })).notes, "備註二");
  }
});

test("推送一直沒帶備註：移動過的狀態與看板上清空的備註都不會被改回去", async () => {
  await pushCard(PUSHED);
  const bare = without(PUSHED, "notes");
  await pushCard(bare);
  table.get("push:pc").status = "done";
  assert.equal((await pushCard(bare)).status, "done");
  await save((c) => (c.notes = ""), { id: "push:pc" });
  assert.equal((await pushCard(bare)).notes, "");
});

test("只有中文不同的專案各有自己的卡片；原本就有的卡片編號不變", async () => {
  assert.equal((await pushCard({ name: "260101-記帳", notes: "甲" })).id, "push:260101");
  await save((c) => (c.notes = "我在甲寫的"), { id: "push:260101" });
  const other = await pushCard({ name: "260101-看診", notes: "乙" });
  assert.match(other.id, /^push:260101-[0-9a-f]{8}$/);
  assert.equal(other.notes, "乙");
  assert.equal((await pushCard({ name: "260101-看診", notes: "乙二" })).id, other.id, "每次都是同一張");
  assert.deepEqual([table.size, table.get("push:260101").name, table.get("push:260101").notes], [2, "260101-記帳", "我在甲寫的"]);
  assert.equal((await pushCard({ name: "記帳" })).id, "push:p");
  assert.notEqual((await pushCard({ name: "看診" })).id, "push:p");
});

test("只差大小寫、空格與連字號的名稱，還是同一張卡", async () => {
  await pushCard({ name: "260102-Demo App" });
  await pushCard({ name: "260102-demo-app" });
  assert.deepEqual([...table.keys()], ["push:260102-demo-app"]);
});

test("推送卡的連結帶不認得的鍵：第一次存就成功，鍵還在", async () => {
  await pushCard(PUSHED);
  assert.deepEqual(await save((c) => c.links.push(add), { id: "push:pc" }), saved);
  assert.deepEqual(table.get("push:pc").links, [PUSHED.links[0], add]);
  assert.deepEqual(table.get("push:pc").raw.links, [PUSHED.links[0], add]);
});

/* ── 5. 更新日期 ── */

test("更新日期：台北日期、寫法照原本的、不會比原本早", () => {
  const now = new Date("2026-12-22T23:15:30.456Z"); // 台北 12-23 07:15
  const cases = [
    ["2026-12-01", "2026-12-23"],
    ["2026/12/01", "2026/12/23"],
    ["2026-12-01 10:00", "2026-12-23 07:15"],
    ["2026-12-01T10:00:00", "2026-12-23T07:15:30"],
    ["2026-12-01T10:00:00+08:00", "2026-12-23T07:15:30+08:00"],
    ["2026-12-01T10:00:00.123Z", "2026-12-22T23:15:30.456Z"],
    ["2026-12-01T10:00:00.1234567-0500", "2026-12-22T18:15:30.4560000-0500"],
    ["2026-12-23", "2026-12-23"],
    ["2026-12-24", "2026-12-24"],
    ["2026-12-23T09:00:00+08:00", "2026-12-23T09:00:00+08:00"],
    ["", "2026-12-23"],
    [null, "2026-12-23"],
    ["上週", "上週"],
    [20261201, 20261201],
  ];
  for (const [old, want] of cases) assert.equal(merge.nextUpdatedAt(old, now), want, String(old));
});

test("存檔時更新日期帶時間與時區；推送卡的日期也不倒退", async () => {
  setFile('{"progress":"一","updatedAt":"2026-01-01T09:30:00+08:00"}');
  await save((c) => (c.progress = "二"));
  assert.match(JSON.parse(files["me/demo"]).updatedAt, /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00$/);
  await pushCard({ ...PUSHED, updatedAt: "2099-01-01" });
  await save((c) => (c.progress = "二"), { id: "push:pc" });
  assert.equal(table.get("push:pc").updated_at, "2099-01-01");
});

/* ── 6. 不互相拖累、說清楚 ── */

const runSync = async () => {
  const res = await sync.POST(req("POST", "/api/board/sync", { token: "test-cron-token" }));
  return [res.status, await res.json()];
};

test("同步：一個專案的檔案存不進資料庫，只跳過那一個", async () => {
  files = { "me/bad": '{"notes":"a\\u0000b"}', "me/half": '{"notes":"\\ud800"}', "me/good": '{"notes":"好的"}' };
  assert.deepEqual(await runSync(), [200, { ok: true, synced: 1, tracked: 3, missing: [] }]);
  assert.equal(cache["me/good"].notes, "好的");
});

test("同步：資料庫說內容存不進去就跳過；資料庫壞掉照樣回報失敗", async () => {
  files = { "me/a": "{}", "me/b": "{}" };
  const insert = fake.rows.find(([re]) => re.source.includes("INSERT INTO costscale\\.board_github"));
  const good = insert[1];
  const failA = (code) => (p) => {
    if (p[0] === "me/a") throw Object.assign(new Error("x"), { code });
    return good(p);
  };
  insert[1] = failA("22P02");
  assert.deepEqual(await runSync(), [200, { ok: true, synced: 1, tracked: 2, missing: [] }]);
  insert[1] = failA("57P01");
  assert.equal((await runSync())[0], 500);
});

test("檔案有存不下的字元：編輯時不寫，說清楚", async () => {
  setFile('{"progress":"一"}');
  files["me/demo"] = '{"progress":"一","x":"\\u0000"}';
  await assert.rejects(save((c) => (c.progress = "二")), /特殊字元.*沒有儲存/);
  assert.equal(putCount, 0);
});

test("移動已經刪掉的卡片、不再追蹤的專案：404", async () => {
  for (const id of ["push:gone", "draft:gone", "me/gone"]) {
    for (const action of ["complete", "reopen"]) {
      assert.equal((await cards.PATCH(req("PATCH", "/api/board/cards", { body: { id, action } }))).status, 404, id);
    }
  }
  assert.equal(queries(/INSERT INTO costscale\.board_overrides/).length, 0);
  await pushCard(PUSHED);
  assert.equal((await cards.PATCH(req("PATCH", "/api/board/cards", { body: { id: "push:pc", action: "complete" } }))).status, 200);
});

test("自動算出來的週期移除不了：只改這一項就不存並說明；還有別的修改時，別的照存並說明", async () => {
  const text = '{"startDate":"2026-01-01","progress":"一"}';
  setFile(text);
  await assert.rejects(save((c) => (c.cycles = [])), /沒有儲存.*「開發週期」沒有移除/);
  assert.deepEqual([putCount, files["me/demo"]], [0, text]);
  const r = await save((c) => {
    c.cycles = [];
    c.progress = "二";
  });
  assert.match(r.notice, /「開發週期」沒有移除/);
  assert.equal(files["me/demo"], text.replace("一", "二"));

  setFile('{"cycles":[{"start":"2026-06-01"}]}');
  assert.match((await save((c) => (c.cycles = []))).notice, /已經移除.*自動算出一段/);
  assert.equal(files["me/demo"], '{"cycles":[]}');
});
