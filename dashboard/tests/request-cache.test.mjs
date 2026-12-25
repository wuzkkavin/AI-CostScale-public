// 同一次畫面請求內共用查詢結果。React 的 cache 只在伺服器元件的渲染環境有作用，
// 所以第一組測試另開一個帶 react-server 條件的 node 去跑真的渲染。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);

if (process.env.RSC_CHILD) {
  const { fake, reset } = await import("./fake-api.mjs");
  const { createElement, cache } = await import("react");
  const { createRequire } = await import("node:module");
  const { PassThrough } = await import("node:stream");
  const { renderToPipeableStream } = createRequire(import.meta.url)("next/dist/compiled/react-server-dom-webpack/server.node");
  const db = await import("../lib/db.ts");
  const { isLoadFailed, markLoadFailed } = await import("../lib/load-state.ts");
  const { perRequest } = await import("../lib/request-cache.ts");

  /** 在一次真的渲染裡執行，回傳元件算出來的值。 */
  const render = (work) =>
    new Promise((resolve, reject) => {
      let value;
      const Root = async () => void (value = await work());
      const sink = new PassThrough();
      sink.on("end", () => resolve(value)).resume();
      renderToPipeableStream(createElement(Root), {}, { onError: reject }).pipe(sink);
    });
  const from = "2026-11-30T16:00:00Z";
  const to = "2026-12-31T16:00:00Z";
  const count = (re) => fake.log.filter((q) => re.test(q.sql)).length;
  const out = {};

  reset({ rows: [[/FROM costscale\.settings/, [{ key: "a", value: "1" }]]] });
  await render(async () => {
    const [x, y] = await Promise.all([db.getSettings(), db.getSettings()]);
    x.a = "被改掉";
    out.settings = { queries: count(/costscale\.settings/), y: y.a, later: (await db.getSettings()).a };
    // 日期物件每次都是新的，仍要認得是同一段期間；期間不同就要另外查
    await Promise.all([db.getUsageSummary(new Date(from), new Date(to)), db.getUsageSummary(new Date(from), new Date(to))]);
    const same = count(/GROUPING SETS/);
    await db.getUsageSummary(new Date(from), new Date(from));
    out.summary = [same, count(/GROUPING SETS/)];
  });
  await render(() => db.getSettings());
  out.nextRequest = count(/costscale\.settings/);

  reset({ failOn: /./ });
  out.failed = await render(async () => {
    const all = [await db.listApps(), await db.listApps(), await db.getSettings(), await db.getUsageSummary(new Date(from), new Date(to))];
    return [all.map(isLoadFailed), all[0] !== all[1], count(/costscale\.apps/)];
  });

  const nested = perRequest(async () => ({ at: new Date(0), list: [markLoadFailed({ n: 1 }), { n: 2 }] }));
  out.nested = await render(async () => {
    const [x, y] = [await nested(), await nested()];
    x.list.reverse();
    x.at.setFullYear(1999);
    return [y.list.map((v) => [v.n, isLoadFailed(v)]), y.at.getTime()];
  });

  // 渲染以外（API、排程）：每次都重新查，寫入後重讀拿得到新的
  let stored = "舊";
  reset({ rows: [[/FROM costscale\.settings/, () => [{ key: "a", value: stored }]]] });
  const before = (await db.getSettings()).a;
  stored = "新";
  out.outside = [before, (await db.getSettings()).a];
  out.realCache = typeof cache === "function";
  process.stdout.write(JSON.stringify(out));
} else {
  const { stdout } = await promisify(execFile)(process.execPath, ["--conditions=react-server", self], {
    env: { ...process.env, RSC_CHILD: "1", NODE_TEST_CONTEXT: "" },
    windowsHide: true,
  });
  const out = JSON.parse(stdout);

  test("同一次畫面請求內只查一次，改自己拿到的那份不影響別人", () => {
    assert.deepEqual(out.settings, { queries: 1, y: "1", later: "1" });
  });
  test("用量摘要：同一段期間共用，不同期間各查各的", () => assert.deepEqual(out.summary, [1, 2]));
  test("下一次請求會重新查", () => assert.equal(out.nextRequest, 2));
  test("讀不到的標記不會在共用時遺失，也不會重查", () => {
    assert.deepEqual(out.failed, [[true, true, true, true], true, 1]);
  });
  test("巢狀的標記與日期都各自複製", () => {
    assert.deepEqual(out.nested, [[[1, true], [2, false]], 0]);
  });
  test("API 與排程不共用：寫入後重讀拿得到新的值", () => assert.deepEqual(out.outside, ["舊", "新"]));
}
