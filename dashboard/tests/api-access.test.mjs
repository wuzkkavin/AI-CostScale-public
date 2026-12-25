// /api 預設要登入：放行清單的判斷，以及 proxy.ts 的 matcher 實際會比對到哪些路徑。
// 執行：node --test "tests/api-*.test.mjs"
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { isApiPath, isPublicApiRequest, PUBLIC_API_RULES, PROXY_SKIPPED_API_PATHS } from "../lib/api-access.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ALLOWED = [
  ["POST", "/api/otel/v1/metrics"],
  ["POST", "/api/cli-usage"],
  ["POST", "/api/board/push"],
  ["POST", "/api/board/sync"],
  ["POST", "/api/budgets/check"],
  ["POST", "/api/alerts/bridge"],
  ["GET", "/api/hub/spend"],
  ["GET", "/api/gemini-models"],
];

test("放行清單剛好是這些端點", () => {
  assert.deepEqual(
    PUBLIC_API_RULES.map((r) => `${r.method} ${r.path}`).sort(),
    ALLOWED.map(([m, p]) => `${m} ${p}`).sort()
  );
  for (const [m, p] of ALLOWED) assert.equal(isPublicApiRequest(m, p), true, `${m} ${p}`);
});

test("GET 端點也放行 HEAD，其他方法一律不放行", () => {
  assert.equal(isPublicApiRequest("HEAD", "/api/gemini-models"), true);
  assert.equal(isPublicApiRequest("HEAD", "/api/cli-usage"), false);
  for (const [allowed, p] of ALLOWED) {
    for (const m of ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      if (m !== allowed) assert.equal(isPublicApiRequest(m, p), false, `${m} ${p}`);
    }
  }
});

test("路徑變形不得放行", () => {
  for (const [m, p] of ALLOWED) {
    const variants = [
      `${p}/`,
      `${p}//`,
      p.toUpperCase(),
      p.replace("/api/", "/Api/"),
      p.replace("/api/", "//api/"),
      p.replace("/api/", "/api//"),
      p.replace("/api/", "/%61pi/"),
      `${p.slice(0, -1)}%${p.charCodeAt(p.length - 1).toString(16)}`,
      `${p}%2F`,
      `${p}%00`,
      `${p}/extra`,
      `${p}-extra`,
      `${p}extra`,
      `${p}.json`,
      `${p}.rsc`,
      `${p};x`,
      p.slice(0, -1),
      `/x${p}`,
      `${p}/../../apps`,
    ];
    for (const v of variants) assert.equal(isPublicApiRequest(m, v), false, `${m} ${v}`);
  }
});

test("登入系統自己的路徑照常放行，其他 /api/auth 底下的路徑不放行", () => {
  for (const p of ["providers", "session", "csrf", "signin", "signout", "error", "signin/google", "callback/google"]) {
    assert.equal(isPublicApiRequest("GET", `/api/auth/${p}`), true, p);
    assert.equal(isPublicApiRequest("POST", `/api/auth/${p}`), true, p);
  }
  for (const p of ["/api/auth", "/api/auth/", "/api/auth/anything", "/api/auth/session/x", "/api/auth/callback/a/b", "/api/authx/session", "/api/auth/callback/%2e%2e"]) {
    assert.equal(isPublicApiRequest("GET", p), false, p);
  }
  assert.equal(isPublicApiRequest("DELETE", "/api/auth/session"), false);
});

test("要登入的端點不放行", () => {
  for (const p of ["/api/apps", "/api/settings", "/api/upstream-keys", "/api/board/cards", "/api/usage/export", "/api/new-route"]) {
    for (const m of ["GET", "POST", "PATCH", "PUT", "DELETE", "HEAD"]) assert.equal(isPublicApiRequest(m, p), false, `${m} ${p}`);
  }
});

test("isApiPath：大小寫與編碼的寫法也算 API（回 401 而不是轉址）", () => {
  for (const p of ["/api", "/api/", "/api/apps", "/API/apps", "/%61pi/apps", "//api/apps"]) assert.equal(isApiPath(p), true, p);
  for (const p of ["/", "/apps", "/apis", "/apikeys/x", "/login", "/%E0%A4%A"]) assert.equal(isApiPath(p), false, p);
});

// ── proxy.ts 的 matcher：用 Next 自己的編譯器算，跟執行時同一套 ──
function compileMatcher() {
  const require = createRequire(path.join(root, "package.json"));
  const { getMiddlewareMatchers } = require("next/dist/build/analysis/get-page-static-info");
  const source = fs.readFileSync(path.join(root, "proxy.ts"), "utf8");
  const literal = source.match(/matcher:\s*\[[\s\S]*?("(?:[^"\\\n]|\\.)*")/);
  assert.ok(literal, "proxy.ts 裡找不到 matcher 字串");
  const matchers = getMiddlewareMatchers([JSON.parse(literal[1])], {});
  return (p) => matchers.some((m) => new RegExp(m.regexp).test(p));
}

test("matcher：API 與頁面都進 proxy，只有大量資料的兩支端點完全不進", () => {
  const matches = compileMatcher();
  assert.deepEqual([...PROXY_SKIPPED_API_PATHS].sort(), ["/api/cli-usage", "/api/otel/v1/metrics"]);
  for (const p of PROXY_SKIPPED_API_PATHS) {
    assert.equal(matches(p), false, p);
    for (const v of [`${p}/x`, `${p}x`, `${p}-x`, p.toUpperCase(), `/x${p}`]) assert.equal(matches(v), true, v);
  }
  for (const p of ["/", "/apps", "/api/apps", "/api/apps/1/models", "/api/new-route", "/api/board/push", "/api/otel/v1/logs", "/API/apps"]) {
    assert.equal(matches(p), true, p);
  }
  for (const p of ["/_next/static/a.js", "/logo.png", "/favicon.ico", "/login-illustration.png"]) assert.equal(matches(p), false, p);
});

// ── 與實際的路由檔對照 ──
function routeFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? routeFiles(full) : /^route\.(ts|js)x?$/.test(e.name) ? [full] : [];
  });
}
const apiDir = path.join(root, "app", "api");
const routes = routeFiles(apiDir).map((file) => {
  const url = "/api/" + path.relative(apiDir, path.dirname(file)).split(path.sep).join("/");
  const source = fs.readFileSync(file, "utf8");
  const methods = [...source.matchAll(/^export (?:async )?function (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/gm)].map((m) => m[1]);
  return { url, source, methods };
});

test("不進 proxy 的端點，路由檔只能有放行清單上的方法（多加一個就等於公開）", () => {
  for (const p of PROXY_SKIPPED_API_PATHS) {
    const route = routes.find((r) => r.url === p);
    assert.ok(route, p);
    assert.deepEqual(route.methods, PUBLIC_API_RULES.filter((r) => r.path === p).map((r) => r.method), p);
  }
});

test("放行清單每一條都對得到路由；清單外的路由每個方法都自己再檢查一次登入", () => {
  for (const rule of PUBLIC_API_RULES) {
    assert.ok(routes.find((r) => r.url === rule.path)?.methods.includes(rule.method), `${rule.method} ${rule.path}`);
  }
  for (const route of routes) {
    if (route.url.startsWith("/api/auth/")) {
      assert.equal(route.url, "/api/auth/[...nextauth]");
      continue;
    }
    const needSession = route.methods.filter((m) => !PUBLIC_API_RULES.some((r) => r.path === route.url && r.method === m));
    const calls = route.source.match(/await requireSession\(\)/g)?.length ?? 0;
    assert.ok(calls >= needSession.length, `${route.url}：${needSession.join("、")} 要各自呼叫 requireSession()`);
  }
});
