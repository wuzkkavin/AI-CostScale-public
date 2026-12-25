/**
 * 說明頁由 markdown 產生的表格，包上與其他頁相同的橫捲外框。
 * 捲動由外框（可用鍵盤聚焦）負責，表格本身維持一般表格。
 * 表格的名稱取前面最近的標題；前面沒有標題時用 title。
 */
export function wrapTables(html: string, title = "說明"): string {
  let heading = title;
  return html.replace(
    /<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>|<table>|<\/table>/g,
    (tag: string, inner: string | undefined) => {
      if (inner !== undefined) {
        heading = inner.replace(/<[^>]+>/g, "").replaceAll('"', "&quot;").trim() || heading;
        return tag;
      }
      if (tag === "</table>") return "</table></div>";
      return `<div class="table-scroll" tabindex="0" role="region" aria-label="${heading}（表格）"><table>`;
    },
  );
}
