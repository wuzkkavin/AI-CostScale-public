// 用 TypeScript 語法樹抽出畫面上的字：字串、樣板片段、JSX 文字，不含註解。
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith(".") || e.name === "node_modules") return [];
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

const isText = (n) =>
  ts.isStringLiteralLike(n) ||
  ts.isJsxText(n) ||
  n.kind === ts.SyntaxKind.TemplateHead ||
  n.kind === ts.SyntaxKind.TemplateMiddle ||
  n.kind === ts.SyntaxKind.TemplateTail;

/** 回傳 root 底下 app、components、lib 的所有字串，連續空白縮成一個。 */
export function uiStrings(root) {
  const out = [];
  for (const file of ["app", "components", "lib"].flatMap((d) => sources(path.join(root, d)))) {
    const src = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false);
    const visit = (n) => {
      if (isText(n)) {
        const text = n.text.replace(/\s+/g, " ").trim();
        if (text) out.push(text);
      }
      ts.forEachChild(n, visit);
    };
    visit(src);
  }
  return out;
}
