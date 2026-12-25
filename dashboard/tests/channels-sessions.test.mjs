import { test } from "node:test";
import assert from "node:assert/strict";
import { recentOfSource } from "../lib/channels-sessions.ts";

const row = (source, i) => ({ source, id: `${source}-${i}` });

test("Claude 的 session 不會混進 Codex 清單，且先過濾再取筆數", () => {
  const rows = [
    ...Array.from({ length: 20 }, (_, i) => row("claude-code-local", i)),
    ...Array.from({ length: 18 }, (_, i) => row("codex-cli", i)),
  ];
  const got = recentOfSource(rows, "codex-cli", 15);
  assert.equal(got.length, 15);
  assert.ok(got.every((r) => r.source === "codex-cli"));
  assert.equal(got[0].id, "codex-cli-0");
});
