// 命令列發金鑰（scripts/issue-key.py）：可用模型的算法要跟儀表板一致；腳本裡不能寫死任何人的網址或專案。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expandSubModels, resyncNonSubModels } from "../lib/key-models.ts";

const script = fileURLToPath(new URL("../../scripts/issue-key.py", import.meta.url));
const read = (name) => readFileSync(new URL(`../../scripts/${name}`, import.meta.url), "utf8");

const LOADER = `
import importlib.util, json, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("ik", sys.argv[1])
ik = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ik)
print(json.dumps([ik.allowed_models(*c) for c in json.load(sys.stdin)]))
`;
const python = ["python3", "python"].find(
  (p) => spawnSync(p, ["-c", "print(1)"], { encoding: "utf8", windowsHide: true }).stdout?.trim() === "1"
);
// 自動檢查的主機一定有 Python；本機沒有才略過
const skip = !python && !process.env.CI ? "這台電腦沒有 Python" : false;

test("可用模型的算法跟儀表板的重新簽發一致", { skip }, () => {
  const V = "vertex_ai/*";
  const names = ["a", "b"];
  const subNames = ["sub-claude", "sub-claude-opus", "sub-codex", "sub-codex-mini", "sub-agy-gemini-x", "sub-agy-gpt-y", "sub-agy-claude-z"];
  const cases = [];
  for (const old of [null, [], ["a"], ["a", "gone"], ["gone"], ["a", "default", "x-*", "p/q"], ["default"], ["a", "sub-claude", V]])
    for (const subs of [[], ["sub-claude"], ["sub-codex", "sub-gemini", "sub-agy-claude"], ["sub-imagegen"]])
      for (const vertex of [false, true]) for (const off of [[], ["gone"]]) cases.push([old, names, subNames, subs, vertex, off]);
  const r = spawnSync(python, ["-c", LOADER, script], { input: JSON.stringify(cases), encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  cases.forEach(([old, , , subs, vertex, off], i) => {
    const want = [...resyncNonSubModels(old ?? [], names, V, off).models, ...(vertex ? [V] : []), ...expandSubModels(subs, subNames)];
    assert.deepEqual(new Set(got[i]), new Set(want), JSON.stringify(cases[i]));
  });
});

test("主機上的腳本沒有寫死網域、專案代號與安裝資料夾", () => {
  for (const name of ["issue-key.sh", "issue-key.py", "check-budgets.sh", "run-gcp-fetch.sh", "fetch-gcp-usage.py"]) {
    assert.doesNotMatch(read(name), /https:\/\/[\w.-]+\.xyz|\/opt\/costscale/, name);
  }
});
