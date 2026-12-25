"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { formatTaipei } from "@/lib/format";
import { Disclosure, Notice } from "@/components/ui";
import { onQueued } from "./queue";

type Status = { id: string; state: string; message: string; at: string; envVar?: string; modelName?: string };

/** 還在排隊的變更，以及最近十筆的套用結果。每 15 秒更新一次。 */
export default function QueueStatus() {
  const router = useRouter();
  const [pending, setPending] = useState(0);
  const [statuses, setStatuses] = useState<Status[]>([]);
  const [load, setLoad] = useState<"loading" | "ok" | "failed">("loading");
  const lastPending = useRef(0);
  const latestRun = useRef(0);

  const refresh = useEffectEvent(async () => {
    const runId = ++latestRun.current;
    try {
      const res = await fetch("/api/upstream-keys");
      if (!res.ok) throw new Error();
      const d = await res.json();
      // 先問的後到時丟掉，不讓舊結果蓋掉新的。
      if (runId !== latestRun.current) return;
      const n = Number(d.pending) || 0;
      setPending(n);
      setStatuses(Array.isArray(d.statuses) ? d.statuses : []);
      setLoad("ok");
      // 排隊的變更套用完了，清單要換成新的。
      if (n < lastPending.current) router.refresh();
      lastPending.current = n;
    } catch {
      // 讀過一次之後，偶爾讀不到就保留畫面上已有的內容。
      setLoad((cur) => (cur === "loading" ? "failed" : cur));
    }
  });

  useEffect(() => {
    const run = () => void refresh();
    const first = setTimeout(run, 0);
    const timer = setInterval(run, 15000);
    const off = onQueued(run);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      off();
    };
  }, []);

  const latest = statuses[0];
  const result = (s: Status) => (s.state === "applied" ? "成功" : "失敗");
  const hint =
    load === "loading"
      ? "讀取中…"
      : load === "failed"
        ? "暫時讀不到，請重新整理頁面"
        : latest
          ? `最近一次：${result(latest)}，${formatTaipei(latest.at)}`
          : "還沒有任何變更";

  return (
    <div className="keys-queue">
      {pending > 0 ? (
        <Notice tone="info" title={`有 ${pending} 筆變更在排隊`}>
          主機每分鐘處理一次，套用時閘道會重新啟動。完成後這一頁會自動更新。
        </Notice>
      ) : null}
      <Disclosure title="套用紀錄" hint={hint}>
        {statuses.length === 0 ? (
          <p className="keys-hint">新增或移除金鑰、換掉模型、改單價之後，成功或失敗會記在這裡。</p>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="套用紀錄">
            <table className="ledger keys-table">
              <thead>
                <tr>
                  <th>時間</th>
                  <th>結果</th>
                  <th>金鑰或模型</th>
                  <th>說明</th>
                </tr>
              </thead>
              <tbody>
                {statuses.map((s) => (
                  <tr key={s.id}>
                    <td data-label="時間" className="keys-date">
                      {formatTaipei(s.at, true)}
                    </td>
                    <td data-label="結果" className={s.state === "applied" ? "keys-ok" : "keys-bad"}>
                      {result(s)}
                    </td>
                    <td data-label="金鑰或模型">{[s.envVar, s.modelName].filter(Boolean).join(" → ") || "—"}</td>
                    <td data-label="說明">{s.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Disclosure>
    </div>
  );
}
