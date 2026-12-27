// 主機端套用腳本：停用與啟用模型。在暫存資料夾裡用設定檔副本真的執行，不碰閘道。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DISABLED_PREFIX, parseDisabledModels } from "../lib/keys-disabled.ts";

const script = fileURLToPath(new URL("../../scripts/apply-upstream-key.py", import.meta.url));
const run = (p, args, opts = {}) => spawnSync(p, args, { encoding: "utf8", windowsHide: true, ...opts });
const python = ["python3", "python"].find((p) => run(p, ["-c", "print(1)"]).stdout?.trim() === "1");
const hasYaml = !!python && run(python, ["-c", "import yaml"]).status === 0;
// 自動檢查的主機一定要跑；本機缺東西才略過
const skip = !hasYaml && !process.env.CI ? "這台電腦沒有 Python 或 pyyaml" : false;

const root = fs.mkdtempSync(path.join(os.tmpdir(), "apply-key-"));
const spool = path.join(root, "spool", "upstream-keys");
fs.mkdirSync(spool, { recursive: true });
after(() => fs.rmSync(root, { recursive: true, force: true }));
const cfg = path.join(root, "litellm-config.yaml");
const CONFIG = `model_list:
  # 免費的
  - model_name: fast
    litellm_params:
      model: groq/a
      api_key: os.environ/KEY_ONE

    # 這把是備用
    model_info:
      pricing_type: free

  - model_name: fast
    litellm_params:
      model: groq/a
      api_key: os.environ/KEY_TWO
  - model_name: large
    litellm_params:
      model: groq/b
      api_key: os.environ/KEY_ONE

  - model_name: large
    litellm_params:
      model: groq/b
      api_key: os.environ/KEY_THREE

router_settings:
  num_retries: 1
`;
const read = () => fs.readFileSync(cfg, "utf8").replace(/\r\n/g, "\n");
const reset = (text = CONFIG) => {
  fs.writeFileSync(cfg, text);
  fs.writeFileSync(path.join(root, ".env"), "KEY_ONE=aaaa1111\nKEY_TWO=bbbb2222\nKEY_THREE=cccc3333\n");
};
let n = 0;
/** 送一筆請求並執行腳本，回傳狀態檔。 */
function apply(req, env = {}) {
  const id = `r${++n}`;
  fs.writeFileSync(path.join(spool, `${id}.json`), JSON.stringify({ id, ...req }));
  const r = run(python, ["-B", script], {
    env: { ...process.env, PYTHONIOENCODING: "utf-8", COSTSCALE_ROOT: root, COSTSCALE_NO_RESTART: "1", ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(spool, `${id}.json`)), false, "請求檔要刪掉");
  return JSON.parse(fs.readFileSync(path.join(spool, `${id}.status.json`), "utf8"));
}

test("停用再啟用：設定檔一字不差地還原，停用期間儀表板讀得到", { skip }, () => {
  reset();
  assert.equal(apply({ op: "disable", modelName: "fast" }).state, "applied");
  const off = read();
  assert.doesNotMatch(off, /^ {2}- model_name: fast/m);
  assert.match(off, /^ {2}- model_name: large/m);
  assert.ok(off.includes(`${DISABLED_PREFIX}  - model_name: fast`));
  assert.deepEqual(parseDisabledModels(off), [
    { modelName: "fast", backends: ["groq/a"], envNames: ["KEY_ONE", "KEY_TWO"] },
  ]);
  assert.match(apply({ op: "disable", modelName: "fast" }).message, /本來就停用/);
  assert.equal(apply({ op: "enable", modelName: "fast" }).state, "applied");
  assert.equal(read(), CONFIG);
  assert.match(apply({ op: "enable", modelName: "fast" }).message, /沒有被停用/);
});

test("套用後閘道不健康：還原成原本的樣子", { skip }, () => {
  reset();
  const s = apply({ op: "disable", modelName: "fast" }, { COSTSCALE_FORCE_FAIL: "1" });
  assert.equal(s.state, "failed");
  assert.match(s.message, /已回滾/);
  assert.equal(read(), CONFIG);
});

test("不能停用的：最後一個模型、不存在的、名稱不合法、備援還在用的", { skip }, () => {
  reset();
  apply({ op: "disable", modelName: "fast" });
  assert.match(apply({ op: "disable", modelName: "large" }).message, /最後一個模型/);
  assert.match(apply({ op: "disable", modelName: "nope" }).message, /沒有叫 nope/);
  assert.match(apply({ op: "disable", modelName: "a*" }).message, /不合法/);
  const text = CONFIG.replace("num_retries: 1", "fallbacks: [{ large: [fast] }]");
  reset(text);
  assert.match(apply({ op: "disable", modelName: "fast" }).message, /還有用到/);
  assert.equal(read(), text);
});

test("停用期間移除金鑰：不會刪到別筆；啟用時不放回已經移除的那一筆", { skip }, () => {
  reset();
  apply({ op: "disable", modelName: "fast" });
  assert.equal(apply({ op: "remove", envVar: "KEY_ONE" }).state, "applied");
  const text = read();
  assert.equal(text.split("  - model_name: large").length - 1, 1);
  assert.match(text, /KEY_THREE/);
  assert.equal(parseDisabledModels(text)[0].envNames.length, 2, "停用的那幾行不能動到");
  const s = apply({ op: "enable", modelName: "fast" });
  assert.equal(s.state, "applied");
  assert.match(s.message, /KEY_ONE 已經移除/);
  assert.match(read(), /^ {2}- model_name: fast\n {4}litellm_params:\n {6}model: groq\/a\n {6}api_key: os\.environ\/KEY_TWO/m);
  assert.deepEqual(parseDisabledModels(read())[0].envNames, ["KEY_ONE"]);
  assert.match(apply({ op: "enable", modelName: "fast" }).message, /打不通/);
});

test("條目中間夾著靠左的註解：前一個模型一個字都不變，還原也完整", { skip }, () => {
  const text = CONFIG.replace("      api_key: os.environ/KEY_TWO", "  # 2026-12-01 換過金鑰\n      api_key: os.environ/KEY_TWO\n      rpm: 7");
  reset(text);
  assert.equal(apply({ op: "disable", modelName: "fast" }).state, "applied");
  assert.doesNotMatch(read().replaceAll(/^#.*$/gm, ""), /KEY_TWO|rpm: 7/);
  assert.equal(apply({ op: "enable", modelName: "fast" }).state, "applied");
  assert.equal(read(), text);
});

test("後面那一段的標題註解不算在這個模型裡", { skip }, () => {
  const text = CONFIG.replace("  - model_name: large\n", "  # ══ 大模型 ══\n  - model_name: large\n");
  reset(text);
  apply({ op: "disable", modelName: "fast" });
  assert.match(read(), /^ {2}# ══ 大模型 ══$/m);
});

test("停用的空行被編輯器去掉行尾空白：還是能完整還原", { skip }, () => {
  reset();
  apply({ op: "disable", modelName: "fast" });
  fs.writeFileSync(cfg, read().replaceAll(/[ ]+$/gm, ""));
  assert.equal(parseDisabledModels(read())[0].backends.length, 1);
  assert.equal(apply({ op: "enable", modelName: "fast" }).state, "applied");
  assert.equal(read(), CONFIG);
});

test("停用期間同名開新模型：不給開；已經有另一個同名的，也不放回來混在一起", { skip }, () => {
  reset();
  apply({ op: "disable", modelName: "fast" });
  const add = { provider: "groq", modelName: "fast", envVar: "KEY_NEW", key: "dddd4444", backendModel: "openrouter/x", newGroup: true };
  assert.match(apply(add).message, /已停用的模型/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, ".env"), "utf8"), /KEY_NEW/);
  fs.writeFileSync(cfg, read().replace("\nrouter_settings:", "  - model_name: fast\n    litellm_params:\n      model: openrouter/x\n\nrouter_settings:"));
  const before = read();
  assert.match(apply({ op: "enable", modelName: "fast" }).message, /不是同一個/);
  assert.equal(read(), before);
});

test("只用在停用模型的金鑰：說明要到供應商後台作廢", { skip }, () => {
  reset();
  apply({ op: "disable", modelName: "fast" });
  assert.match(apply({ op: "remove", envVar: "KEY_TWO" }).message, /只用在已停用的模型/);
});

test("主機沒有 pyyaml、找不到 .env：不改設定檔，而且一定有結果", { skip }, () => {
  reset();
  const stub = path.join(root, "noyaml");
  fs.mkdirSync(stub, { recursive: true });
  fs.writeFileSync(path.join(stub, "yaml.py"), "raise ImportError('no yaml')\n");
  assert.match(apply({ op: "disable", modelName: "fast" }, { PYTHONPATH: stub }).message, /python3-yaml/);
  assert.equal(read(), CONFIG);
  apply({ op: "disable", modelName: "fast" });
  const off = read();
  fs.rmSync(path.join(root, ".env"));
  assert.equal(apply({ op: "enable", modelName: "fast" }).state, "failed");
  assert.equal(read(), off);
});

test("讀寫 .env 的規則跟 docker compose 一致（scripts/test-apply-upstream-key.py）", { skip }, () => {
  const r = run(python, ["-I", "-B", fileURLToPath(new URL("../../scripts/test-apply-upstream-key.py", import.meta.url))]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /全部通過/);
});

test("檢查金鑰能用哪些模型：填好的金鑰不管怎麼寫都不會被說成失效（scripts/test-fetch-upstream-models.py）", { skip }, () => {
  const r = run(python, ["-I", "-B", fileURLToPath(new URL("../../scripts/test-fetch-upstream-models.py", import.meta.url))]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /全部通過/);
});

test(".env 用 export、冒號、BOM、夾著不是 UTF-8 的字：畫面認得、不重複寫、移得掉", { skip }, () => {
  const env = path.join(root, ".env");
  const big5 = Buffer.from([0xa4, 0xa4, 0xe5]);
  const before = Buffer.concat([Buffer.from("\ufeffexport KEY_ONE=aaaa1111\r\n# "), big5, Buffer.from("\r\nKEY_TWO = 'bbbb2222' # 備用\r\nKEY_THREE: cccc3333\r\n")]);
  const put = () => {
    reset();
    fs.writeFileSync(env, before);
  };
  put();
  const add = { provider: "groq", modelName: "fast", envVar: "KEY_ONE", key: "dddd4444", backendModel: "groq/a" };
  assert.match(apply(add).message, /已經存在/);
  assert.deepEqual(fs.readFileSync(env), before, "已經有的不能再寫一筆");
  const tails = JSON.parse(fs.readFileSync(path.join(spool, "_tails.json"), "utf8")).tails;
  assert.deepEqual(tails, { KEY_ONE: "1111", KEY_TWO: "2222", KEY_THREE: "3333" });

  assert.equal(apply({ ...add, envVar: "KEY_NEW" }).state, "applied");
  const added = fs.readFileSync(env);
  assert.deepEqual(added.subarray(0, before.length), before, "原有內容一個位元組都不能變");
  assert.match(added.subarray(before.length).toString(), /^\r\n# groq 由儀表板新增.*\r\nKEY_NEW=dddd4444\r\n$/);

  put();
  assert.match(apply({ op: "remove", envVar: "KEY_ONE" }, { COSTSCALE_FORCE_FAIL: "1" }).message, /已回滾/);
  assert.deepEqual(fs.readFileSync(env), before, "失敗要整份還原");
  assert.match(apply({ op: "remove", envVar: "KEY_ONE" }).message, /已改成註解/);
  const removed = fs.readFileSync(env, "latin1");
  assert.match(removed, /# \[[^\n]*\] export KEY_ONE=aaaa1111\r\n/);
  assert.equal(removed.split("\r\n").length, before.toString("latin1").split("\r\n").length);
  assert.ok(fs.readFileSync(env).includes(big5));
});

test("前綴跟腳本裡的一字不差", () => {
  assert.ok(fs.readFileSync(script, "utf8").includes(`DISABLED_PREFIX = "${DISABLED_PREFIX}"`));
});
