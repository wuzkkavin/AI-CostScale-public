"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, DataState, PageHead, useConfirm, useToast } from "@/components/ui";
import { filterBoard } from "@/lib/board-filter";
import {
  ATTENTION,
  EMPTY_CARD,
  moveAction,
  STATUSES,
  statusLabel,
  toEditable,
  type AttentionKey,
  type BoardStatus,
  type CardData,
  type EditableCard,
} from "@/lib/board-view";
import { formatTaipei } from "@/lib/format";
import { sendJson } from "@/lib/subs-send";
import { errorText } from "@/lib/ui-form";
import BoardCard from "./BoardCard";
import { DetailDialog, MoveDialog } from "./BoardModals";
import EditDialog from "./EditDialog";
import SettingsDialog from "./SettingsDialog";
import "./board.css";

type Editing = { card: EditableCard; moveTo?: BoardStatus };

export default function BoardClient({
  projects,
  failed,
  spendFailed,
  githubSyncedAt,
  githubRepoCount,
  hasGithubToken,
  categoryOptions,
  appOptions,
  listsFailed,
  periodLabel,
}: {
  projects: CardData[];
  /** 看板讀取失敗：不可以說成「還沒有專案」。 */
  failed: boolean;
  spendFailed: boolean;
  githubSyncedAt: string | null;
  githubRepoCount: number;
  hasGithubToken: boolean;
  categoryOptions: string[];
  appOptions: string[];
  /** 分類與開啟工具的清單讀取失敗。 */
  listsFailed: boolean;
  /** 花費算的是哪一段期間，跟著頁首的日期選單走。 */
  periodLabel: string;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();
  const [status, setStatus] = useState("all");
  const [category, setCategory] = useState("all");
  const [search, setSearch] = useState("");
  const [attention, setAttention] = useState<AttentionKey | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);
  const [reloading, startReload] = useTransition();

  /** 重新整理：有連接 GitHub 就先抓一次最新進度，再重新載入這一頁。 */
  async function refresh() {
    try {
      if (hasGithubToken) {
        const r = await sendJson<{ synced: number; tracked: number; missing?: string[] }>("/api/board/sync", "POST");
        const miss = r.missing?.length ?? 0;
        const text = `已抓回 GitHub 專案 ${r.synced}／${r.tracked} 個${miss ? `，另有 ${miss} 個找不到` : ""}。`;
        if (miss) toast.warn(text);
        else toast.success(text);
      } else {
        toast.success("已重新載入。");
      }
    } catch (err) {
      toast.error(`沒有抓到 GitHub 的最新進度：${errorText(err)}`);
    }
    startReload(() => router.refresh());
  }

  async function move(p: CardData, to: BoardStatus) {
    const action = moveAction(to);
    if (action === "edit") {
      setMovingId(null);
      setEditing({ card: toEditable(p), moveTo: to });
      return;
    }
    setBusy(true);
    try {
      await sendJson("/api/board/cards", "PATCH", { id: p.id, action });
      toast.success(`「${p.title}」已移到「${statusLabel(to)}」。`);
      setMovingId(null);
      startReload(() => router.refresh());
    } catch (err) {
      toast.error(`沒有移動成功：${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function remove(p: CardData) {
    const ok = await confirm({
      title: `刪除「${p.title}」這張卡片？`,
      body: (
        <>
          <p>卡片上的內容會一起刪掉，不能復原。電腦上的檔案和 GitHub 不會動到。</p>
          {p.source === "pushed" ? (
            <p>
              這張卡是電腦自動送上來的，那個專案的進度檔下次有變動時會再出現。要讓它不再出現，請把那個專案的
              doc/status.json 移走或改名。
            </p>
          ) : null}
        </>
      ),
      confirmLabel: "刪除卡片",
      danger: true,
      action: () => sendJson("/api/board/cards", "DELETE", { id: p.id }),
    });
    if (!ok) return;
    setOpenId(null);
    toast.success(`「${p.title}」已刪除。`);
    startReload(() => router.refresh());
  }

  // 那一類的卡都處理完之後，這個篩選會消失，條件也要跟著失效，不然清不掉。
  const isMatch = (key: AttentionKey) => ATTENTION.find((a) => a.key === key)!.test;
  const active = attention && projects.some(isMatch(attention)) ? attention : null;
  const { searched, byStatus, categories, list, category: shownCategory } = useMemo(
    () =>
      filterBoard(projects, {
        search,
        status,
        category,
        attention: active ? ATTENTION.find((a) => a.key === active)!.test : null,
      }),
    [projects, search, status, category, active]
  );
  // 按鈕上的數字要等於按下去之後看得到幾張，所以照目前的搜尋、狀態、分類算。
  const rest = filterBoard(projects, { search, status, category, attention: null }).list;
  const warnings = ATTENTION.filter((a) => projects.some(a.test)).map((a) => ({
    ...a,
    n: active === a.key ? list.length : rest.filter(a.test).length,
  }));

  const opened = projects.find((p) => p.id === openId);
  const moving = projects.find((p) => p.id === movingId);
  const addNew = () => setEditing({ card: EMPTY_CARD });
  const filtered = search.trim() !== "" || status !== "all" || shownCategory !== "all" || active !== null;
  function clearFilters() {
    setSearch("");
    setStatus("all");
    setCategory("all");
    setAttention(null);
  }

  return (
    <>
      <PageHead
        title="專案看板"
        desc="每個專案做到哪裡、這段期間花了多少。"
        help="board"
        actions={
          <>
            <Button onClick={refresh} loading={reloading} loadingLabel="重新整理中…">
              重新整理
            </Button>
            <Button onClick={() => setSettings(true)}>看板設定</Button>
            <Button variant="primary" onClick={addNew}>
              新增專案
            </Button>
          </>
        }
      />
      <section className="block">
        <p className="pb-note pb-lead">
          {failed
            ? "暫時讀不到 GitHub 專案的抓取紀錄。"
            : githubSyncedAt
              ? `GitHub 上的專案 ${githubRepoCount} 個，上次抓取是 ${formatTaipei(githubSyncedAt)}。`
              : hasGithubToken
                ? "GitHub 上的專案還沒抓過，先到「看板設定」勾選，再按「重新整理」。"
                : "目前沒有連接 GitHub。"}
          卡片怎麼自動出現、三種狀態差在哪，都寫在<Link href="/manual#board">看板使用說明</Link>。
        </p>
        {failed ? (
          <div className="panel">
            <DataState kind="error" what="專案看板" />
          </div>
        ) : projects.length === 0 ? (
          <div className="panel">
            <DataState
              kind="empty"
              title="還沒有專案"
              action={
                <Button variant="primary" onClick={addNew}>
                  新增專案
                </Button>
              }
            >
              先手動新增一張卡片就能用。要讓專案自動出現，在「看板設定」勾選 GitHub 上的專案。
            </DataState>
          </div>
        ) : (
          <>
            <div className="pb-filters">
              <div className="pb-seg" role="group" aria-label="狀態">
                {[{ key: "all", label: "全部" }, ...STATUSES].map((s) => (
                  <button key={s.key} type="button" aria-pressed={status === s.key} onClick={() => setStatus(s.key)}>
                    {s.label}
                    <span>{s.key === "all" ? searched.length : searched.filter((p) => p.status === s.key).length}</span>
                  </button>
                ))}
              </div>
              <select
                className="ui-input pb-select"
                aria-label="分類"
                value={shownCategory}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="all">全部分類（{byStatus.length}）</option>
                {categories.map(([c, n]) => (
                  <option key={c} value={c}>
                    {c}（{n}）
                  </option>
                ))}
              </select>
              <input
                className="ui-input pb-search"
                type="search"
                aria-label="搜尋專案"
                placeholder="搜尋名稱、說明、標籤"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            {warnings.length > 0 ? (
              <div className="pb-warn" role="group" aria-label="需要注意">
                <span>需要注意</span>
                {warnings.map((a) => (
                  <Button
                    key={a.key}
                    size="sm"
                    aria-pressed={active === a.key}
                    disabled={a.n === 0 && active !== a.key}
                    onClick={() => setAttention(active === a.key ? null : a.key)}
                  >
                    {a.label}（{a.n}）
                  </Button>
                ))}
              </div>
            ) : null}
            <p className="pb-note pb-count" role="status">
              顯示 {list.length}／{projects.length} 個專案。
              {filtered ? (
                <Button variant="text" size="sm" onClick={clearFilters}>
                  清除條件
                </Button>
              ) : null}
            </p>
            {list.length === 0 ? (
              <div className="panel">
                <DataState kind="empty" title="沒有符合條件的專案">
                  按上面的「清除條件」就會全部顯示。
                </DataState>
              </div>
            ) : (
              <ul className="pb-grid">
                {list.map((p) => (
                  <BoardCard
                    key={p.id}
                    p={p}
                    periodLabel={periodLabel}
                    spendFailed={spendFailed}
                    onOpen={() => setOpenId(p.id)}
                    onMove={() => setMovingId(p.id)}
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      {opened ? (
        <DetailDialog
          p={opened}
          periodLabel={periodLabel}
          spendFailed={spendFailed}
          onClose={() => setOpenId(null)}
          onEdit={() => setEditing({ card: toEditable(opened) })}
          onMove={() => setMovingId(opened.id)}
          onDelete={() => void remove(opened)}
        />
      ) : null}
      {moving ? (
        <MoveDialog p={moving} busy={busy} onClose={() => setMovingId(null)} onMove={(to) => move(moving, to)} />
      ) : null}
      {settings ? (
        <SettingsDialog
          hasGithubToken={hasGithubToken}
          onClose={() => setSettings(false)}
          onSaved={(trackedChanged) => {
            toast.success("看板設定已儲存。");
            if (trackedChanged) void refresh();
            else startReload(() => router.refresh());
          }}
        />
      ) : null}
      {editing ? (
        <EditDialog
          initial={editing.card}
          moveTo={editing.moveTo}
          categories={categoryOptions}
          appOptions={appOptions}
          listsFailed={listsFailed}
          onClose={() => setEditing(null)}
          onSaved={(title, notice) => {
            if (notice) toast.warn(`「${title}」已儲存。${notice}`);
            else toast.success(`「${title}」已儲存。`);
            startReload(() => router.refresh());
          }}
        />
      ) : null}
    </>
  );
}
