// 「知道了」收起後何時再出現的判斷測試（2026-11-30）。
// 執行：node scripts/test-dismissible-banner.mjs（在 dashboard 目錄）
import { readFileSync } from "node:fs";
import ts from "typescript";

const src = readFileSync(new URL("../components/DismissibleBanner.tsx", import.meta.url), "utf8");
// 只取 shouldShow 這個純函式，不載入 React。
const fn = src.slice(src.indexOf("export function shouldShow"), src.indexOf("export default function"));
const js = ts.transpileModule(fn, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { shouldShow } = await import("data:text/javascript," + encodeURIComponent(js));

let fail = 0;
const check = (name, got, want) => {
  const ok = got === want;
  if (!ok) fail++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}：得到 ${got}，應為 ${want}`);
};

const M = "2026-11";
const stored = { period: M, ranks: { 2: 1 } }; // 收起時：預算 2 在「接近上限」

check("從沒收起過 → 顯示", shouldShow(null, M, [{ id: "2", rank: 1 }]), true);
check("同月同嚴重度 → 不顯示", shouldShow(stored, M, [{ id: "2", rank: 1 }]), false);
check("升到嚴重 → 顯示", shouldShow(stored, M, [{ id: "2", rank: 2 }]), true);
check("升到超標 → 顯示", shouldShow(stored, M, [{ id: "2", rank: 3 }]), true);
check("收起時是嚴重、現在降回接近上限 → 不顯示", shouldShow({ period: M, ranks: { 2: 2 } }, M, [{ id: "2", rank: 1 }]), false);
check("新的預算到門檻 → 顯示", shouldShow(stored, M, [{ id: "2", rank: 1 }, { id: "5", rank: 1 }]), true);
check("換月 → 顯示", shouldShow(stored, "2026-12", [{ id: "2", rank: 1 }]), true);
check("暴增：同一天同一軟體 → 不顯示", shouldShow({ period: "2026-11-30", ranks: { 7: 1 } }, "2026-11-30", [{ id: "7", rank: 1 }]), false);
check("暴增：換別的軟體 → 顯示", shouldShow({ period: "2026-11-30", ranks: { 7: 1 } }, "2026-11-30", [{ id: "9", rank: 1 }]), true);
check("暴增：隔天 → 顯示", shouldShow({ period: "2026-11-30", ranks: { 7: 1 } }, "2026-12-01", [{ id: "7", rank: 1 }]), true);

console.log(fail === 0 ? "全部通過" : `${fail} 項失敗`);
process.exit(fail === 0 ? 0 : 1);
