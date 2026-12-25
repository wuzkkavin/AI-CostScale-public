"use client";

import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button, DataState, Dialog } from "@/components/ui";
import { findMatches, manualIndex, searchManual, searchTerms, type ManualChapter } from "@/lib/manual";

/** 標題捲到離頂端這麼近，就算「正在看這一段」。要比 manual.css 的 scroll-margin-top 大一點。 */
const READING_LINE = 110;
/** 標示的名稱，樣式在 manual.css 的 ::highlight()。 */
const HIT = "manual-hit";
const HIT_NOW = "manual-hit-now";

type ZoomImage = { src: string; width: number; height: number; caption: string };

/** 內文沒變就不重畫：重畫會換掉裡面的文字節點，標示好的位置會跟著消失。 */
const Html = memo(function Html({ html }: { html: string }) {
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
});

/** 看得到的章節裡，所有符合搜尋字的位置，由上到下。只記位置，不改動內文。 */
function findRanges(box: HTMLElement, query: string): Range[] {
  const blocks = box.querySelectorAll(".manual-chapter:not([hidden]) > :is(h2, div:not([hidden]))");
  return [...blocks].flatMap((block) => {
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    return findMatches(nodes.map((n) => n.data), query).map(({ start, end }) => {
      const range = new Range();
      range.setStart(nodes[start[0]], start[1]);
      range.setEnd(nodes[end[0]], end[1]);
      return range;
    });
  });
}

/** 標出全部符合的字，正在看的那一個用另一種底色。不支援的瀏覽器沒有底色，仍然會捲過去。 */
function paint(ranges: Range[], now: number) {
  if (!("highlights" in CSS)) return;
  CSS.highlights.set(HIT, new Highlight(...ranges));
  const top = new Highlight(...ranges.slice(now, now + 1));
  top.priority = 1;
  CSS.highlights.set(HIT_NOW, top);
}

function unpaint() {
  if (!("highlights" in CSS)) return;
  CSS.highlights.delete(HIT);
  CSS.highlights.delete(HIT_NOW);
}

/** 捲到畫面上方三分之一處，手機的鍵盤才不會蓋住。寬表格與程式碼要連左右一起捲。 */
function reveal(range: Range | undefined) {
  if (!range) return;
  const scroller = range.startContainer.parentElement?.closest<HTMLElement>(".table-scroll, pre");
  if (scroller) {
    const box = scroller.getBoundingClientRect();
    const hit = range.getBoundingClientRect();
    if (hit.left < box.left || hit.right > box.right) scroller.scrollLeft += hit.left - box.left - 24;
  }
  const line = range.getClientRects()[0];
  if (line) window.scrollBy({ top: line.top - window.innerHeight / 3, behavior: "instant" });
}

/** 放大看圖。先讓整張的寬度都看得到，要更大再按按鈕。 */
function ZoomDialog({ src, width, height, caption, onClose }: ZoomImage & { onClose: () => void }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  /** 圖有沒有比對話框寬過。按鈕出現後就留著：視窗變寬時收掉它，鍵盤焦點會跟著不見。 */
  const [wide, setWide] = useState(false);
  const [max, setMax] = useState(false);
  // 檔案本身是兩倍大小，放大到 1.4 倍還是清楚的。
  const maxWidth = Math.round(width * 1.4);

  useEffect(() => {
    if (!box) return;
    const watch = new ResizeObserver(() => {
      if (maxWidth > box.clientWidth) setWide(true);
    });
    watch.observe(box);
    return () => watch.disconnect();
  }, [box, maxWidth]);

  return (
    <Dialog
      size="full"
      title={caption}
      onClose={onClose}
      footer={wide ? <Button onClick={() => setMax((v) => !v)}>{max ? "看整張" : "放到最大"}</Button> : null}
    >
      <div ref={setBox} className={`manual-zoom${max ? " manual-zoom-max" : ""}`} tabIndex={0} role="region" aria-label="放大的圖">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} width={maxWidth} height={Math.round(height * 1.4)} alt={caption} />
      </div>
    </Dialog>
  );
}

export function ManualClient({ chapters }: { chapters: ManualChapter[] }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState(chapters[0]?.id ?? "");
  const searchId = useId();
  const tocId = useId();
  const content = useRef<HTMLDivElement>(null);
  const toc = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  /** 清掉搜尋之後才看得到的那一段：畫面更新後再捲過去。 */
  const jumpTo = useRef<string | null>(null);
  const ranges = useRef<Range[]>([]);
  /** 符合的字共幾處，正在看第幾處（從 0 算）。 */
  const [found, setFound] = useState({ total: 0, now: 0 });
  /** 點開來放大看的那一張圖。 */
  const [zoom, setZoom] = useState<ZoomImage | null>(null);

  const index = useMemo(() => manualIndex(chapters), [chapters]);
  const shown = useMemo(() => searchManual(chapters, index, query), [chapters, index, query]);
  const visible = useMemo(() => new Set(shown.flatMap((c) => [c.id, ...c.sections.map((s) => s.id)])), [shown]);
  const searching = searchTerms(query).length > 0;
  const hits = shown.reduce((n, c) => n + c.sections.length, 0);
  const active = shown.find((c) => c.id === current || c.sections.some((s) => s.id === current)) ?? shown[0];

  // 目前讀到哪一段：標題捲過讀取線的最後一個。
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const heads = [...(content.current?.querySelectorAll<HTMLElement>("[data-heading]") ?? [])].filter(
        (h) => h.offsetParent !== null
      );
      const passed = heads.filter((h) => h.getBoundingClientRect().top <= READING_LINE);
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      const now = atEnd && window.scrollY > 0 ? heads.at(-1) : (passed.at(-1) ?? heads[0]);
      if (now) setCurrent(now.id);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [visible]);

  // 目錄比畫面長時，讓目前那一項留在看得到的地方。只捲目錄自己，不動整頁。
  useEffect(() => {
    const box = toc.current;
    const item = box?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!box || !item) return;
    const top = item.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (top < 0 || top > box.clientHeight - 48) box.scrollTop += top - box.clientHeight / 3;
  }, [current, open]);

  // 標出符合的字，並捲到第一個。
  useEffect(() => {
    if (!searching) return;
    const frame = requestAnimationFrame(() => {
      ranges.current = content.current ? findRanges(content.current, query) : [];
      setFound({ total: ranges.current.length, now: 0 });
      paint(ranges.current, 0);
      reveal(ranges.current[0]);
    });
    return () => {
      cancelAnimationFrame(frame);
      ranges.current = [];
      unpaint();
    };
  }, [query, searching, visible]);

  // 網址帶著某一節時，瀏覽器會自己跳過去；但在背景分頁打開或網路慢時，內容比較晚才出現，
  // 瀏覽器已經放棄，畫面會停在最上面。捲過的（例如按上一頁回來）位置不動。
  useEffect(() => {
    if (window.scrollY > 0 || !window.location.hash) return;
    document.getElementById(decodeURIComponent(window.location.hash.slice(1)))?.scrollIntoView();
  }, []);

  useEffect(() => {
    const id = jumpTo.current;
    if (!id || searching) return;
    jumpTo.current = null;
    document.getElementById(id)?.scrollIntoView();
  }, [searching]);

  function search(next: string) {
    setQuery(next);
    // 篩選之後內容變短，先回到結果的開頭，才不會停在空白處。
    const box = content.current;
    if (box && box.getBoundingClientRect().top < 0) box.scrollIntoView();
  }

  /** 跳到下一個（1）或上一個（-1）符合的位置，到底了就從頭開始。 */
  function step(by: 1 | -1) {
    const total = ranges.current.length;
    if (total === 0) return;
    const now = (found.now + by + total) % total;
    setFound({ total, now });
    paint(ranges.current, now);
    reveal(ranges.current[now]);
  }

  function clear() {
    search("");
    input.current?.focus();
  }

  function onBodyClick(e: React.MouseEvent) {
    const img = (e.target as HTMLElement).closest(".manual-shot")?.querySelector("img");
    if (!img) return followHidden(e);
    const caption = img.closest("figure")?.querySelector("figcaption")?.textContent ?? "";
    setZoom({ src: img.getAttribute("src") ?? "", width: Number(img.getAttribute("width")), height: Number(img.getAttribute("height")), caption });
  }

  /** 搜尋時點了內文裡的連結，目標可能正被篩掉：先清掉搜尋再過去。 */
  function followHidden(e: React.MouseEvent) {
    const hash = (e.target as HTMLElement).closest("a")?.getAttribute("href") ?? "";
    if (!searching || !hash.startsWith("#")) return;
    const id = decodeURIComponent(hash.slice(1));
    if (document.getElementById(id)?.offsetParent) return;
    e.preventDefault();
    jumpTo.current = id;
    window.history.pushState(null, "", hash);
    setQuery("");
  }

  return (
    <div className="manual">
      <div
        className="manual-side"
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          if (open) {
            setOpen(false);
            toggle.current?.focus();
          } else if (query) {
            clear();
          }
        }}
      >
        <div className="manual-search" role="search">
          <label className="manual-search-label" htmlFor={searchId}>
            搜尋說明
          </label>
          <input
            ref={input}
            id={searchId}
            className="ui-input"
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              // 選字中的 Enter 是在選注音的字，不是要跳下一個。
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                step(e.shiftKey ? -1 : 1);
              }
              if (e.key !== "Escape" || !query) return;
              e.preventDefault();
              e.stopPropagation();
              clear();
            }}
            placeholder="例如 429、匯率"
            autoComplete="off"
          />
        </div>
        <button
          ref={toggle}
          type="button"
          className="manual-toggle"
          aria-expanded={open}
          aria-controls={tocId}
          onClick={() => setOpen((v) => !v)}
        >
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
          目錄
          <span className="manual-toggle-now">{active?.title}</span>
        </button>
        <div className="manual-found">
          <p className="manual-count" role="status">
            {!searching
              ? ""
              : hits === 0
                ? "沒有找到"
                : found.total > 0
                  ? `${found.now + 1} / ${found.total} 處`
                  : `找到 ${hits} 段`}
          </p>
          {searching && hits > 0 && found.total > 0 ? (
            <>
              <Button size="sm" onClick={() => step(-1)} aria-label="上一個符合的字">
                上一個
              </Button>
              <Button size="sm" onClick={() => step(1)} aria-label="下一個符合的字">
                下一個
              </Button>
            </>
          ) : null}
        </div>
        <nav ref={toc} id={tocId} className={`manual-toc${open ? " manual-toc-open" : ""}`} aria-label="說明的目錄">
          <ul>
            {shown.map((c, i) => {
              const subs = c === active || searching ? c.sections.filter((s) => s.title) : [];
              return (
                <li key={c.id}>
                  {c.part && c.part !== shown[i - 1]?.part ? <span className="manual-toc-part">{c.part}</span> : null}
                  <a
                    href={`#${c.id}`}
                    className={c === active ? "manual-toc-now" : undefined}
                    aria-current={c === active && !subs.some((s) => s.id === current) ? "true" : undefined}
                    onClick={() => setOpen(false)}
                  >
                    {c.title}
                  </a>
                  {subs.length > 0 ? (
                    <ul>
                      {subs.map((s) => (
                        <li key={s.id}>
                          <a
                            href={`#${s.id}`}
                            aria-current={s.id === current ? "true" : undefined}
                            onClick={() => setOpen(false)}
                          >
                            {s.title}
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </nav>
      </div>

      <div className="manual-body panel prose" ref={content} onClick={onBodyClick}>
        {searching && hits === 0 ? (
          <DataState
            kind="empty"
            title={`說明裡找不到「${query.trim()}」`}
            action={<Button onClick={clear}>清除搜尋</Button>}
          >
            換一個短一點的字試試，例如只打「金鑰」，或錯誤代號「403」。
          </DataState>
        ) : null}
        {chapters.map((c) => (
          <section key={c.id} className="manual-chapter" hidden={!visible.has(c.id)} aria-labelledby={c.id}>
            {c.aliases.map((a) => (
              <span key={a} id={a} className="manual-alias" />
            ))}
            <h2 id={c.id} data-heading>
              {c.title}
            </h2>
            {c.sections.map((s) => (
              <div key={s.id} hidden={!visible.has(s.id)}>
                {s.aliases.map((a) => (
                  <span key={a} id={a} className="manual-alias" />
                ))}
                {s.title ? (
                  <h3 id={s.id} data-heading>
                    {s.title}
                  </h3>
                ) : null}
                <Html html={s.html} />
              </div>
            ))}
          </section>
        ))}
      </div>

      {zoom ? <ZoomDialog {...zoom} onClose={() => setZoom(null)} /> : null}
    </div>
  );
}
