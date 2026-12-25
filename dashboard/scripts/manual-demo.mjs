// 說明書截圖用的示範站：假資料、假閘道、假設定檔，畫面上不會出現任何真實資料。
// 每一個環境變數都在這裡明寫，.env.local 只拿來取本機資料庫的連線方式。
//
// 執行：先跑 bash scripts/dev/dev-db.sh 建好假資料庫，再執行
//   node dashboard/scripts/manual-demo.mjs [埠號，預設 3219]
// 看到 Ready 之後，用 manual-shots.mjs 拍圖。拍完重跑 dev-db.sh，換回平常的假資料。
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { hashForTest } from "../tests/admin-hash.mjs";

const SEED_DB = "costscale_devseed";
const dashboardDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = process.argv[2] ?? "3219";
const fail = (message) => {
  console.error(`[manual-demo] 中止：${message}`);
  process.exit(1);
};

const line = fs
  .readFileSync(path.join(dashboardDir, ".env.local"), "utf8")
  .split(/\r?\n/)
  .find((l) => l.startsWith("DATABASE_URL="));
if (!line) fail(".env.local 裡沒有 DATABASE_URL。");
const url = new URL(line.slice("DATABASE_URL=".length).trim().replace(/^["']|["']$/g, ""));
if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) fail("DATABASE_URL 不是本機，這支腳本只能用在本機。");
url.pathname = `/${SEED_DB}`;
url.search = ""; // pg 會照 ?host= 換主機，前面的本機檢查就沒有用了

const pool = new pg.Pool({ connectionString: url.toString(), max: 2 });
const sql = fs.readFileSync(path.resolve(dashboardDir, "../scripts/dev/manual-demo.sql"), "utf8");
await pool.query(sql.replace(/^\\.*$/gm, "")); // 反斜線開頭的是 psql 自己的指令

// ── 閘道設定檔、金鑰結尾、供應商模型清單 ──
const spool = fs.mkdtempSync(path.join(os.tmpdir(), "costscale-manual-"));
process.on("exit", () => fs.rmSync(spool, { recursive: true, force: true }));

/** 名稱、實際模型、金鑰的變數名、誰付錢、部署 id、每百萬 token 的單價（輸入、輸出） */
const MODELS = [
  ["gemini-free", "gemini/gemini-3.1-flash-lite", "GEMINI_FREE_KEY_1", "free", "demo-dep-free1", 0.1, 0.4],
  ["gemini-free", "gemini/gemini-3.1-flash-lite", "GEMINI_FREE_KEY_2", "free", "demo-dep-free2", 0.1, 0.4],
  ["groq-free", "groq/llama-4-scout", "GROQ_KEY_1", "free", "demo-dep-groq", 0.11, 0.34],
  ["gemini-fast", "gemini/gemini-3.1-flash-lite", "GEMINI_PAID_KEY_1", "payg", "demo-dep-fast", 0.1, 0.4],
  ["gemini-smart", "gemini/gemini-3.1-pro", "GEMINI_PAID_KEY_1", "payg", "demo-dep-smart", 1.25, 10],
  ["claude-sonnet", "anthropic/claude-sonnet-5-6", "ANTHROPIC_KEY_1", "payg", "demo-dep-sonnet", 3, 15],
  ["gpt-mini", "openai/gpt-5.6-mini", "OPENAI_KEY_1", "payg", "demo-dep-gpt", 0.25, 2],
  ["sub-claude", "openai/sub-claude", "BRIDGE_TOKEN", "subscription", "demo-dep-subc", 0, 0],
  ["sub-codex", "openai/sub-codex", "BRIDGE_TOKEN", "subscription", "demo-dep-subx", 0, 0],
  ["sub-gemini", "openai/sub-gemini", "BRIDGE_TOKEN", "subscription", "demo-dep-subg", 0, 0],
  ["sub-imagegen", "openai/sub-imagegen", "BRIDGE_TOKEN", "subscription", "demo-dep-img", 0, 0],
];
const entry = ([name, model, env, pricing]) =>
  `  - model_name: ${name}\n    litellm_params:\n      model: ${model}\n${
    pricing === "subscription" ? "      api_base: http://127.0.0.1:8788/v1\n" : ""
  }      api_key: os.environ/${env}\n    model_info:\n      pricing_type: ${pricing}\n`;
const off = entry(["claude-old", "anthropic/claude-sonnet-4-5", "ANTHROPIC_KEY_1", "payg"]).replace(/^(?=.)/gm, "#~off ");
const configPath = path.join(spool, "config.yaml");
fs.writeFileSync(configPath, `model_list:\n${MODELS.map(entry).join("\n")}\n${off}`);

const tails = { GEMINI_FREE_KEY_1: "a1B2", GEMINI_FREE_KEY_2: "c3D4", GROQ_KEY_1: "e5F6", GEMINI_PAID_KEY_1: "g7H8", ANTHROPIC_KEY_1: "j9K1", OPENAI_KEY_1: "m2N3" };
fs.writeFileSync(path.join(spool, "_tails.json"), JSON.stringify({ tails }));
const CATALOG = {
  gemini: ["gemini-3.1-flash-lite", "gemini-3.1-flash", "gemini-3.1-pro", "gemini-3.5-flash-preview"],
  groq: ["llama-4-scout", "llama-4-maverick"],
  anthropic: ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-6"],
  openai: ["gpt-5.6-mini", "gpt-5.6-terra"],
};
const meta = (id) => ({ id, label: "", group: "文字", tags: ["看圖"], stage: id.includes("preview") ? "preview" : "ga", expires: "", expiresFrom: "" });
const providerOf = (env) => (env.startsWith("GEMINI") ? "gemini" : env.split("_")[0].toLowerCase());
fs.writeFileSync(
  path.join(spool, "_models.json"),
  JSON.stringify({
    fetchedAt: new Date(Date.now() - 3_600_000).toISOString(),
    keys: Object.fromEntries(
      Object.keys(tails).map((env) => {
        const provider = providerOf(env);
        return [env, { provider, ok: true, count: CATALOG[provider].length, models: CATALOG[provider], error: null }];
      })
    ),
    providers: Object.fromEntries(
      Object.entries(CATALOG).map(([k, models]) => [k, { count: models.length, models, meta: Object.fromEntries(models.map((m) => [m, meta(m)])) }])
    ),
  })
);
fs.writeFileSync(
  path.join(spool, "demo.status.json"),
  JSON.stringify({ id: "demo", state: "applied", message: "已新增 GEMINI_FREE_KEY_2 到 gemini-free", at: new Date(Date.now() - 7_200_000).toISOString(), envVar: "GEMINI_FREE_KEY_2", modelName: "gemini-free" })
);

// ── 假閘道：金鑰寫進假資料庫，畫面上的流程可以整個走完 ──
const info = MODELS.map(([model_name, model, , pricing, id, input, output]) => ({
  model_name,
  litellm_params: { model, ...(pricing === "subscription" ? { api_base: "http://127.0.0.1:8788/v1" } : {}) },
  model_info: { id, mode: model_name === "sub-imagegen" ? "image_generation" : "chat", input_cost_per_token: input / 1e6, output_cost_per_token: output / 1e6 },
}));
const COLUMNS = { key_alias: "key_alias", models: "models", aliases: "aliases", max_budget: "max_budget", budget_duration: "budget_duration", spend: "spend", metadata: "metadata" };
const json = (v, k) => (["aliases", "metadata"].includes(k) ? JSON.stringify(v ?? {}) : v);
async function handle(pathname, body) {
  if (pathname === "/model/info") return { data: info };
  if (pathname === "/v1/models") return { data: [...new Set(MODELS.map((m) => m[0]))].map((id) => ({ id })) };
  if (pathname === "/health") return { healthy_endpoints: [{ model: "demo" }], unhealthy_endpoints: [], healthy_count: 1, unhealthy_count: 0 };
  if (pathname === "/bridge") {
    const p = (cli) => ({ cli, rpmLimit: 6, recentMinute: 0, endpoints: ["/v1/chat/completions"] });
    return { ok: true, running: 0, queued: 0, providers: { claude: p("claude"), codex: p("codex"), gemini: p("agy") } };
  }
  if (pathname === "/key/generate") {
    // 看得出是範例的假金鑰，截圖會用到。
    const key = "sk-example-not-a-real-key";
    const token = createHash("sha256").update(key + randomBytes(4).toString("hex")).digest("hex");
    const cols = Object.keys(COLUMNS).filter((k) => k in body);
    await pool.query(
      `INSERT INTO public."LiteLLM_VerificationToken" (token, key_name, ${cols.join(", ")}) VALUES ($1, 'sk-...demo', ${cols.map((_, i) => `$${i + 2}`).join(", ")})`,
      [token, ...cols.map((k) => json(body[k], k))]
    );
    return { key, token };
  }
  if (pathname === "/key/update") {
    const cols = Object.keys(COLUMNS).filter((k) => k in body);
    await pool.query(
      `UPDATE public."LiteLLM_VerificationToken" SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(", ")} WHERE token = $1`,
      [body.key, ...cols.map((k) => json(body[k], k))]
    );
    return {};
  }
  if (pathname === "/key/delete") {
    await pool.query(`DELETE FROM public."LiteLLM_VerificationToken" WHERE token = ANY($1)`, [body.keys]);
    return {};
  }
  return pathname.startsWith("/health") ? "I'm alive!" : null;
}
const gateway = http.createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  try {
    const out = await handle(new URL(req.url, "http://x").pathname, raw ? JSON.parse(raw) : {});
    res.writeHead(out === null ? 404 : 200, { "Content-Type": "application/json" }).end(JSON.stringify(out));
  } catch (err) {
    console.error("[manual-demo] 假閘道出錯：", err.message);
    res.writeHead(500).end("{}");
  }
});
await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
const gatewayUrl = `http://127.0.0.1:${gateway.address().port}`;

// ── 環境變數：全部明寫。沒有要用的給空字串，才不會讀到 .env.local 裡的真實設定 ──
Object.assign(process.env, {
  DATABASE_URL: url.toString(),
  LITELLM_BASE_URL: gatewayUrl,
  LITELLM_MASTER_KEY: "demo-master-key-not-real",
  LITELLM_CONFIG_PATH: configPath,
  UPSTREAM_KEY_SPOOL: spool,
  BRIDGE_CONFIGURED: "1",
  BRIDGE_HEALTH_URL: `${gatewayUrl}/bridge`,
  AUTH_DISABLED: "0",
  AUTH_SECRET: "manual-demo-only-not-a-secret-0123456789",
  AUTH_URL: "",
  AUTH_GOOGLE_ID: "demo",
  AUTH_GOOGLE_SECRET: "demo",
  AUTH_ALLOWED_EMAILS: "demo@example.com",
  // 登入畫面要同時看得到帳號密碼與 Google。帳號 admin，密碼就是下面這一串，只有示範站認得
  AUTH_ADMIN_USER: "admin",
  AUTH_ADMIN_PASSWORD_HASH: hashForTest("manual-demo-only"),
  // 要看裝在自己電腦上的畫面時，執行前設 DEMO_MODE=local
  COSTSCALE_MODE: process.env.DEMO_MODE ?? "",
  TRUST_PROXY: "",
  PUBLIC_GATEWAY_URL: "https://gateway.example.com",
  PUBLIC_DASHBOARD_URL: "https://costscale.example.com",
  COSTSCALE_INSTALL_DIR: "/opt/costscale",
  ALERT_CRON_TOKEN: "demo-cron-token-not-real",
  ALERT_EMAIL_TO: "demo@example.com",
  SMTP_HOST: "",
  SMTP_PORT: "",
  SMTP_USER: "",
  SMTP_PASS: "",
  SMTP_FROM: "",
  OTEL_INGEST_TOKEN: "demo-otel-token-not-real",
  BOARD_PUSH_TOKEN: "",
  HUB_API_TOKEN: "",
  GITHUB_TOKEN: "",
  GITHUB_TOKENS: "",
  GCP_PROJECT: "",
  VERTEX_PROJECT: "",
  VERTEX_GATEWAY_MOVED_DAY: "",
  MODEL_EXPIRY_WARN_DAYS: "",
  FOOTER_TEXT: "",
  FOOTER_URL: "",
  BRIDGE_TOKEN: "",
});

console.log(`[manual-demo] 示範站在埠 ${port}，假閘道在 ${gatewayUrl}`);
process.chdir(dashboardDir);
const nextBin = path.join(dashboardDir, "node_modules", "next", "dist", "bin", "next");
process.argv = [process.argv[0], nextBin, "dev", "--webpack", "-p", port, "-H", "127.0.0.1"];
await import(pathToFileURL(nextBin).href);
