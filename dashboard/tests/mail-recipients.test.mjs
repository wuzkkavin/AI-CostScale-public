// docker-compose 會把沒填的變數傳成空字串：空字串要當成沒填。
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fake, reset } from "./fake-api.mjs";

const { alertRecipients, sendMail } = await import("../lib/mail.ts");
const { listGatewayModelNames } = await import("../lib/litellm.ts");
const original = { ...process.env };
afterEach(() => {
  for (const k of ["ALERT_EMAIL_TO", "AUTH_ALLOWED_EMAILS", "LITELLM_BASE_URL"]) {
    if (original[k] === undefined) delete process.env[k];
    else process.env[k] = original[k];
  }
});

for (const [title, own, allowed, want] of [
  ["有填就只寄給填的人", " a@x.test, b@x.test ,", "login@x.test", ["a@x.test", "b@x.test"]],
  ["沒有這個變數", undefined, "login@x.test,two@x.test", ["login@x.test", "two@x.test"]],
  ["空字串", "", "login@x.test", ["login@x.test"]],
  ["只有空白", "   ", "login@x.test", ["login@x.test"]],
  ["只有逗號與空白", " , ,", "login@x.test", ["login@x.test"]],
  ["兩個都沒填", "", "", []],
]) {
  test(`告警收件人：${title}`, () => {
    for (const [k, v] of [["ALERT_EMAIL_TO", own], ["AUTH_ALLOWED_EMAILS", allowed]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    assert.deepEqual(alertRecipients(), want);
  });
}

test("ALERT_EMAIL_TO 是空字串時，信真的寄給登入白名單", async () => {
  reset();
  Object.assign(process.env, { ALERT_EMAIL_TO: "", AUTH_ALLOWED_EMAILS: "login@x.test" });
  assert.deepEqual(await sendMail("主旨", "內容"), { ok: true });
  assert.equal(fake.mails[0].to, "login@x.test");
});

test("閘道網址是空字串時用預設值，不會拼出沒有主機的網址", async () => {
  reset({ gateway: () => ({ data: [{ model_name: "m" }] }) });
  process.env.LITELLM_BASE_URL = "";
  assert.deepEqual(await listGatewayModelNames(), ["m"]);
});
