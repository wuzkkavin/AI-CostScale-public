// 用「假資料庫」啟動本機開發站，專門拿來核對畫面上的數字。
//
// 做的事只有一件：把 .env.local 裡 DATABASE_URL 的資料庫名稱換成 costscale_devseed，
// 其餘（帳號、密碼、主機、埠）原封不動，然後在同一個程序裡啟動 next dev。
// 連線字串只存在這個程序的環境變數裡，不寫進任何檔案，也不印出來。
//
// 假資料庫怎麼建：見專案根目錄 scripts/dev/README.md。
// 執行：node scripts/dev-with-seed-db.mjs [埠號，預設 3217]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SEED_DB = "costscale_devseed";
const here = path.dirname(fileURLToPath(import.meta.url));
const dashboardDir = path.resolve(here, "..");
const port = process.argv[2] ?? "3217";

function fail(message) {
  console.error(`[dev-with-seed-db] 中止：${message}`);
  process.exit(1);
}

const envFile = path.join(dashboardDir, ".env.local");
if (!fs.existsSync(envFile)) fail("找不到 dashboard/.env.local。");

const line = fs
  .readFileSync(envFile, "utf8")
  .split(/\r?\n/)
  .find((l) => l.startsWith("DATABASE_URL="));
if (!line) fail(".env.local 裡沒有 DATABASE_URL。");

let url;
try {
  url = new URL(line.slice("DATABASE_URL=".length).trim().replace(/^["']|["']$/g, ""));
} catch {
  fail("DATABASE_URL 的格式解析不了。");
}

// 只准連本機。這支腳本會讓畫面顯示假資料，絕對不能指到別台主機的資料庫。
if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
  fail("DATABASE_URL 指向的不是本機，這支腳本只能用在本機測試。");
}

url.pathname = `/${SEED_DB}`;
process.env.DATABASE_URL = url.toString();
// 本機測試一律關掉登入檢查；正式環境不會用到這支腳本。
process.env.AUTH_DISABLED = "1";

console.log(`[dev-with-seed-db] 資料庫：${url.hostname}:${url.port || "5432"}/${SEED_DB}，埠 ${port}`);

// 在同一個程序裡啟動 next dev（不另外開子程序，關掉時不會留下孤兒程序）。
// --webpack：2026-12-22 改用它，是因為當時 Turbopack 會在下載字型時失敗。字型現在放在 app/fonts，
// 不再下載，這個原因已經不存在；要換回預設的 Turbopack，先確認每一頁都打得開再拿掉這個參數。
// -H 127.0.0.1：登入檢查是關的，不能讓同網段的其他裝置連進來。
// 工作目錄要切到 dashboard：說明頁等功能用「目前工作目錄」找檔案，正式環境也是在這一層啟動。
process.chdir(dashboardDir);
const nextBin = path.join(dashboardDir, "node_modules", "next", "dist", "bin", "next");
process.argv = [process.argv[0], nextBin, "dev", "--webpack", "-p", port, "-H", "127.0.0.1"];
await import(pathToFileURL(nextBin).href);
