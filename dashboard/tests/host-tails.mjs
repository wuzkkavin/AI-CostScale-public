// 測試共用：真的執行主機端的 apply-upstream-key.py，產生它寫給儀表板的金鑰結尾對照表。
// 留空的欄位在表裡長什麼樣由主機端決定，自己編一張表會測到不存在的格式。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../scripts/apply-upstream-key.py", import.meta.url));
const run = (p, args, opts = {}) => spawnSync(p, args, { encoding: "utf8", windowsHide: true, ...opts });
const python = ["python3", "python"].find((p) => run(p, ["-c", "print(1)"]).stdout?.trim() === "1");
// 自動檢查的主機一定要跑；本機缺 Python 才略過
export const skip = !python && !process.env.CI ? "這台電腦沒有 Python" : false;

/** 用這份設定檔與 .env 內容產生 _tails.json，放進 spool，回傳表的內容。env 是 null 代表主機讀不到 .env。 */
export function writeHostTails({ config, env, spool }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-tails-"));
  try {
    const out = path.join(root, "spool", "upstream-keys");
    fs.mkdirSync(out, { recursive: true });
    fs.copyFileSync(config, path.join(root, "litellm-config.yaml"));
    if (env !== null) fs.writeFileSync(path.join(root, ".env"), env);
    const r = run(python, ["-B", script], { env: { ...process.env, PYTHONIOENCODING: "utf-8", COSTSCALE_ROOT: root, COSTSCALE_NO_RESTART: "1" } });
    assert.equal(r.status, 0, r.stderr);
    const text = fs.readFileSync(path.join(out, "_tails.json"), "utf8");
    fs.writeFileSync(path.join(spool, "_tails.json"), text);
    return JSON.parse(text);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
