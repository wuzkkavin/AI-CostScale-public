"use client";

import { useId, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Button, ButtonLink, Command } from "@/components/ui";
import { foldText, parseStored, shouldShow, withDismissed, type TodoDismiss, type TodoItem } from "@/lib/todo";

const MAX_ROWS = 3;
const SERVER = "\u0000server";
const CHANGE_EVENT = "costscale-banner-dismiss";

// 寫不進 localStorage（無痕、被封鎖）時，至少這次瀏覽期間記得收起過。
const memory = new Map<string, string>();

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function readRaw(key: string): string | null {
  const kept = memory.get(key);
  if (kept !== undefined) return kept;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function saveDismiss(d: TodoDismiss) {
  const next = JSON.stringify(withDismissed(parseStored(readRaw(d.key)), d));
  try {
    window.localStorage.setItem(d.key, next);
  } catch {
    memory.set(d.key, next);
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export default function TodoPanel({ items, failed }: { items: TodoItem[]; failed: string[] }) {
  const titleId = useId();
  const bodyId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [all, setAll] = useState(false);
  // 只影響手機：收成一行，點開才看得到清單。桌面固定展開（globals.css）。
  const [open, setOpen] = useState(false);

  // 伺服器端讀不到瀏覽器紀錄：先只畫不能關的，避免收起過的閃一下又消失。
  const keys = [...new Set(items.flatMap((i) => (i.dismiss ? [i.dismiss.key] : [])))];
  const snapshot = useSyncExternalStore(
    subscribe,
    () => keys.map((k) => readRaw(k) ?? "").join("\n"),
    () => SERVER
  );
  const visible = items.filter(({ dismiss }) => {
    if (!dismiss) return true;
    if (snapshot === SERVER) return false;
    return shouldShow(parseStored(readRaw(dismiss.key)), dismiss);
  });
  if (visible.length === 0 && failed.length === 0) return null;

  const rows = all ? visible : visible.slice(0, MAX_ROWS);
  const rest = visible.length - MAX_ROWS;
  const fold = foldText(visible, failed.length);

  return (
    <section className="todo" aria-labelledby={titleId}>
      <h2 className="todo-title" id={titleId} ref={titleRef} tabIndex={-1}>
        <span className="todo-title-full">待處理事項{visible.length > 0 ? `（${visible.length}）` : ""}</span>
        <button
          type="button"
          className="todo-fold"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="todo-fold-text">
            {fold.count ? <span>{fold.count}</span> : null}
            {fold.severe ? <span className={`todo-fold-severe todo-${visible[0].level}`}>{fold.severe}</span> : null}
            {fold.unread ? <span className="todo-fold-unread">{fold.unread}</span> : null}
          </span>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </h2>
      <div className={open ? "todo-body is-open" : "todo-body"} id={bodyId}>
      {rows.length > 0 ? (
        <ul className="todo-list">
          {rows.map((item) => (
            <TodoRow
              key={item.id}
              item={item}
              onDismiss={(d) => {
                saveDismiss(d);
                // 按鈕跟著那一行消失，焦點移到標題，鍵盤操作才不會回到頁首
                titleRef.current?.focus();
              }}
            />
          ))}
        </ul>
      ) : null}
      {rest > 0 ? (
        <button type="button" className="todo-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "只看前 3 件" : `還有 ${rest} 件，全部顯示`}
        </button>
      ) : null}
      {failed.length > 0 ? (
        <p className="todo-failed">
          有些提醒暫時讀不到（{failed.join("、")}），不代表沒有事要處理。稍後重新整理再看一次。
        </p>
      ) : null}
      </div>
    </section>
  );
}

function TodoRow({ item, onDismiss }: { item: TodoItem; onDismiss: (d: TodoDismiss) => void }) {
  const [open, setOpen] = useState(false);
  const howtoId = useId();
  const { action, howto, dismiss } = item;
  const Steps = howto?.ordered ? "ol" : "ul";
  return (
    <li className={`todo-row todo-${item.level}`}>
      <span className="todo-tag">{item.tag}</span>
      <span className="todo-text">{item.text}</span>
      <span className="todo-acts">
        {howto ? (
          <Button
            size="sm"
            variant={action ? "text" : "default"}
            aria-expanded={open}
            aria-controls={open ? howtoId : undefined}
            onClick={() => setOpen((v) => !v)}
          >
            {howto.label}
          </Button>
        ) : null}
        {action ? (
          <ButtonLink size="sm" href={action.href}>
            {action.label}
          </ButtonLink>
        ) : null}
        {dismiss ? (
          <Button size="sm" variant="text" title={dismiss.hint} onClick={() => onDismiss(dismiss)}>
            知道了
          </Button>
        ) : null}
      </span>
      {howto && open ? (
        <div className="todo-howto" id={howtoId}>
          {howto.lead ? <p>{howto.lead}</p> : null}
          <Steps>
            {howto.steps.map((step) => {
              const { text, commands } = typeof step === "string" ? { text: step, commands: undefined } : step;
              return (
                <li key={text}>
                  {text}
                  {commands?.map((c) => <Command key={c.command} label={c.label} command={c.command} />)}
                </li>
              );
            })}
          </Steps>
          {howto.more ? (
            <p className="todo-howto-more">
              <Link href={howto.more.href}>{howto.more.label}</Link>
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
