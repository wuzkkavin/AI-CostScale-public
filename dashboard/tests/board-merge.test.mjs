// 看板編輯的純函式：顯示值與看板一致、原文修改、前端只送改過的欄位。
import { test } from "node:test";
import assert from "node:assert/strict";
import { reset } from "./fake-api.mjs";

const m = await import("../lib/board-merge.ts");
const s = await import("../lib/board-send.ts");
const { getBoardData } = await import("../lib/db/board.ts");
const { toEditable, EMPTY_CARD } = await import("../lib/board-view.ts");

test("viewStatus 算出來的值和看板顯示的一樣", async () => {
  const files = [
    null,
    {},
    { title: "T", status: "done", category: "舊", cycles: [{ start: "2026-01-01", end: "2026-02-01" }], apps: [{ name: "A" }, { x: 1 }, "B", null] },
    { status: "怪", completed: ["a"], todo: ["b"], startDate: "2026-01-05", links: [{ url: "u" }, "x"], tags: [1], notes: 5 },
    { status: "done", progress: "p", endDate: "2026-01-01", summary: "s", host: "h", path: "p" },
  ];
  for (const override of [null, { status: "done", end_date: "2026-01-15" }, { status: "in-progress", end_date: null }]) {
    for (const last_activity of [null, "2026-03-01"]) {
      for (const status_json of files) {
        for (const name of ["demo", "260102-demo"]) {
          reset({
            rows: [
              [/board_github/, [{ repo: "me/x", name, description: "描述", html_url: "", created: "2026-01-02", repo_pushed: null, status_json: structuredClone(status_json), last_activity, synced_at: new Date() }]],
              [/board_overrides/, override ? [{ repo: "me/x", ...override }] : []],
              [/board_category_map/, [{ value: '{"舊":"新"}' }]],
              [/board_cards/, []],
            ],
          });
          const [p] = (await getBoardData()).projects;
          const view = m.viewStatus(status_json, {
            name, description: "描述", created: "2026-01-02", lastActivity: last_activity ?? "", categoryMap: { 舊: "新" },
            override: override && { status: override.status, endDate: override.end_date ?? "" },
          });
          for (const f of m.EDIT_FIELDS) assert.deepEqual(view[f], p[f], `${f} ${JSON.stringify({ override, last_activity, status_json })}`);
        }
      }
    }
  }
});

test("改原文：緊湊格式、空物件、重複欄位、巢狀同名欄位、跳脫字元", () => {
  const e = m.editStatusText;
  assert.equal(e('{"a":1,"notes":"x"}', { notes: "y", tags: ["t"] }), '{"a":1,"notes":"y","tags":["t"]}');
  assert.equal(e("{}", { notes: "y" }), '{\n  "notes": "y"\n}');
  assert.equal(e('{ "a": 1 }\n', { notes: "y" }), '{ "a": 1, "notes": "y" }\n');
  assert.equal(e('{"notes":"1","notes":"2"}', { notes: "3" }), '{"notes":"1","notes":"3"}');
  assert.equal(e('{"x":{"notes":"}\\"{"},"notes":"a"}', { notes: "b" }), '{"x":{"notes":"}\\"{"},"notes":"b"}');
  assert.equal(e('{\n    "tags": []\n}', { tags: ["a"] }), '{\n    "tags": [\n        "a"\n    ]\n}');
  assert.equal(e('{"n\\u006ftes":"a"}', { notes: "b" }), '{"n\\u006ftes":"b"}');
  assert.throws(() => e("[]", { notes: "b" }));
});

const card = { ...EMPTY_CARD, id: "me/x", name: "x", title: "X", notes: "備註", tags: ["甲,乙", "丙"], apps: ["A", "B"], links: [{ label: "l", url: "u" }] };
const tags = card.tags.join(", ");

test("前端：沒改就不送；只送改過的欄位與原本的值", () => {
  assert.equal(s.cardEdit(card, card, tags), null);
  assert.equal(s.cardEdit(card, { ...card, apps: ["B", "A"] }, tags), null, "只是順序不同");
  assert.equal(s.cardEdit(card, { ...card, links: [...card.links, { label: "", url: "" }] }, tags), null, "空白的一列不會存");
  assert.deepEqual(s.cardEdit(card, { ...card, status: "done" }, tags), { changes: { status: "done" }, base: { status: "planned" } });
  assert.deepEqual(s.cardEdit(card, card, "丁、戊"), { changes: { tags: ["丁", "戊"] }, base: { tags: card.tags } });
  assert.equal(s.cardEdit(toEditable({ ...card }), toEditable({ ...card }), tags), null);
});

test("前端：衝突後再送一次會用新的現值當依據；改成和別處一樣就不用送", async () => {
  const conflicts = [{ field: "notes", now: "別處", theirs: "別處", mine: "我的" }];
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push([url, JSON.parse(init.body)]);
    return Response.json({ error: "說明", conflicts }, { status: 409 });
  };
  const mine = { ...card, notes: "我的" };
  const r = await s.sendCardEdit("me/x", s.cardEdit(card, mine, tags));
  assert.deepEqual(r, { conflicts, message: "說明" });
  assert.deepEqual(sent, [["/api/board/cards", { id: "me/x", changes: { notes: "我的" }, base: { notes: "備註" } }]]);

  const seen = s.rebase(card, conflicts);
  assert.deepEqual(s.cardEdit(seen, mine, tags), { changes: { notes: "我的" }, base: { notes: "別處" } });
  assert.equal(s.cardEdit(seen, { ...card, notes: "別處" }, tags), null);

  globalThis.fetch = async () => Response.json({ error: "壞了" }, { status: 422 });
  await assert.rejects(s.sendCardEdit("me/x", s.cardEdit(card, mine, tags)), /壞了/);
});
