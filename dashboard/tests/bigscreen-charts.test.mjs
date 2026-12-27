// 大屏的圖表：ECharts 6 改掉的預設值要固定住，畫面才跟 5 版一樣；還沒填金鑰的免費額度不寫「/ 未設 次」。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as echarts from "echarts";

const src = readFileSync(new URL("../app/bigscreen/BigScreenClient.tsx", import.meta.url), "utf8");

test("每一張圖都帶共用設定，每一個座標區都不讓 ECharts 自己縮", () => {
  const all = src.match(/setOption\(\{/g).length;
  assert.equal(src.match(/setOption\(\{\s+\.\.\.base,/g)?.length, all);
  assert.equal(src.match(/\bgrid: \{ \.\.\.FIXED_GRID,/g)?.length, src.match(/\bgrid: \{/g).length);
  assert.match(src, /const FIXED_GRID = \{ outerBoundsMode: "none" \}/);
  assert.match(src, /const base = \{ textStyle, richInheritPlainLabel: false \}/);
});

test("共用設定真的有效：分段小字不會跟著變粗", () => {
  const svg = (extra) => {
    const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width: 200, height: 200 });
    chart.setOption({
      ...extra,
      animation: false,
      series: [{ type: "gauge", data: [{ value: 3 }], axisLabel: { show: false }, detail: { formatter: "{b|小字}", rich: { b: { fontSize: 12 } } } }],
    });
    const out = chart.renderToSVGString();
    chart.dispose();
    return /<text[^>]*>小字/.exec(out)[0];
  };
  assert.match(svg({}), /bold/, "ECharts 的預設又改了，可以重新檢查這一項還需不需要");
  assert.doesNotMatch(svg({ richInheritPlainLabel: false }), /bold/);
});

test("還沒填金鑰的免費額度：儀表寫還沒填金鑰", () => {
  assert.match(src, /p\.keys === 0 \? "還沒填金鑰" : `\/ \$\{p\.limit \?\? "未設"\} 次`/);
});
