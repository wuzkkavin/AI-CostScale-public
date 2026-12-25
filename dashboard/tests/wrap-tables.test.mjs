import { test } from "node:test";
import assert from "node:assert/strict";
import { wrapTables } from "../lib/wrap-tables.ts";

test("每張表包上可用鍵盤捲動的外框，名稱取前面最近的標題", () => {
  const out = wrapTables('<h2 id="a">價目</h2>\n<table>\n<tr></tr>\n</table>\n<h3>各<code>欄位</code></h3><table></table>');
  assert.equal(
    out,
    '<h2 id="a">價目</h2>\n<div class="table-scroll" tabindex="0" role="region" aria-label="價目（表格）"><table>\n<tr></tr>\n</table></div>\n' +
      '<h3>各<code>欄位</code></h3><div class="table-scroll" tabindex="0" role="region" aria-label="各欄位（表格）"><table></table></div>',
  );
});

test("前面沒有標題時用通用名稱；沒有表格時原樣回傳", () => {
  assert.match(wrapTables("<table></table>"), /aria-label="說明（表格）"/);
  assert.equal(wrapTables("<p>文字</p>"), "<p>文字</p>");
});

test("前面沒有標題時，用呼叫端給的章節名稱", () => {
  assert.match(wrapTables("<table></table>", "預算告警"), /aria-label="預算告警（表格）"/);
});
