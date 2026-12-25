// 別人填的網址只有 http、https 可以做成連結。
import { test } from "node:test";
import assert from "node:assert/strict";
import { isHttpUrl } from "../lib/http-url.ts";

test("http、https 的完整網址可以點，開頭大寫也算", () => {
  for (const u of ["http://a.test", "https://a.test/x?y=1#z", "HTTPS://A.test", " https://a.test ", "http://127.0.0.1:3000"]) {
    assert.equal(isHttpUrl(u), true, u);
  }
});

test("其他協定、混用大小寫的危險協定、相對路徑、壞掉的內容都不能點", () => {
  const bad = [
    "javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "java\nscript:alert(1)", "javascript://https://a.test/%0aalert(1)",
    "data:text/html,<b>x</b>", "DaTa:text/html,x", "vbscript:x", "file:///C:/x", "ftp://a.test", "apphub://open?path=x",
    "/keys", "./x", "x/y", "//a.test", "a.test", "https:a.test", "https:/a.test", "https://", "https:\\\\a.test", "https://a\n.test",
    "", " ", null, undefined, 5, {},
  ];
  for (const u of bad) assert.equal(isHttpUrl(u), false, String(u));
});
