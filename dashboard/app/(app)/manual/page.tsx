import fs from "node:fs";
import path from "node:path";
import Link from "next/link";
import { marked } from "marked";
import { DataState, PageHead } from "@/components/ui";
import { fillUrls } from "@/lib/board-manual";
import { openBeside, splitManual, type ManualChapter } from "@/lib/manual";
import { wrapShots } from "@/lib/manual-shots";
import { dashboardUrl, gatewayUrl } from "@/lib/public-urls";
import { wrapTables } from "@/lib/wrap-tables";
import shots from "@/content/manual-shots.json";
import { ManualClient } from "./ManualClient";
import "./manual.css";

export const metadata = { title: "說明 · AI CostScale" };
export const dynamic = "force-dynamic";

/**
 * 使用說明。內容的唯一來源是 `content/manual.md`，這一頁只負責切章節與顯示；
 * 不把文字寫進 JSX，同一份說明若有兩個副本，兩邊一定會走鐘。
 *
 * 為什麼放 `content/` 而不是 `public/`：`public/` 底下的檔案不經登入守衛，
 * 任何人打得到網址就讀得到。Dockerfile 有一行專門把 content/ 複製進最終映像，
 * 不加那一行的話這一頁在容器裡會讀不到檔案。
 *
 * 截圖放在 public/manual-img，由 scripts/manual-shots.mjs 在示範站拍的，裡面只有假資料。
 * 那個資料夾不在 proxy.ts 的放行名單，沒登入一樣讀不到。
 *
 * ManualClient 用 dangerouslySetInnerHTML 是安全的：內容是隨映像一起打包的靜態檔，
 * 唯一從外面帶進來的是兩個對外網址（環境變數，只有主機管理者能設），而 fillUrls
 * 只放行乾淨的 http(s) 網址。若哪天改成可由介面編輯，這裡就必須先過消毒。
 */
export default async function ManualPage() {
  const file = path.join(process.cwd(), "content", "manual.md");
  let chapters: ManualChapter[] = [];
  try {
    const md = fillUrls(fs.readFileSync(file, "utf8"), gatewayUrl(), dashboardUrl());
    chapters = splitManual(await marked.parse(md, { gfm: true, breaks: false })).map((c) => ({
      ...c,
      sections: c.sections.map((s) => ({ ...s, html: openBeside(wrapShots(wrapTables(s.html, s.title ?? c.title), shots)) })),
    }));
  } catch (err) {
    // 原因帶有伺服器的檔案路徑，只寫進紀錄，不送到瀏覽器。
    console.error("[manual] 讀不到說明書：", err);
  }

  return (
    <>
      <PageHead title="說明" desc="忘記怎麼做時，從「你想做什麼」找。常用的步驟都有圖，按圖可以放大。" />
      <p className="manual-start">
        剛裝好、不確定下一步？<Link href="/?onboarding=1">回頭看「開始使用」</Link>，它會依現況顯示每一步做了沒。
      </p>
      {chapters.length === 0 ? (
        <section className="block">
          <div className="panel">
            <DataState kind="error" what="說明" />
            <details>
              <summary>給安裝的人看的原因</summary>
              <p>
                讀不到說明書的檔案，原因寫在儀表板的執行紀錄裡，開頭是 <code>[manual]</code>。先檢查 Dockerfile
                有沒有把 <code>content/</code> 複製進映像。
              </p>
            </details>
          </div>
        </section>
      ) : (
        <ManualClient chapters={chapters} />
      )}
    </>
  );
}
