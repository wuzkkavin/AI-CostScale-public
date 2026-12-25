/** 說明頁的截圖：把 markdown 轉出來的圖片換成「可以點開放大的圖＋圖說」。 */

/** 每張圖的寬高（CSS 像素）與紅圈的數量，由 scripts/manual-shots.mjs 產生。 */
export type ShotInfo = { width: number; height: number; marks: number };

/**
 * 圖要自成一段：`![圖說](/manual-img/名稱.webp)`。
 * 寬高先寫在標籤上，瀏覽器會先留好位置；不寫的話，圖片陸續載入時，跳到某一節的畫面會一直跑掉。
 */
export function wrapShots(html: string, shots: Record<string, ShotInfo>): string {
  return html.replace(/<p><img src="(\/manual-img\/([\w-]+)\.webp)" alt="([^"]*)"><\/p>/g, (tag, src: string, name: string, caption: string) => {
    const s = shots[name];
    if (!s) return tag;
    return (
      `<figure><button type="button" class="manual-shot" aria-label="放大圖片：${caption}">` +
      `<img src="${src}" width="${s.width}" height="${s.height}" alt="" loading="lazy" decoding="async"></button>` +
      `<figcaption>${caption}</figcaption></figure>`
    );
  });
}
