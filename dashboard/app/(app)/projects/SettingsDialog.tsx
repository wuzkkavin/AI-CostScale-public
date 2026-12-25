"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button, DataState, Dialog, DialogClose, DialogSubmit, Disclosure, Field, Notice } from "@/components/ui";
import { changedLists, type BoardLists } from "@/lib/board-view";
import { sendJson } from "@/lib/subs-send";

type Loaded = BoardLists & { repos: { full: string }[]; reposError: string | null };

/** 看板設定：要追蹤的 GitHub 專案、分類、開啟工具。 */
export default function SettingsDialog({
  hasGithubToken,
  onClose,
  onSaved,
}: {
  hasGithubToken: boolean;
  onClose: () => void;
  /** trackedChanged：追蹤清單有改，要重抓一次 GitHub。 */
  onSaved: (trackedChanged: boolean) => void;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [lists, setLists] = useState<BoardLists>({ tracked: [], categories: [], apps: [] });
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState("");

  useEffect(() => {
    let gone = false;
    sendJson<Loaded>("/api/board/settings", "GET").then(
      (d) => {
        if (gone) return;
        setLoaded(d);
        setLists({ tracked: d.tracked, categories: d.categories, apps: d.apps });
      },
      () => {
        if (!gone) setFailed(true);
      }
    );
    return () => {
      gone = true;
    };
  }, [attempt]);

  const changed = loaded ? changedLists(loaded, lists) : {};
  const dirty = Object.keys(changed).length > 0;

  async function save() {
    if (dirty) {
      await sendJson("/api/board/settings", "PUT", changed);
      onSaved(changed.tracked !== undefined);
    }
  }

  // 追蹤中但這次抓不到的專案也要列出來，不然看不到、也取消不掉。
  const all = loaded ? [...new Set([...loaded.repos.map((r) => r.full), ...loaded.tracked])] : [];
  const shown = all.filter((r) => r.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <Dialog
      title="看板設定"
      size="lg"
      onClose={onClose}
      dirty={dirty}
      onSubmit={loaded ? save : undefined}
      footer={
        loaded ? (
          <>
            <DialogClose />
            <DialogSubmit>儲存設定</DialogSubmit>
          </>
        ) : (
          <DialogClose>關閉</DialogClose>
        )
      }
    >
      {failed ? (
        <DataState
          kind="error"
          what="看板設定"
          onRetry={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        />
      ) : !loaded ? (
        <DataState kind="loading" what="看板設定" />
      ) : (
        <div className="pb-form">
          <section className="pb-set">
            <h3>追蹤的 GitHub 專案</h3>
            <p className="pb-note">勾選的會出現在看板上。取消勾選只是不顯示，不會動到 GitHub。</p>
            {!hasGithubToken ? (
              <Notice tone="info">
                還沒連接 GitHub，沒有專案可以勾選。做法看<Link href="/manual#board">說明頁的「專案看板」</Link>。
              </Notice>
            ) : loaded.reposError ? (
              <Notice tone="warn">{loaded.reposError}</Notice>
            ) : null}
            {all.length > 0 ? (
              <>
                <p className="pb-note" role="status">
                  已勾選 {lists.tracked.length} 個，共 {all.length} 個。
                </p>
                {all.length > 8 ? (
                  <Field label="搜尋專案">
                    <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
                  </Field>
                ) : null}
                <div className="pb-checks pb-checks-long" tabIndex={0} role="group" aria-label="GitHub 專案">
                  {shown.map((r) => (
                    <Field key={r} label={r}>
                      <input
                        type="checkbox"
                        checked={lists.tracked.includes(r)}
                        onChange={(e) =>
                          setLists({
                            ...lists,
                            tracked: e.target.checked ? [...lists.tracked, r] : lists.tracked.filter((x) => x !== r),
                          })
                        }
                      />
                    </Field>
                  ))}
                  {shown.length === 0 ? <p className="pb-note">沒有符合的專案。</p> : null}
                </div>
              </>
            ) : null}
          </section>
          <ListEditor
            title="分類"
            note="編輯卡片時從這裡挑。移除分類不會改到已經用了它的卡片。"
            placeholder="例如 記帳工具"
            items={lists.categories}
            onChange={(categories) => setLists({ ...lists, categories })}
          />
          <Disclosure title="開啟工具" hint={`${lists.apps.length} 個，要裝本機小幫手才用得到`}>
            <ListEditor
              note="編輯卡片時勾選要用哪些工具開啟資料夾。工具裝在哪裡，由每台電腦上的小幫手設定。"
              placeholder="例如 Antigravity"
              items={lists.apps}
              onChange={(apps) => setLists({ ...lists, apps })}
            />
          </Disclosure>
        </div>
      )}
    </Dialog>
  );
}

function ListEditor({
  title,
  note,
  placeholder,
  items,
  onChange,
}: {
  title?: string;
  note: string;
  placeholder: string;
  items: string[];
  onChange: (next: string[]) => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const what = title ?? "工具";
  function add() {
    const v = text.trim();
    if (!v) return setError("先輸入名稱。");
    if (items.includes(v)) return setError(`「${v}」已經在清單裡。`);
    onChange([...items, v]);
    setText("");
  }
  return (
    <section className="pb-set">
      {title ? <h3>{title}</h3> : null}
      <p className="pb-note">{note}</p>
      {items.length > 0 ? (
        <ul className="pb-items">
          {items.map((x) => (
            <li key={x}>
              <span>{x}</span>
              <Button size="sm" aria-label={`移除${what}「${x}」`} onClick={() => onChange(items.filter((y) => y !== x))}>
                移除
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="pb-add">
        <Field label={`新增${what}`} error={error}>
          <input
            value={text}
            placeholder={placeholder}
            onChange={(e) => {
              setError(null);
              setText(e.target.value);
            }}
            onKeyDown={(e) => {
              // 在這裡按 Enter 是加入清單，不是儲存整張設定。選字中的 Enter 不算。
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              add();
            }}
          />
        </Field>
        <Button onClick={add}>加入</Button>
      </div>
    </section>
  );
}
