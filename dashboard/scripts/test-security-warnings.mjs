// 安全警告（lib/security-warnings.ts、lib/secret-check.ts 的 dbPasswordProblem）的單元驗證。
// 執行（Node 22.18 以上）：  node scripts/test-security-warnings.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSecurityWarnings, PassLogGate } from "../lib/security-warnings.ts";
import { dbPasswordProblem } from "../lib/secret-check.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const example = fs.readFileSync(path.resolve(here, "../../.env.example"), "utf8").replaceAll("\r\n", "\n");
const tpl = (key) => new RegExp("^" + key + "=(.*)$", "m").exec(example)[1];

let pass = 0;
const ok = (n) => { pass += 1; console.log(`  通過  ${n}`); };
const fixOf = (x) => x.fix.flatMap((s) => [s.text, ...(s.commands ?? []).map((c) => (c.label ?? "") + c.command)]).join("\n");
const none = { authDisabled: false, masterKeyTemplate: false, dbPasswordTemplate: false };
const all = { authDisabled: true, masterKeyTemplate: true, dbPasswordTemplate: true };

// 1. 沒有問題：沒有任何警告
assert.deepEqual(buildSecurityWarnings(none), []);
assert.deepEqual(buildSecurityWarnings(none, null, true), []);
ok("沒有問題時不產生警告");

// 2. 三種旗標各自對應一則警告，並且內容完整、沒有模糊詞
const w = buildSecurityWarnings(all);
assert.deepEqual(w.map((x) => x.id), ["auth-disabled", "master-key-template", "db-password-template"]);
for (const x of w) {
  assert.ok(x.tag.length > 0 && x.summary.length > 20 && x.fix.length >= 1, x.id);
  assert.ok(!/也許|可能|大概|通常/.test(x.tag + x.summary + fixOf(x)), "不得有模糊詞：" + x.id);
}
ok("三種警告都有標籤、說明與修正步驟，且沒有模糊詞");

// 3. 一般安裝與用到 docker-compose.vps.yml 的主機分開列，路徑用傳進來的安裝資料夾
const fixText = (list) => list.map(fixOf).join("\n");
const withDir = buildSecurityWarnings(all, "/srv/costscale");
const text = fixText(withDir);
assert.ok(text.includes("cd /srv/costscale"));
assert.ok(text.includes("一般安裝：docker compose --profile full up -d --no-deps dashboard"));
assert.ok(text.includes("docker-compose.vps.yml 的主機：docker compose -f docker-compose.yml -f docker-compose.vps.yml --profile full up -d --no-deps dashboard"));
assert.ok(!text.includes("你的安裝資料夾"), "有設定安裝資料夾時不該出現佔位字");
assert.ok(!/setup\.yml|設定工具/.test(text), "雲端主機的步驟不得提到本機模式的設定工具");
ok("修正步驟用設定的安裝資料夾，兩種安裝方式都有指令");

// 3b. 沒設定安裝資料夾：用通用說法與佔位字，不放任何人的路徑
for (const list of [buildSecurityWarnings(all), buildSecurityWarnings(all, null)]) {
  const t = fixText(list);
  assert.ok(!t.includes("/opt/"), "沒設定時不得出現寫死的路徑");
  for (const x of list) {
    const joined = fixOf(x);
    const at = joined.indexOf("cd 你的安裝資料夾");
    assert.ok(at > 0, x.id);
    assert.ok(joined.slice(0, at).includes("換成裡面有 docker-compose.yml 的那個資料夾"), "要先說明佔位字得換成自己的路徑：" + x.id);
  }
}
ok("沒設定安裝資料夾時用佔位字，而且在指令前面先說明要替換");

// 3c. 路徑含空白時，cd 要加引號，照貼才不會斷掉
assert.ok(fixText(buildSecurityWarnings(all, "/home/me/cost scale")).includes('cd "/home/me/cost scale"'));
ok("含空白的安裝路徑有加引號");

const a = buildSecurityWarnings({ ...none, authDisabled: true })[0];
assert.match(a.summary, /任何連得到這個網址的人/);
assert.match(a.summary, /看到全部花費/);
assert.match(a.summary, /發金鑰/);
assert.ok(fixOf(a).includes("AUTH_DISABLED"));
ok("登入關閉的警告：白話風險與改回做法");

// 4. DATABASE_URL 取密碼
const tplDb = tpl("DB_PASSWORD");
assert.notEqual(dbPasswordProblem(`postgresql://costscale:${tplDb}@db:5432/costscale`), null, "範本密碼要被抓到");
assert.notEqual(dbPasswordProblem("postgresql://costscale:CHANGE-ME-x@db:5432/costscale"), null);
assert.notEqual(dbPasswordProblem("postgresql://costscale:@db:5432/costscale"), null, "空密碼");
for (const v of ["postgresql://costscale:7f3a9c1e5b2d4a60@db:5432/costscale", undefined, "", "不是網址"]) assert.equal(dbPasswordProblem(v), null);
ok("DATABASE_URL 的密碼：範本值與空值被抓到，亂數值與讀不出來的值不誤報");

// 5. 放行 log 節流：第一次印，5 分鐘內不印，期間次數在下一行回報
const gate = new PassLogGate(5 * 60 * 1000);
const t0 = 1_000_000;
const first = gate.note(t0);
assert.ok(first && first.includes("AUTH_DISABLED=1") && first.includes("放行"));
assert.equal(gate.note(t0 + 1000), null);
assert.equal(gate.note(t0 + 60_000), null);
assert.equal(gate.note(t0 + 299_000), null);
const again = gate.note(t0 + 300_000);
assert.ok(again && again.includes("另有 3 次放行"), again);
assert.equal(gate.note(t0 + 300_001), null);
ok("放行 log 每 5 分鐘最多一行，並回報期間放行次數");

// 6. 洗版壓力：10000 次放行（跨 4 分鐘）只印 1 行
const g2 = new PassLogGate();
let lines = 0;
for (let i = 0; i < 10000; i++) if (g2.note(2_000_000 + i * 20) !== null) lines += 1;
assert.equal(lines, 1);
ok("10000 次放行只印 1 行");

console.log(`\n全部通過（${pass} 組）`);
