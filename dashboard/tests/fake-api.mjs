// 測試 API 用的替身：假資料庫、假閘道（fetch）、假寄信。不連任何外部服務。
import { installHooks } from "./ts-hooks.mjs";

/**
 * failOn：符合的查詢會失敗。rows：[樣式, 列或函式]，由前往後找第一個符合的。
 * gateway：(path, body) => 回應內容；丟錯就是閘道連不到，丟 { status } 就是閘道拒絕。
 * mailError：有值時寄信失敗。
 */
const blank = () => ({ failOn: null, rows: [], log: [], gateway: null, calls: [], mails: [], mailError: null });
export const fake = blank();
export const reset = (patch = {}) => Object.assign(fake, blank(), patch);

globalThis.__fakeMails = (m) => {
  if (fake.mailError) throw new Error(fake.mailError);
  fake.mails.push(m);
};
globalThis.__FakePool = class {
  on() {}
  async query(sql, params) {
    fake.log.push({ sql, params });
    if (fake.failOn?.test(sql)) throw new Error("模擬查詢失敗");
    const hit = fake.rows.find(([re]) => re.test(sql));
    const value = typeof hit?.[1] === "function" ? hit[1](params, sql) : hit?.[1];
    // 沒有 GROUP BY 的彙總查詢，PostgreSQL 一定回一列
    const rows = value ?? (!/GROUP BY/i.test(sql) && /(SUM|COUNT|MIN|MAX)\(/i.test(sql) ? [{}] : []);
    return { rows, rowCount: rows.length };
  }
  async connect() {
    return { query: this.query.bind(this), release() {}, on() {}, removeListener() {} };
  }
};
globalThis.fetch = async (url, init = {}) => {
  const { pathname } = new URL(String(url));
  const body = init.body ? JSON.parse(init.body) : null;
  fake.calls.push({ path: pathname, body });
  if (!fake.gateway) throw new Error("假閘道：連不到");
  try {
    return Response.json(fake.gateway(pathname, body));
  } catch (err) {
    if (err.status) return Response.json({ error: err.message }, { status: err.status });
    throw err;
  }
};

installHooks({
  fakePg: true,
  stubs: {
    "next/server":
      "export class NextRequest {} export class NextResponse extends Response { static json(b, i) { return Response.json(b, i); } }",
    "@/lib/auth-guard": "export async function requireSession() { return null; }",
    nodemailer:
      "export default { createTransport: () => ({ sendMail: async (m) => { globalThis.__fakeMails(m); return {}; } }) };",
  },
});
Object.assign(process.env, {
  LITELLM_BASE_URL: "http://127.0.0.1:1",
  LITELLM_MASTER_KEY: "test-master",
  ALERT_CRON_TOKEN: "test-cron-token",
  HUB_API_TOKEN: "test-hub-token",
  SMTP_HOST: "smtp.invalid",
  SMTP_FROM: "from@example.invalid",
  ALERT_EMAIL_TO: "to@example.invalid",
});
console.warn = console.error = () => {};

export const req = (method, path, { body, token } = {}) => {
  const url = `http://test.local${path}`;
  const r = new Request(url, {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  r.nextUrl = new URL(url);
  return r;
};
export const ctx = (id) => ({ params: Promise.resolve({ id: String(id) }) });
export const queries = (re) => fake.log.filter((q) => re.test(q.sql));
/** 真的會改到閘道的呼叫（查模型清單不算）。 */
export const writes = () => fake.calls.filter((c) => c.path !== "/model/info");
