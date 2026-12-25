"use client";

import Link from "next/link";
import { Button, Dialog, DialogClose } from "@/components/ui";
import { formatTaipei } from "@/lib/format";
import { noSpendText, openHref, spendLines, STATUSES, type BoardStatus, type CardData } from "@/lib/board-view";
import { isHttpUrl } from "@/lib/http-url";
import { periodText } from "@/lib/period-text";
import { money, StatusTags } from "./BoardCard";

const SOURCE = { github: "GitHub", pushed: "電腦自動推送", draft: "手動建立" } as const;

/** 一張卡片的全部內容。 */
export function DetailDialog({
  p,
  periodLabel,
  spendFailed,
  onClose,
  onEdit,
  onMove,
  onDelete,
}: {
  p: CardData;
  periodLabel: string;
  spendFailed: boolean;
  onClose: () => void;
  onEdit: () => void;
  onMove: () => void;
  onDelete: () => void;
}) {
  const lines = spendLines(p);
  const all = [...p.links.filter((l) => l.url), ...(p.url ? [{ label: "GitHub", url: p.url }] : [])];
  const links = all.filter((l) => isHttpUrl(l.url));
  const badLinks = all.filter((l) => !isHttpUrl(l.url));
  return (
    <Dialog
      title={p.title}
      size="lg"
      onClose={onClose}
      footer={
        <>
          {p.source !== "github" ? (
            <Button variant="danger" size="sm" className="pb-left" onClick={onDelete}>
              刪除卡片
            </Button>
          ) : null}
          <Button onClick={onMove}>移動</Button>
          <Button variant="primary" onClick={onEdit}>
            編輯
          </Button>
        </>
      }
    >
      <div className="pb-detail">
        <StatusTags p={p} />
        {p.path || all.length > 0 ? (
          <div>
            <div className="pb-links">
              {p.path ? (
                <a className="ui-btn ui-btn-default ui-btn-sm" href={openHref(p)}>
                  開啟資料夾
                </a>
              ) : null}
              {links.map((l, i) => (
                <a className="ui-btn ui-btn-default ui-btn-sm" key={i} href={l.url} target="_blank" rel="noreferrer">
                  {l.label || "連結"}
                  <span className="pb-sr">（開新分頁）</span>
                </a>
              ))}
            </div>
            {badLinks.map((l, i) => (
              <p className="pb-note pb-badurl" key={i}>
                {l.label ? `${l.label}：` : ""}
                {l.url}（這個網址不能點）
              </p>
            ))}
            {p.path ? (
              <p className="pb-note">
                按「開啟資料夾」沒有反應，是這台電腦還沒裝小幫手。做法看<Link href="/manual#board">說明頁的「專案看板」</Link>。
              </p>
            ) : null}
          </div>
        ) : null}
        <section>
          <h3>{periodText(periodLabel)}花費</h3>
          {spendFailed ? (
            <p className="pb-bad">讀取失敗，請重新整理這一頁。</p>
          ) : lines.length > 0 ? (
            <>
              {lines.map((l) => (
                <p key={l.label}>
                  {l.label} {money(l.text)}
                  {l.net !== null ? `（扣掉抵免後 ${money(l.net)}）` : ""}
                </p>
              ))}
              {lines.length > 1 ? <p className="pb-note">兩個數字有一部分重疊，不要相加。</p> : null}
            </>
          ) : (
            <>
              <p>{noSpendText(p)}</p>
              {noSpendText(p) === "還沒對應到軟體" ? (
                <p className="pb-note">
                  到<Link href="/apps">「軟體」</Link>按那個軟體的「詳細」，再按「編輯資料」，把「看板名」填成「{p.name}」。
                </p>
              ) : null}
            </>
          )}
        </section>
        {p.summary ? <Block title="說明" text={p.summary} /> : null}
        {p.progress ? <Block title="進度" text={p.progress} /> : null}
        {p.notes ? <Block title="備註" text={p.notes} /> : null}
        {p.cycles.length > 0 ? (
          <section>
            <h3>開發週期</h3>
            <ul className="pb-plain">
              {p.cycles.map((c, i) => (
                <li key={i}>
                  {c.start || "沒填開始日"} 到 {c.end || "進行中"}
                  {c.note ? `：${c.note}` : ""}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <section>
          <h3>其他資料</h3>
          <dl className="pb-facts">
            <Fact name="專案名稱" value={p.name} />
            <Fact name="分類" value={p.category || "未分類"} />
            <Fact name="所在電腦" value={p.host} />
            <Fact name="資料來源" value={SOURCE[p.source] + (p.source === "github" && p.owner ? `，帳號 ${p.owner}` : "")} />
            <Fact name="資料夾" value={p.path} />
            <Fact name="開啟工具" value={p.apps.join("、")} />
            <Fact name="內容更新" value={p.updatedAt} />
            <Fact name="最近有程式碼" value={p.lastActivity} />
            {p.source === "pushed" ? (
              <Fact name="最後收到推送" value={p.lastPushedAt ? formatTaipei(p.lastPushedAt) : "還沒收到"} />
            ) : null}
            <Fact name="標籤" value={p.tags.join("、")} />
          </dl>
        </section>
      </div>
    </Dialog>
  );
}

function Block({ title, text }: { title: string; text: string }) {
  return (
    <section>
      <h3>{title}</h3>
      <p className="pb-pre">{text}</p>
    </section>
  );
}

function Fact({ name, value }: { name: string; value: string }) {
  if (!value) return null;
  return (
    <div>
      <dt>{name}</dt>
      <dd>{value}</dd>
    </div>
  );
}

/** 移到另一個狀態。滑鼠、手指、鍵盤都用同一種方式。 */
export function MoveDialog({
  p,
  busy,
  onClose,
  onMove,
}: {
  p: CardData;
  busy: boolean;
  onClose: () => void;
  onMove: (to: BoardStatus) => unknown;
}) {
  return (
    <Dialog title={`把「${p.title}」移到哪裡？`} size="sm" onClose={onClose} busy={busy} footer={<DialogClose />}>
      <ul className="pb-move">
        {STATUSES.map((s) => (
          <li key={s.key}>
            <button type="button" disabled={busy || s.key === p.status} onClick={() => void onMove(s.key)}>
              <strong>
                {s.label}
                {s.key === p.status ? "（現在在這裡）" : ""}
              </strong>
              <span>
                {s.desc}
                {s.key === "planned" && p.status !== "planned" ? "會打開編輯視窗，按「儲存」才生效。" : ""}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {p.source === "github" ? (
        <p className="pb-note">移到「設計中」或「已完成」只改看板，不會改 GitHub 上的檔案。</p>
      ) : null}
    </Dialog>
  );
}
