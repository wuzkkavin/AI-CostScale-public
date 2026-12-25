// 說明頁：章節切法、錨點、站內連結、頁內搜尋，以及說明書裡的畫面用字。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { marked } from "marked";
import { wrapShots } from "../lib/manual-shots.ts";
import { openBeside, findMatches, manualIndex, plainText, searchManual, searchTerms, splitManual } from "../lib/manual.ts";
import { uiStrings } from "./ui-strings.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const md = fs.readFileSync(path.join(root, "content", "manual.md"), "utf8");
const parse = (text) => splitManual(marked.parse(text, { gfm: true, breaks: false, async: false }));
const chapters = parse(md);
const strings = uiStrings(root);
const sections = chapters.flatMap((c) => c.sections);
const ids = chapters.flatMap((c) => [c.id, ...c.sections.map((s) => s.id)]);
const anchors = new Set([...ids, ...chapters.flatMap((c) => c.aliases), ...sections.flatMap((s) => s.aliases)]);

test("一級標題是分組，二級是章，三級是節，錨點取自標題後面的 {#…}", () => {
  const out = parse("# 分組\n\n## 軟體 {#apps|舊名}\n\n開頭\n\n### 清單 `x` {#list}\n\n內文 & 字\n");
  assert.deepEqual(out, [
    {
      id: "apps",
      aliases: ["舊名"],
      title: "軟體",
      part: "分組",
      sections: [
        { id: "apps-intro", aliases: [], title: null, html: "<p>開頭</p>" },
        { id: "list", aliases: [], title: "清單 x", html: "<p>內文 &amp; 字</p>" },
      ],
    },
  ]);
  assert.equal(plainText("<p>內文 &amp;lt; <b>字</b></p>"), "內文 &lt; 字");
});

test("說明書的每個章節都有固定的英文錨點，而且不重複", () => {
  for (const id of ids) assert.match(id, /^[a-z0-9-]+$/, id);
  assert.equal(anchors.size, ids.length + chapters.flatMap((c) => [...c.aliases, ...c.sections.flatMap((s) => s.aliases)]).length);
  assert.equal(chapters.length, md.split("\n").filter((l) => l.startsWith("## ")).length);
  assert.ok(chapters.every((c) => c.part));
});

test("粗體都有變粗，畫面上不會露出星號", () => {
  // 結尾的 ** 前面是全形標點、後面緊接文字時，Markdown 不會當成粗體
  assert.match(marked.parse("**「甲」**乙", { async: false }), /\*\*/);
  for (const c of chapters) {
    for (const s of c.sections) assert.ok(!`${c.title}${s.title ?? ""}${s.html}`.includes("**"), `${s.id}：${/.{0,20}\*\*.{0,20}/.exec(s.html)?.[0]}`);
  }
});

test("說明書讀不到時，原因只寫進伺服器紀錄，不放進畫面", () => {
  const page = fs.readFileSync(path.join(root, "app", "(app)", "manual", "page.tsx"), "utf8");
  assert.match(page, /console\.error\([^)]*\berr\b/);
  assert.doesNotMatch(page.slice(page.indexOf("return (")), /\{[^}]*\b(err|file|why|message)\b[^}]*\}/);
});

test("錨點不和樣式檔的 #名稱 相同：換頁後別頁的樣式還在，會讓說明頁捲到偏掉的位置", () => {
  const css = ["app", "components"].flatMap((d) =>
    fs.readdirSync(path.join(root, d), { recursive: true }).filter((f) => f.endsWith(".css")).map((f) => path.join(root, d, f))
  );
  assert.ok(css.length > 5);
  for (const file of css) {
    const selectors = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{[^{}]*\}/g, "{}");
    for (const [, id] of selectors.matchAll(/#([A-Za-z][\w-]*)/g)) assert.ok(!anchors.has(id), `${path.relative(root, file)} 用了 #${id}`);
  }
});

test("說明書裡的連結：章節存在、頁面存在", () => {
  const hrefs = [...md.matchAll(/(?<!!\[[^\]]*)\]\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(hrefs.length > 50);
  for (const href of hrefs) {
    if (href.startsWith("#")) {
      assert.ok(ids.includes(href.slice(1)), href);
      continue;
    }
    const page = path.join(root, "app", "(app)", href.split(/[?#]/)[0], "page.tsx");
    assert.ok(href.startsWith("/") && fs.existsSync(page), href);
  }
});

const shots = JSON.parse(fs.readFileSync(path.join(root, "content", "manual-shots.json"), "utf8"));

test("截圖：說明書用到的、圖檔、寬高清單三邊一致", () => {
  const used = new Set([...md.matchAll(/!\[[^\]]+\]\(\/manual-img\/([\w-]+)\.webp\)/g)].map((m) => m[1]));
  assert.ok(used.size > 50);
  assert.equal([...md.matchAll(/!\[/g)].length, [...md.matchAll(/^!\[[^\]]+\]\(\/manual-img\/[\w-]+\.webp\)$/gm)].length, "圖要自成一行，而且要有圖說");
  const files = fs.readdirSync(path.join(root, "public", "manual-img")).map((f) => f.replace(/\.webp$/, ""));
  assert.deepEqual([...used].sort(), files.sort(), "圖檔有缺，或有沒用到的");
  assert.deepEqual(Object.keys(shots).sort(), files, "manual-shots.json 沒有更新，請重跑 scripts/manual-shots.mjs");
  for (const [name, s] of Object.entries(shots)) {
    // webp 檔頭的第 26 到 29 個位元組是寬與高。圖是用好幾倍的解析度拍的，所以比比例。
    const b = fs.readFileSync(path.join(root, "public", "manual-img", `${name}.webp`));
    assert.equal(b.toString("latin1", 12, 16), "VP8 ", name);
    const [w, h] = [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    const scale = w / s.width;
    assert.ok(scale >= 1 && scale <= 3 && Math.abs(h / scale - s.height) < 2, `${name} 的寬高跟圖檔不同`);
  }
});

test("截圖：紅圈有幾個，前面的步驟就有幾步，號碼才對得起來", () => {
  for (const s of sections) {
    for (const m of s.html.matchAll(/<p><img src="\/manual-img\/([\w-]+)\.webp/g)) {
      const { marks } = shots[m[1]];
      if (marks === 0) continue;
      const list = s.html.slice(0, m.index).split("<ol").at(-1).split("</ol>");
      assert.equal(list.length, 2, `${s.id} 的 ${m[1]} 前面沒有編號步驟`);
      assert.equal(list[1].trim(), "", `${s.id} 的 ${m[1]} 沒有緊接在步驟後面`);
      assert.equal(list[0].split("<li").length - 1, marks, `${s.id} 的 ${m[1]}`);
    }
  }
});

test("截圖換成可以放大的圖：寬高先寫好，圖說看得到也搜得到；清單沒有的不動", () => {
  const html = marked.parse("![按 A & B](/manual-img/x.webp)", { async: false });
  const out = wrapShots(html, { x: { width: 300, height: 200, marks: 1 } });
  assert.match(out, /^<figure><button type="button" class="manual-shot" aria-label="放大圖片：按 A &amp; B"><img src="\/manual-img\/x\.webp" width="300" height="200" alt="" loading="lazy"/);
  assert.equal(plainText(out), "按 A & B");
  assert.equal(wrapShots(html, {}), html);
});

test("截圖不在登入守衛的放行名單：沒登入的人讀不到", () => {
  const rule = /"(\/\(\(\?!.*)"/.exec(fs.readFileSync(path.join(root, "proxy.ts"), "utf8"))[1];
  const guarded = (url) => new RegExp(`^${rule}$`).test(url);
  assert.ok(guarded("/manual-img/login.webp") && guarded("/manual"));
  assert.ok(!guarded("/logo.png"), "這個測試沒有讀對放行規則");
});

test("說明裡連到其他頁的連結開在另一個分頁，說明內的跳轉不變", () => {
  const html = marked.parse("[a](/apps) [b](#apps) [c](/) [d](/usage?view=status) [e](/manual#apps)", { async: false });
  const out = openBeside(html);
  assert.equal(out.split('target="costscale-app"').length - 1, 3);
  assert.match(out, /<a href="#apps">b<\/a>/);
  assert.match(out, /<a href="\/manual#apps">e<\/a>/);
});

test("站內每個連到說明頁的錨點都存在", () => {
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name)) files.push(p);
    }
  };
  for (const d of ["app", "components", "lib"]) walk(path.join(root, d));
  const used = files.flatMap((f) => {
    // 註解裡的範例不算。
    const code = fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    return [...code.matchAll(/\/manual#([^"'`\s)]+)|\bhelp(?:=|: )"([^"]+)"/g)]
      .map((m) => (m[1] ?? m[2]).replace(/^\/manual#/, ""))
      .filter((a) => !a.startsWith("${"))
      .map((a) => [path.relative(root, f), a]);
  });
  assert.ok(used.length >= 15);
  for (const [file, a] of used) assert.ok(anchors.has(a), `${file} 連到 #${a}，說明書沒有這一段`);
});

test("搜尋：不分大小寫、不看空白、每個字都要有；空的搜尋回傳全部", () => {
  const index = manualIndex(chapters);
  const found = (q) => searchManual(chapters, index, q).flatMap((c) => c.sections.map((s) => s.id));
  assert.equal(searchManual(chapters, index, "  "), chapters);
  assert.ok(found("429").includes("error-codes"));
  assert.ok(found("BUDGET_exceeded").includes("api-errors"));
  assert.ok(found("供應商 金鑰 移除").includes("remove-key"));
  assert.deepEqual(found("這個字說明書裡沒有"), []);
  // 只打節名也找得到那一節，標籤裡的字不算內文。
  assert.ok(found("暴增").includes("spike"));
  assert.deepEqual(found("<strong>"), []);
  assert.deepEqual(searchTerms(" A  b "), ["a", "b"]);
});

test("搜尋字的位置：由前到後、不看空白與大小寫、跨過連結也找得到、重疊只算一次", () => {
  const cut = (texts, q) =>
    findMatches(texts, q).map(({ start: [a, i], end: [b, j] }) =>
      a === b ? texts[a].slice(i, j) : [texts[a].slice(i), ...texts.slice(a + 1, b), texts[b].slice(0, j)].join("|")
    );
  assert.deepEqual(findMatches(["錯誤 429，再看 429"], "429"), [
    { start: [0, 3], end: [0, 6] },
    { start: [0, 10], end: [0, 13] },
  ]);
  assert.deepEqual(cut(["用 AI 模型"], "ai模型"), ["AI 模型"]);
  assert.deepEqual(cut(["到", "「供應商", "金鑰」", "看"], "供應商金鑰"), ["供應商|金鑰"]);
  assert.deepEqual(cut(["供應商金鑰與金鑰"], "金鑰 供應商金鑰"), ["供應商金鑰", "金鑰"]);
  assert.deepEqual(cut(["甲 乙 甲"], "乙 甲"), ["甲", "乙", "甲"]);
  assert.deepEqual(findMatches(["<b>"], "&lt;"), []);
  assert.deepEqual(findMatches(["內文"], "  "), []);
});

test("搜尋不分全形半形；轉換後字數改變時，標示的位置不會錯開", () => {
  const cut = (text, q) => findMatches([text], q).map(({ start, end }) => text.slice(start[1], end[1]));
  const index = manualIndex(chapters);
  const found = (q) => searchManual(chapters, index, q).flatMap((c) => c.sections.map((s) => s.id));
  assert.ok(found("429").length > 0);
  assert.deepEqual(found("４２９"), found("429"));
  assert.deepEqual(found("ＢＵＤＧＥＴ＿exceeded"), found("budget_exceeded"));
  // 前面放會變長的字（… 變三個點、㎡ 變 m2、㍿ 變四個字）與兩個字組成的字，後面的位置都不可以跑掉
  const text = "用量／上限…㎡㍿𝟒e\u0301ｶﾞ：剩 20％，ＡＰＩ 錯誤４２９（429）";
  assert.deepEqual(cut(text, "429"), ["４２９", "429"]);
  assert.deepEqual(cut(text, "４２９"), ["４２９", "429"]);
  assert.deepEqual(cut(text, "20%"), ["20％"]);
  assert.deepEqual(cut(text, "/上限"), ["／上限"]);
  assert.deepEqual(cut(text, "api錯誤"), ["ＡＰＩ 錯誤"]);
  assert.deepEqual(cut(text, "é"), ["e\u0301"]);
  assert.deepEqual(cut(text, "ガ"), ["ｶﾞ"]);
  // 一個字轉成好幾個字時，整個字標一次
  assert.deepEqual(cut(text, "."), ["…"]);
  assert.deepEqual(cut(text, "2：剩"), []);
  assert.deepEqual(cut("㎡2", "2"), ["㎡", "2"]);
});

/** 用「」框起來、但不是本站畫面上的字。加進來要寫原因。 */
const NOT_OURS = {
  國外交易服務費: "銀行信用卡帳單上的字",
};

test("「」框起來的頁名、按鈕、欄位，跟畫面上一字不差", () => {
  const known = new Set(strings);
  const prose = md.replace(/```[\s\S]*?```/g, "");
  const names = new Set([...prose.matchAll(/「([^「」]+)」/g)].map((m) => m[1]));
  assert.ok(names.size > 100);
  const missing = [...names].filter((n) => !known.has(n) && !(n in NOT_OURS));
  assert.deepEqual(missing, [], "畫面上沒有這些字，請改說明書，或確認是外部的字之後加進 NOT_OURS");
  for (const n of Object.keys(NOT_OURS)) assert.ok(names.has(n), `${n} 已經沒有用到，請從 NOT_OURS 移除`);
});

test("說明書沒有舊的頁名與舊用詞", () => {
  const old = ["應用程式", "金鑰管理", "虛擬金鑰", "真金鑰", "上游", "模型組", "部署", "/channels", "/routing", "/telemetry"];
  for (const word of old) assert.ok(!md.includes(word), word);
  // 「通道與用量」現在是用量明細第一個頁籤的名稱，只准出現在那一章的標題。
  for (const line of md.split("\n").filter((l) => l.includes("通道與用量"))) assert.match(line, /^## 用量明細：通道與用量 /);
});

test("說明書沒有寫死任何人的網址、主機位址、專案代號", () => {
  const urls = [...md.matchAll(/https?:\/\/[^\s`）)]+/g)].map((m) => m[0]);
  assert.deepEqual(urls, ["https://你的閘道網址"]);
  assert.doesNotMatch(md, /\b\d{1,3}(\.\d{1,3}){3}\b/);
  assert.doesNotMatch(md, /[\w.+-]+@[\w-]+\.\w+/);
  assert.doesNotMatch(md, /\b[a-z]+-[a-z]+-\d{6}\b/);
});
