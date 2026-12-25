import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { marked } from "marked";
import { fillUrls } from "../lib/board-manual.ts";

const md = fs.readFileSync(new URL("../content/manual.md", import.meta.url), "utf8");
const render = async (gateway, dashboard) =>
  marked.parse(fillUrls(md, gateway, dashboard), { gfm: true, breaks: false });

test("B9a 網址由佔位字帶入，沒設定時顯示提示", async () => {
  const set = await render("https://llm.example.com", "https://cost.example.com");
  assert.ok(set.includes("https://llm.example.com/v1"));
  assert.ok(set.includes("https://cost.example.com"));
  const unset = await render(null, null);
  assert.ok(unset.includes("尚未設定，請在 .env 填 PUBLIC_GATEWAY_URL"));
  assert.ok(unset.includes("尚未設定，請在 .env 填 PUBLIC_DASHBOARD_URL"));
  assert.ok(!(set + unset).includes("{{"));
});

test("H3 不是乾淨 http(s) 網址的環境變數值，當成沒設定", async () => {
  const bads = [
    "<script>alert(1)</script>",
    "javascript:alert(1)",
    'https://a.example.com/"onmouseover="alert(1)',
    "https://a.example.com/'x",
    "https://a.example.com/`x`",
    "https://a.example.com/<b>",
    "https://a.example.com/ x",
    // markdown 的連結語法也是注入管道：括號能把網址截斷、再接一個 javascript: 連結。
    "https://a.example.com/)[x](javascript:alert(1)",
    "https://a.example.com/)[x](javascript:alert&#40;1&#41;",
    "https://a.example.com/?q=1",
  ];
  for (const bad of bads) {
    const filled = fillUrls("{{GATEWAY_URL}} | {{DASHBOARD_URL}}", bad, bad);
    assert.ok(!filled.includes(bad), bad);
    assert.ok(filled.includes("PUBLIC_GATEWAY_URL") && filled.includes("PUBLIC_DASHBOARD_URL"), bad);
    const html = await render(bad, bad);
    assert.ok(!html.includes(bad), bad);
  }
  assert.equal(fillUrls("{{GATEWAY_URL}}", "HTTP://10.0.0.1:4000", null), "HTTP://10.0.0.1:4000");
});

test("網址後面緊接的全形標點不會被吃進連結", async () => {
  const hrefs = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => decodeURI(m[1]));
  const swallowed = /[\u2018-\u201f\u3000-\u303f\uff00-\uffef]/;
  // 先確認抓得到：網址直接寫在句子裡就會出事
  const bad = marked.parse(fillUrls("打得開 {{DASHBOARD_URL}}。", null, "https://cost.example.com"));
  assert.ok(hrefs(bad).some((u) => swallowed.test(u)));
  for (const url of ["https://cost.example.com", "http://localhost:3000", null]) {
    const all = hrefs(await render(url, url));
    assert.ok(all.length > 50);
    assert.deepEqual(all.filter((u) => swallowed.test(u)), []);
  }
});

test("B9 說明書不含作者個人資料", () => {
  for (const bad of ["六個軟體"]) {
    assert.ok(!md.includes(bad), bad);
  }
});
