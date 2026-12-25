// 拍說明書的截圖：在示範站上照著步驟真的按一遍，標上紅圈數字，存成 public/manual-img/*.webp，
// 並把每張圖的寬高寫進 content/manual-shots.json（頁面先留好位置，圖片載入時畫面才不會跳動）。
//
// 畫面改版後重拍：
//   1. bash scripts/dev/dev-db.sh
//   2. node dashboard/scripts/manual-demo.mjs          （示範站，另開一個視窗，等它印出 Ready）
//   3. 設好 PLAYWRIGHT_CORE（playwright-core 套件的資料夾），再執行
//      node dashboard/scripts/manual-shots.mjs [只拍名稱裡有這些字的，用逗號分開]
//      示範站不是開在 3219 時，設 MANUAL_DEMO_PORT。設 MANUAL_SHOTS_OUT=資料夾，圖會存到那裡，
//      不動說明書的圖，用來比對畫面有沒有變。
//   4. 重跑第 1 步，換回平常的假資料。
// 全部重拍前先重開示範站：有幾張會真的新增軟體、儲存設定，資料會跟著變。
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encode } from "next-auth/jwt";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const elsewhere = process.env.MANUAL_SHOTS_OUT;
const outDir = elsewhere ? path.resolve(elsewhere) : path.join(root, "public", "manual-img");
const listFile = elsewhere ? path.join(outDir, "manual-shots.json") : path.join(root, "content", "manual-shots.json");
const base = `http://127.0.0.1:${process.env.MANUAL_DEMO_PORT ?? "3219"}`;
const only = (process.argv[2] ?? "").split(",").filter(Boolean);
const SCALE = 2;

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE ?? "playwright-core");

// ── 找東西用的小工具 ──
const dlg = (p) => p.locator("dialog[open]").last();
// 用看得到的字找，不用 aria-label：清單裡的按鈕，aria-label 會多寫是哪一列的。
const byText = (tag) => (scope, name) => scope.locator(tag).filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) }).first();
const btn = byText("button, a.ui-btn");
const link = byText("a");
const field = (scope, label) => scope.getByLabel(label).first();
const panel = (p, title) => p.locator(".panel, .ui-disclosure, section").filter({ has: p.getByRole("heading", { name: title }) }).last();
const fold = (p, title) => p.locator("details").filter({ has: p.locator("summary", { hasText: title }) }).last();
const row = (p, text) => p.locator(".apps-item").filter({ hasText: text }).first();
const heading = (p, title) => p.getByRole("heading", { name: title }).first();
const open = async (p, title) => {
  const d = fold(p, title);
  if (!(await d.evaluate((el) => el.open))) await d.locator("summary").first().click();
  return d;
};
/** 打開某個軟體的「詳細」。 */
const openApp = async (p, name) => {
  await btn(row(p, name), "詳細").click();
  await p.getByRole("heading", { name: "可用模型" }).waitFor();
};
const nav = (p, name) => p.locator("header, nav").getByRole("link", { name, exact: true }).first();

/**
 * 每一張圖。to 是要打開的頁面；run 做完步驟後回傳：
 *   area  要入鏡的範圍（一個或好幾個元素，取它們合起來的範圍）
 *   marks 要圈起來的元素，依序標 1、2、3……；數字會擋到字的，用 at(元素, "left") 指定放哪裡
 */
const at = (el, where) => ({ el, where });
const SHOTS = {};
const shot = (name, to, run, opt = {}) => (SHOTS[name] = { to, run, ...opt });

// ── 開始之前 ──
shot("login", "/login", async (p) => ({ area: p.locator(".login-card"), marks: [field(p, "帳號"), field(p, "密碼"), p.getByRole("button", { name: "登入", exact: true })] }), { out: true });
shot("layout", "/", async (p) => ({
  area: [p.locator("header").first(), p.getByRole("heading", { name: "總覽", level: 1 }), p.locator(".todo, [class*=todo]").first()],
  marks: [p.locator("nav").first(), at(btn(p, "切換到大屏").locator("xpath=.."), "button"), p.locator(".seg").first(), p.getByText("待處理事項").first(), link(p, "本頁說明")],
}), { todo: true });
shot("range", "/", async (p) => {
  await btn(p, "自訂").click();
  const pop = p.locator(".seg-pop");
  return { area: [p.locator(".seg").first(), pop], marks: [btn(p, "自訂"), pop.locator("input").nth(0), pop.locator("input").nth(1), at(pop.getByRole("button").last(), "left")] };
});
shot("logout", "/", async (p) => ({ area: p.locator("header").first(), marks: [p.getByRole("button", { name: "登出" })] }));

// ── 接第一個軟體 ──
shot("add-key-open", "/keys", async (p) => ({
  area: [p.locator("header").first(), p.getByRole("heading", { name: "金鑰與模型", level: 1 }), btn(p, "新增供應商金鑰")],
  marks: [nav(p, "金鑰與模型"), btn(p, "新增供應商金鑰")],
}));
const fakeKey = "example-key-0000000000000000";
shot("add-key-form", "/keys", async (p) => {
  await btn(p, "新增供應商金鑰").click();
  const d = dlg(p);
  await field(d, "金鑰").fill(fakeKey);
  return { area: d, marks: [field(d, "供應商"), field(d, "金鑰"), field(d, "加到哪個模型名稱"), btn(d, "檢查並新增")] };
});
shot("add-key-new-model", "/keys", async (p) => {
  await btn(p, "新增供應商金鑰").click();
  const d = dlg(p);
  await field(d, "供應商").selectOption({ label: await d.locator("option", { hasText: "OpenRouter" }).first().innerText() });
  await field(d, "金鑰").fill(fakeKey);
  await btn(d, "用這把金鑰讀取模型").click();
  await field(d, "新的模型名稱").fill("my-first-model");
  await d.getByText(/讀到 \d+ 個模型/).waitFor();
  await field(d, "實際模型").selectOption({ index: 1 });
  return {
    area: d,
    marks: [field(d, "新的模型名稱"), btn(d, "用這把金鑰讀取模型"), field(d, "實際模型"), field(d, "計費方式"), btn(d, "檢查並新增")],
  };
});
shot("queue", "/keys", async (p) => {
  const d = await open(p, "套用紀錄");
  await d.getByText("成功").first().waitFor();
  return { area: d, marks: [d.locator("summary"), at(d.locator("td", { hasText: /^成功$/ }).first(), "left")] };
});
shot("new-app-open", "/apps", async (p) => ({
  area: [p.locator("header").first(), p.getByRole("heading", { name: "軟體", level: 1 }), btn(p, "新增軟體")],
  marks: [nav(p, "軟體"), btn(p, "新增軟體")],
}));
shot("new-app-form", "/apps", async (p) => {
  await btn(p, "新增軟體").click();
  const d = dlg(p);
  await field(d, "軟體名稱").fill("my-chatbot");
  return { area: d, marks: [field(d, "軟體名稱"), btn(d, "新增並產生金鑰")] };
});
shot("new-app-key", "/apps", async (p) => {
  await btn(p, "新增軟體").click();
  await field(dlg(p), "軟體名稱").fill("my-chatbot");
  await btn(dlg(p), "新增並產生金鑰").click();
  await btn(p, "複製金鑰").waitFor();
  const d = dlg(p);
  return { area: d, marks: [btn(d, "複製金鑰"), btn(d, "複製整份接入資料"), btn(d, "我已經存好，關閉")] };
}, { writes: true });
shot("requests-ok", "/usage/requests", async (p) => ({
  area: [p.locator("header").first(), p.locator("tbody tr").nth(3)],
  marks: [nav(p, "用量明細"), link(p, "請求紀錄"), p.locator("tbody tr").first()],
}));
shot("requests-detail", "/usage/requests", async (p) => {
  const r = p.locator("tbody tr").filter({ hasText: "失敗" }).first();
  await btn(r, "詳細").click();
  const why = p.getByText("失敗原因").first();
  await why.waitFor();
  return { area: [r, r.locator("xpath=following-sibling::tr[1]")], marks: [r.getByRole("button").first(), why.locator("xpath=..")] };
});

// ── 總覽 ──
shot("home-top", "/", async (p) => {
  const cells = p.locator(".home-strip > *");
  return { area: cells, marks: [0, 1, 2, 3].map((i) => cells.nth(i).locator("h2")) };
});
shot("home-daily", "/", async (p) => ({ area: panel(p, "每天花多少"), marks: [fold(p, "看每一天的數字").locator("summary")] }));
shot("home-where", "/", async (p) => {
  const titles = ["花在哪些軟體", "軟體用掉的訂閱額度", "花在哪些模型", "token 用在哪裡"];
  return { area: titles.map((t) => panel(p, t)), marks: [...titles.map((t) => heading(p, t)), p.getByText("匯出 CSV")] };
});
shot("home-sub-value", "/", async (p) => ({ area: panel(p, "訂閱划不划算"), marks: [p.getByText(/用訂閱比走 API/).first()] }));
shot("home-sub-left", "/", async (p) => ({ area: panel(p, "訂閱額度還剩多少"), marks: [] }));
shot("todo", "/", async (p) => ({
  area: p.getByText("待處理事項").first().locator("xpath=ancestor::section[1] | ancestor::aside[1]").first(),
  marks: [p.getByRole("link", { name: "看預算" }), btn(p, "知道了")],
}), { todo: true });

// ── 軟體 ──
shot("apps-list", "/apps", async (p) => ({ area: [p.locator(".apps-head"), p.locator(".apps-list")], marks: [btn(row(p, "客服機器人"), "詳細")] }));
shot("app-detail", "/apps", async (p) => {
  await openApp(p, "客服機器人");
  const b = ["調整每月硬上限", "設定可用模型", "設定訂閱額度", "編輯資料", "重新簽發金鑰", "封存這個軟體"].map((n) => at(btn(p, n), "right"));
  return { area: row(p, "客服機器人"), marks: b };
});
shot("app-limit", "/apps", async (p) => {
  await openApp(p, "官網問答");
  await btn(p, "設定每月硬上限").click();
  const d = dlg(p);
  await d.locator("#app-limit").fill("500");
  return { area: d, marks: [d.locator(".apps-bar").first(), d.locator("#app-limit"), btn(d, "儲存上限")] };
});
shot("app-models", "/apps", async (p) => {
  await openApp(p, "客服機器人");
  await btn(p, "設定可用模型").click();
  const d = dlg(p);
  return { area: d, marks: [d.locator("fieldset").first(), field(d, "預設模型（選填）"), btn(d, "儲存可用模型")] };
});
shot("apps-resync", "/apps", async (p) => {
  const d = await open(p, "重新同步可用模型");
  return { area: d, marks: [d.locator("summary"), btn(d, "重新同步全部軟體")] };
});
shot("app-meta", "/apps", async (p) => {
  await openApp(p, "客服機器人");
  await btn(p, "編輯資料").click();
  const d = dlg(p);
  return { area: d, marks: [field(d, "看板名"), btn(d, "儲存資料")] };
});
shot("app-rotate", "/apps", async (p) => {
  await openApp(p, "客服機器人");
  await btn(p, "重新簽發金鑰").click();
  return { area: dlg(p), marks: [btn(dlg(p), "重新簽發")] };
});
shot("app-archive", "/apps", async (p) => {
  await openApp(p, "會議紀錄");
  await btn(p, "封存這個軟體").click();
  const d = dlg(p);
  await d.locator("input").first().fill("會議紀錄");
  return { area: d, marks: [d.locator("input").first(), btn(d, "封存")] };
});
shot("app-subs", "/apps", async (p) => {
  await openApp(p, "文章摘要");
  await btn(p, "設定訂閱額度").click();
  const d = dlg(p);
  await d.locator("input[type=checkbox]").nth(1).check();
  return { area: d, marks: [d.locator("input[type=checkbox]").nth(1).locator("xpath=ancestor::label[1] | ancestor::*[contains(@class,'ui-field')][1]").last(), btn(d, "儲存訂閱額度")] };
});

// ── 金鑰與模型 ──
shot("keys-list", "/keys", async (p) => ({
  area: p.locator("table").first(),
  marks: [p.locator("table").first().locator("tbody tr td:nth-child(2)").first(), btn(p, "測試"), btn(p, "移除")],
}));
shot("key-test-start", "/keys", async (p) => {
  await btn(p, "測試").click();
  return { area: dlg(p), marks: [btn(dlg(p), "開始測試")] };
});
shot("key-test", "/keys", async (p) => {
  await btn(p, "測試").click();
  await btn(dlg(p), "開始測試").click();
  await dlg(p).getByText("測試成功").waitFor();
  return { area: dlg(p), marks: [dlg(p).getByText("測試成功").first()] };
});
shot("key-remove", "/keys", async (p) => {
  await btn(p, "移除").click();
  return { area: dlg(p), marks: [btn(dlg(p), "移除金鑰")] };
});
shot("models-list", "/keys", async (p) => {
  const t = p.locator("table").filter({ hasText: "實際模型" }).first();
  return { area: [p.getByText("找模型").first(), p.getByLabel("找模型"), t.locator("tbody tr").nth(5)], marks: [p.getByLabel("找模型"), btn(t, "換掉"), btn(t, "改單價"), btn(t, "停用")] };
});
shot("model-swap", "/keys", async (p) => {
  await btn(p.locator("tr", { hasText: "gemini-3.1-pro" }), "換掉").click();
  const d = dlg(p);
  await d.locator("input[type=radio]").nth(1).check();
  return { area: d, marks: [field(d, "可以換的模型"), btn(d, "換成這個模型")] };
});
shot("model-off", "/keys", async (p) => {
  await btn(p.locator("tr", { hasText: "groq-free" }), "停用").click();
  return { area: dlg(p), marks: [btn(dlg(p), "停用模型")] };
});
shot("model-on", "/keys", async (p) => {
  const d = await open(p, "已停用的模型");
  return { area: d, marks: [d.locator("summary"), btn(d, "啟用")] };
});
shot("model-price", "/keys", async (p) => {
  await btn(p, "改單價").click();
  const d = dlg(p);
  return { area: d, marks: [field(d, "輸入，每百萬 token"), field(d, "輸出，每百萬 token"), btn(d, "儲存單價")] };
});
shot("free-tier", "/keys", async (p) => ({ area: panel(p, "免費額度"), marks: [btn(p, "新增免費額度項目"), btn(p, "改上限")] }));
shot("free-tier-form", "/keys", async (p) => {
  await btn(p, "新增免費額度項目").click();
  const d = dlg(p);
  await d.locator("input").first().fill("1000");
  return { area: d, marks: [d.locator("select").first(), d.locator("input").first(), btn(d, "新增項目")] };
});

// ── 訂閱 ──
shot("subs-list", "/subscriptions", async (p) => ({
  area: [btn(p, "新增訂閱"), panel(p, "訂閱清單")],
  marks: [btn(p, "新增訂閱"), btn(p, "編輯"), btn(p, "停用")],
}));
shot("sub-form", "/subscriptions", async (p) => {
  await btn(p, "新增訂閱").click();
  const d = dlg(p);
  await field(d, "服務名稱").fill("ChatGPT");
  await field(d, "方案（選填）").fill("Plus");
  await d.locator("input[inputmode=decimal]").first().fill("20");
  await field(d, "扣款日").selectOption("10");
  return { area: d, marks: [field(d, "服務名稱"), field(d, "幣別"), d.locator("input[inputmode=decimal]").first(), field(d, "扣款日"), btn(d, "新增訂閱")] };
});
shot("charges", "/subscriptions", async (p) => ({ area: panel(p, "扣款歷史"), marks: [btn(p, "填實際金額"), btn(p, "補記一筆扣款")] }));
shot("charge-actual", "/subscriptions", async (p) => {
  await btn(p, "填實際金額").click();
  const d = dlg(p);
  await d.locator("input").first().fill("650");
  return { area: d, marks: [d.locator("input").first(), btn(d, "儲存實際金額")] };
});
shot("charge-add", "/subscriptions", async (p) => {
  await btn(p, "補記一筆扣款").click();
  const d = dlg(p);
  await d.locator("input[inputmode=decimal]").first().fill("80");
  return { area: d, marks: [field(d, "哪一個訂閱"), field(d, "哪一天扣的"), d.locator("input[inputmode=decimal]").first(), btn(d, "下一步")] };
});
shot("fx", "/subscriptions", async (p) => {
  const d = await open(p, "匯率與手續費");
  return { area: d, marks: [d.locator("summary"), d.locator("input").first(), d.getByRole("button").last()] };
});

// ── 預算告警 ──
shot("budgets", "/budgets", async (p) => ({ area: [btn(p, "新增預算"), panel(p, "預算提醒")], marks: [btn(p, "新增預算"), btn(p, "編輯")] }));
shot("budget-form", "/budgets", async (p) => {
  await btn(p, "新增預算").click();
  const d = dlg(p);
  const amount = d.locator("input[inputmode=decimal]").first();
  await field(d, "要看誰的花費").selectOption({ label: "單一軟體" }).catch(() => d.getByText("單一軟體").click());
  await amount.fill("500");
  return { area: d, marks: [d.getByText("單一軟體").first().locator("xpath=ancestor::*[contains(@class,'ui-field')][1]"), amount, btn(d, "新增預算")] };
});
shot("spike", "/budgets", async (p) => {
  await btn(p, "調整門檻").click();
  const d = dlg(p);
  return { area: d, marks: [d.locator("input").nth(0), d.locator("input").nth(1), btn(d, "儲存門檻")] };
});

// ── 用量明細 ──
shot("usage-tabs", "/usage", async (p) => ({
  area: [p.getByRole("heading", { name: "用量明細", level: 1 }), p.getByText("有送資料進來的工具").first().locator("xpath=.."), p.getByText("Codex 本週額度已用").locator("xpath=.."), p.getByText("全部 token").first().locator("xpath=..")],
  marks: [link(p, "請求紀錄").locator("xpath=.."), link(p, "通道狀態").locator("xpath=..")],
}));
shot("usage-send", "/usage", async (p) => ({ area: panel(p, "訂閱工具的用量有沒有進來"), marks: [fold(p, "把電腦上的用量接進來").locator("summary")] }));
shot("usage-status", "/usage?view=status", async (p) => ({
  area: [link(p, "通道狀態").locator("xpath=.."), p.getByText("檢查時間").first().locator("xpath=.."), p.getByText("目前載入").first()],
  marks: [link(p, "通道狀態"), p.getByText("目前載入").first().locator("xpath=.."), p.getByText("可以用訂閱額度呼叫模型").locator("xpath=..")],
}));
shot("usage-saving", "/usage?view=saving", async (p) => {
  const s = panel(p, "換模型試算");
  return { area: [link(p, "省錢建議").locator("xpath=.."), s], marks: [link(p, "省錢建議"), s.getByText("官網問答").first()] };
});
shot("requests-filter", "/usage/requests", async (p) => ({
  area: [p.getByRole("heading", { name: "逐筆紀錄" }), p.getByText("只看昨天"), p.locator("tbody tr").nth(2)],
  marks: [field(p, "軟體"), field(p, "排序"), btn(p, "套用篩選"), p.getByText("只看昨天")],
}));
shot("requests-feature", "/usage/requests", async (p) => {
  const s = panel(p, "每個功能的合計");
  return { area: s, marks: [s.locator("tbody a").first()] };
});
shot("billing-top", "/usage/billing", async (p) => ({
  area: ["原價合計", "贈金與折扣抵掉", "實際要付", "帳單資料到"].map((t) => p.getByText(t).first().locator("xpath=ancestor::*[2]")),
  marks: [],
}));
shot("credit", "/usage/billing", async (p) => ({
  area: panel(p, "贈金餘額"),
  marks: [at(link(p, "開啟控制台"), "right"), btn(p, "校正"), btn(p, "補記贈金"), btn(p, "警示線")],
}));
shot("credit-fix", "/usage/billing", async (p) => {
  await btn(p, "校正").click();
  const d = dlg(p);
  await d.locator("input").first().fill("8500");
  return { area: d, marks: [d.locator("input").first(), btn(d, "儲存餘額")] };
});

// ── 專案看板、大屏、設定、說明 ──
shot("board", "/projects", async (p) => ({
  area: [btn(p, "新增專案"), p.getByRole("heading", { name: "專案看板", level: 1 }), p.getByRole("button", { name: "移動" }).last().locator("xpath=ancestor::*[contains(@class,'card')][1]"), btn(p, "詳細")],
  marks: [btn(p, "新增專案"), btn(p, "詳細"), btn(p, "移動"), btn(p, "看板設定")],
}));
shot("board-add", "/projects", async (p) => {
  await btn(p, "新增專案").click();
  const d = dlg(p);
  await field(d, "專案名稱").fill("官網改版");
  return { area: d, marks: [field(d, "專案名稱"), btn(d, "新增專案")] };
});
shot("board-edit", "/projects", async (p) => {
  await btn(p, "詳細").click();
  await btn(dlg(p), "編輯").waitFor();
  return { area: dlg(p), marks: [btn(dlg(p), "編輯")] };
});
shot("board-move", "/projects", async (p) => {
  await btn(p, "移動").click();
  await p.waitForTimeout(300);
  const top = (await p.locator("dialog[open]").count()) ? dlg(p) : p.locator("[role=menu]").first();
  return { area: [top, btn(p, "移動")], marks: [top.locator("button", { hasText: "已完成" }).first()] };
});
shot("bigscreen", "/bigscreen", async (p) => {
  await p.waitForTimeout(4000); // 等圖表畫完
  return { area: p.locator("body"), marks: [p.getByText("返回儀表板").first()] };
}, { size: { width: 1600, height: 900 }, scale: 1 });
shot("settings", "/settings", async (p) => ({
  area: [p.getByRole("heading", { name: "提醒與預算" }), p.locator(".setpage-row", { hasText: "寄信功能" })],
  marks: [btn(p.locator(".setpage-row", { hasText: "預算提醒" }), "前往修改"), p.locator(".setpage-row", { hasText: "寄信功能" }).locator(".setpage-where")],
}));
shot("help-search", "/manual", async (p) => {
  await p.locator("input[type=search]").fill("匯率");
  // 搜尋會自己捲到找到的地方。等它捲完、回到最上面不再動，量到的位置才對。
  for (let still = 0; still < 4; ) {
    await p.waitForTimeout(250);
    still = (await p.evaluate(() => { const y = scrollY; window.scrollTo({ top: 0, behavior: "instant" }); return y; })) === 0 ? still + 1 : 0;
  }
  return { area: p.locator(".manual-side > *:not(.manual-toggle)"), marks: [p.locator("input[type=search]"), btn(p, "下一個"), p.locator(".manual-toc a").first()] };
});
shot("phone", "/", async (p) => ({
  area: p.locator("html"),
  marks: [p.locator("nav").first(), p.locator("header").getByRole("link", { name: "設定" }), p.locator("header").getByRole("link", { name: "說明" }), p.locator(".seg").first(), p.locator(".todo-fold")],
}), { size: { width: 375, height: 700 }, view: true, todo: true });

// ── 拍 ──
const token = await encode({
  token: { name: "示範帳號", email: "demo@example.com", sub: "demo" },
  secret: "manual-demo-only-not-a-secret-0123456789", // 與 manual-demo.mjs 相同，只有示範站認得
  salt: "authjs.session-token",
});
const browser = await chromium.launch({
  channel: "chromium",
  args: ["--use-angle=d3d11", "--ignore-gpu-blocklist"],
  ignoreDefaultArgs: ["--enable-unsafe-swiftshader"],
});

/** 新增金鑰會真的去問供應商，示範站沒有真的金鑰，所以在瀏覽器裡攔下來回假的結果。 */
async function fakeProvider(route) {
  if (route.request().method() !== "POST") return route.continue();
  const { op } = route.request().postDataJSON();
  const models = ["gpt-5.6-mini", "claude-haiku-5-5", "gemini-3.1-flash"].map((id) => ({
    id, label: "", group: "文字", tags: [], stage: "ga", expires: "", expiresFrom: "",
  }));
  return route.fulfill({ json: op === "list-models" ? { ok: true, models } : { ok: true, id: "demo" } });
}

/** 要圈的範圍與圓圈的位置（在瀏覽器裡執行）。圓圈要避開字：輸入框放右上角，按鈕放左上角，連結與標題放右邊。 */
function ringOf(el, where) {
  let r = el.getBoundingClientRect();
  if (r.width === 0) return null;
  const field = el.matches("input:not([type=checkbox]), select, textarea");
  const button = el.matches("button, summary") || parseFloat(getComputedStyle(el).borderLeftWidth) > 0;
  let at = "right"; // 數字放哪裡：不蓋住被圈的字，也不蓋住旁邊的字
  if (field) at = "field";
  else if (r.height > 60) at = "corner";
  else if (button) at = "button";
  else if (!el.matches("tr, :has(a, button)")) {
    // 標題常常整行寬，只圈有字的部分。
    const range = document.createRange();
    range.selectNodeContents(el);
    r = range.getBoundingClientRect();
  }
  if (where) at = where;
  const box = { x: r.x, y: r.y, width: r.width, height: r.height };
  const cx = { left: r.x - 18, field: r.right - 12, corner: r.x - 5, button: r.x - 4, right: r.right + (el.matches("a") ? 13 : 16) }[at];
  const cy = { left: r.y + r.height / 2, field: r.y - 4, corner: r.y - 5, button: r.y - 6, right: el.matches("a") ? r.y - 3 : r.y + r.height / 2 }[at];
  return { ...box, cx, cy };
}

async function take(name, { to, run, out, view, todo, size = { width: 1000, height: 1500 }, scale = SCALE }) {
  const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: scale, colorScheme: "light", reducedMotion: "reduce", locale: "zh-TW", timezoneId: "Asia/Taipei" });
  try {
    if (!out) await ctx.addCookies([{ name: "authjs.session-token", value: token, url: base }]);
    await ctx.addInitScript(() => localStorage.setItem("costscale-theme", "light"));
    const p = await ctx.newPage();
    p.setDefaultTimeout(4000);
    await p.route("**/api/upstream-keys", fakeProvider);
    await p.goto(base + to, { waitUntil: "load", timeout: 60000 });
    // 待處理事項每一頁都有，只有講到它的那幾張才留著。
    await p.addStyleTag({ content: `nextjs-portal${todo ? "" : ",.todo"}{display:none!important} *{caret-color:transparent!important}` });
    await p.waitForTimeout(500);
    const { area, marks } = await run(p);
    await p.waitForTimeout(250);

    const boxes = [];
    for (const a of [area].flat()) for (const one of await a.all()) boxes.push(await one.boundingBox());
    const scroll = await p.evaluate(() => ({ x: scrollX, y: scrollY, w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
    const rings = [];
    for (const m of marks) rings.push(await (m.el ?? m).first().evaluate(ringOf, m.where));
    if (rings.some((b) => !b)) throw new Error(`第 ${rings.findIndex((b) => !b) + 1} 個標示的東西看不到`);
    const R = 13;
    const all = [...boxes.filter(Boolean), ...rings, ...rings.map((b) => ({ x: b.cx - R + 12, y: b.cy, width: 0, height: 0 }))];
    const pad = view ? 0 : 16;
    const x = Math.max(0, Math.min(...all.map((b) => b.x)) - pad);
    const y = Math.max(-scroll.y, Math.min(...all.map((b) => b.y)) - pad);
    const w = Math.min(size.width, Math.max(...all.map((b) => b.x + b.width)) + pad) - x;
    const h = (view ? size.height : Math.min(scroll.h - scroll.y, Math.max(...all.map((b) => b.y + b.height)) + pad)) - y;

    const png = await p.screenshot({ fullPage: true, clip: { x: x + scroll.x, y: y + scroll.y, width: w, height: h } });
    const clamp = (v, max) => Math.min(Math.max(v, R + 2), max - R - 2);
    // 先畫完所有的框再畫數字：兩個按鈕靠很近時，後面的框才不會壓在前面的數字上。
    const frames = rings.map((b) => `<rect x="${b.x - x - 3}" y="${b.y - y - 3}" width="${b.width + 6}" height="${b.height + 6}" rx="7" fill="none" stroke="#d3261a" stroke-width="2.5"/>`);
    const numbers = rings
      .map((b, i) => {
        const [cx, cy] = [clamp(b.cx - x, w), clamp(b.cy - y, h)];
        return (
          `<circle cx="${cx}" cy="${cy}" r="${R}" fill="#d3261a" stroke="#fff" stroke-width="2"/>` +
          `<text x="${cx}" y="${cy + 5.5}" font-family="Arial, sans-serif" font-size="16" font-weight="700" fill="#fff" text-anchor="middle">${i + 1}</text>`
        );
      })
      .join("");
    const svg = frames.join("") + numbers;
    const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w * scale)}" height="${Math.round(h * scale)}" viewBox="0 0 ${w} ${h}">${svg}</svg>`);
    const info = await sharp(await sharp(png).composite([{ input: overlay, left: 0, top: 0 }]).png().toBuffer())
      .webp({ quality: 82, effort: 6 })
      .toFile(path.join(outDir, `${name}.webp`));
    return { width: Math.round(info.width / scale), height: Math.round(info.height / scale), marks: rings.length };
  } finally {
    await ctx.close();
  }
}

fs.mkdirSync(outDir, { recursive: true });
const done = {};
const names = Object.keys(SHOTS).filter((n) => only.length === 0 || only.some((o) => n.includes(o)));
const failed = [];
const work = async (queue) => {
  for (let name = queue.shift(); name; name = queue.shift()) {
    try {
      done[name] = await take(name, SHOTS[name]);
    } catch (err) {
      failed.push(name);
      console.error(`沒拍到 ${name}：${String(err.message).split("\n").slice(0, 3).join(" ")}`);
    }
  }
};
const queue = names.filter((n) => !SHOTS[n].writes);
await Promise.all([work(queue), work(queue), work(queue)]);
await work(names.filter((n) => SHOTS[n].writes)); // 會改到資料的最後拍，才不會影響別張
await browser.close();
const list = { ...(fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, "utf8")) : {}), ...done };
fs.writeFileSync(listFile, `${JSON.stringify(Object.fromEntries(Object.keys(SHOTS).filter((n) => list[n]).map((n) => [n, list[n]])), null, 2)}\n`);
console.log(`拍好 ${names.length - failed.length} 張，失敗 ${failed.length} 張。`);
process.exitCode = failed.length ? 1 : 0;
