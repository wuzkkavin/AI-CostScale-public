"use client";

import { useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Button,
  ButtonLink,
  DataState,
  Disclosure,
  Notice,
  PageHead,
  useConfirm,
  useToast,
} from "@/components/ui";
import {
  appIssues,
  friendlyError,
  limitState,
  modelCountText,
  modelState,
  rowStatus,
  type AppIssue,
} from "@/lib/apps-view";
import { formatTaipei, formatTokensZh, formatTwd, formatUsd } from "@/lib/format";
import { AppDetail, type DetailAction } from "./AppDetail";
import { SubsDialog, useEditMeta } from "./AppSubsClient";
import { KeyDialog, type IssuedKey } from "./KeyDialog";
import { LimitDialog } from "./LimitDialog";
import { ModelsDialog } from "./ModelsDialog";
import { NewAppDialog } from "./NewAppDialog";
import { RotateDialog } from "./RotateDialog";
import { ApiError, callApi, moneyText, type AppView, type Fx, type Gateway } from "./shared";

type Entry = { calls: number; tokens: number; lastAt: string | null };
export type UnownedView = {
  masterKey: Entry;
  retired: (Entry & { alias: string })[];
  totalCalls: number;
  totalTokens: number;
  totalUsd: number;
};

type ResyncResult = { tone: "success" | "error"; title: string; lines: string[] };

const count = (n: number) => n.toLocaleString("en-US");

export default function AppsClient({
  apps,
  archived,
  loadFailed,
  spendLabel,
  unowned,
  gateway,
  fx,
  today,
}: {
  /** 啟用中的軟體。 */
  apps: AppView[];
  archived: AppView[];
  /** 連軟體清單本身都讀不到。 */
  loadFailed: boolean;
  /** 花費欄的標題，例如「本月花費」。 */
  spendLabel: string;
  /** 對不回任何軟體的用量；null＝讀不到。 */
  unowned: UnownedView | null;
  gateway: Gateway;
  fx: Fx;
  today: string;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const confirm = useConfirm();
  const toast = useToast();
  const [refreshing, startRefresh] = useTransition();
  const refresh = () => startRefresh(() => router.refresh());
  // 409＝同時有另一次操作改過這個軟體，畫面上的狀態已經過時，順便更新。
  const refreshOnConflict = (err: unknown) => {
    if (err instanceof ApiError && err.status === 409) refresh();
  };
  const editMeta = useEditMeta(refresh);
  const [openIds, setOpenIds] = useState<number[]>([]);
  const [dialog, setDialog] = useState<{ kind: "limit" | "models" | "subs" | "rotate"; app: AppView } | null>(null);
  const [issued, setIssued] = useState<{ key: IssuedKey; models: string[]; resetModelsOf?: number } | null>(null);
  const [resyncing, setResyncing] = useState(false);
  const [resynced, setResynced] = useState<ResyncResult | null>(null);

  // 新增表單開不開寫在網址上：別頁的「新增軟體」連到 ?new=1 就會直接打開。
  const adding = params.get("new") === "1";
  function setAdding(on: boolean) {
    const next = new URLSearchParams(params.toString());
    if (on) next.set("new", "1");
    else next.delete("new");
    const query = next.toString();
    window.history.replaceState(null, "", query ? `?${query}` : window.location.pathname);
  }

  const toggle = (id: number) =>
    setOpenIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  /**
   * 全部軟體的可用模型整理後重新送到閘道。不會開放新模型。
   * 完整結果寫在頁面最下面的按鈕旁；從某個軟體的「詳細」按的，另外用提示說那個軟體的結果。
   */
  async function resync(from?: AppView) {
    setResynced(null);
    setResyncing(true);
    try {
      const data = await callApi<{
        synced: string[];
        failed: { name: string; error: string }[];
        removed: { name: string; models: string[] }[];
      }>("/api/app-subscriptions/resync", "POST");
      const lines = data.removed.map((r) => `「${r.name}」拿掉了閘道上已經沒有的模型：${r.models.join("、")}`);
      setResynced(
        data.failed.length > 0
          ? {
              tone: "error",
              title: `重新同步完成 ${data.synced.length} 個，失敗 ${data.failed.length} 個`,
              lines: [...data.failed.map((f) => `「${f.name}」：${friendlyError(f.error)}`), ...lines],
            }
          : {
              tone: "success",
              title: `已重新同步 ${data.synced.length} 個軟體，各軟體勾選的模型維持不變`,
              lines: [...lines, "要開放新模型，請打開該軟體的「詳細」，按「設定可用模型」。"],
            }
      );
      if (from) {
        const failed = data.failed.find((f) => f.name === from.name);
        const gone = data.removed.find((r) => r.name === from.name)?.models ?? [];
        const others = data.failed.length + data.removed.length > (failed ? 1 : 0) + (gone.length > 0 ? 1 : 0);
        const text =
          (failed
            ? `「${from.name}」沒有同步成功：${friendlyError(failed.error).replace(/。?$/, "。")}`
            : data.synced.includes(from.name)
              ? `「${from.name}」已重新同步${gone.length > 0 ? `，拿掉了閘道上已經沒有的模型：${gone.join("、")}` : ""}。`
              : `這次沒有處理到「${from.name}」，請重新整理這一頁再看。`) +
          (others ? "其他軟體也有要看的結果，寫在頁面最下面的「重新同步可用模型」。" : "");
        if (failed) toast.error(text);
        else if (others || gone.length > 0 || !data.synced.includes(from.name)) toast.warn(text);
        else toast.success(text);
      }
      refresh();
    } catch (err) {
      const reason = err instanceof ApiError ? err.message : "連不上 AI CostScale，請確認網路後再按一次。";
      setResynced({ tone: "error", title: "重新同步沒有完成", lines: [reason] });
      if (from) toast.error(`重新同步沒有完成。${reason}`);
    } finally {
      setResyncing(false);
    }
  }

  async function archive(app: AppView) {
    const ok = await confirm({
      title: `封存「${app.name}」？`,
      body: (
        <ul>
          <li>
            金鑰<strong>立刻永久失效</strong>，這個軟體之後的請求全部會被拒絕。
          </li>
          <li>
            <strong>不能復原</strong>，也不能再用同一個名稱。之後要用，只能換個名稱重新新增。
          </li>
          <li>過去的花費紀錄會留著，在這一頁最下面的「已封存」看得到。</li>
        </ul>
      ),
      confirmLabel: "封存",
      danger: true,
      typeToConfirm: app.name,
      action: async () => {
        try {
          await callApi(`/api/apps/${app.id}`, "PATCH", { status: "archived" });
        } catch (err) {
          refreshOnConflict(err);
          throw err;
        }
      },
    });
    if (!ok) return;
    toast.success(`「${app.name}」已封存，金鑰已失效。`);
    refresh();
  }

  function act(app: AppView, action: DetailAction) {
    if (action === "resync") return resync(app);
    if (action === "archive") void archive(app);
    else if (action === "meta") void editMeta(app);
    else setDialog({ kind: action, app });
  }

  const addButton = (
    <Button variant="primary" onClick={() => setAdding(true)}>
      新增軟體
    </Button>
  );

  return (
    <>
      <PageHead
        title="軟體"
        desc="每個要用 AI 的軟體各有一把金鑰，花多少錢、能用哪些模型，在這裡分開看、分開管。"
        help="apps"
        actions={loadFailed ? undefined : addButton}
      />

      <section className="block">
        <div className="panel">
          {gateway.down && !loadFailed ? (
            <Notice
              tone="warn"
              title={gateway.down.title}
              action={
                <Button size="sm" loading={refreshing} loadingLabel="檢查中…" onClick={refresh}>
                  重新檢查
                </Button>
              }
            >
              {`${gateway.down.text}下面的設定與花費是系統最後記下的，不代表軟體現在打得通。`}
            </Notice>
          ) : null}

          {loadFailed ? (
            <DataState kind="error" what="軟體清單" />
          ) : apps.length === 0 ? (
            <DataState
              kind="empty"
              title={archived.length > 0 ? "目前沒有使用中的軟體" : "還沒有任何軟體"}
              action={
                <Button variant="primary" onClick={() => setAdding(true)}>
                  新增第一個軟體
                </Button>
              }
            >
              {archived.length > 0
                ? `之前的 ${archived.length} 個都已經封存，收在下面。按「新增第一個軟體」，填一個名稱就會拿到金鑰。`
                : "新增一個軟體就會拿到一把金鑰，貼進你的軟體之後，它花的錢就會出現在這裡。按「新增第一個軟體」，填一個名稱就完成。"}
            </DataState>
          ) : (
            <>
              <p className="apps-sum">
                {gateway.down ? "沒有封存的" : "使用中"} {apps.length} 個
                {archived.length > 0 ? `，已封存 ${archived.length} 個` : ""}
                {unowned && unowned.totalCalls > 0 ? `，另有未歸戶 US$${formatUsd(unowned.totalUsd)}` : ""}
              </p>
              {fx.rate == null ? <p className="apps-hint">匯率讀不到，先只顯示美金。</p> : null}
              <div className="apps-head" aria-hidden="true">
                <span>軟體</span>
                <span>{spendLabel}</span>
                <span>每月硬上限</span>
                <span>狀態</span>
                <span>可用模型</span>
                <span>訂閱額度</span>
                <span />
              </div>
              <ul className="apps-list" aria-label="軟體清單">
                {apps.map((app) => (
                  <AppRow
                    key={app.id}
                    app={app}
                    issues={appIssues(app, gateway.models, today)}
                    gateway={gateway}
                    fx={fx}
                    spendLabel={spendLabel}
                    resyncing={resyncing}
                    open={openIds.includes(app.id)}
                    onToggle={() => toggle(app.id)}
                    onAction={(a) => act(app, a)}
                  />
                ))}
                {unowned && unowned.totalCalls > 0 ? (
                  <UnownedRow data={unowned} spendLabel={spendLabel} open={openIds.includes(0)} onToggle={() => toggle(0)} />
                ) : null}
              </ul>
            </>
          )}

          {!loadFailed && !unowned ? (
            <Notice tone="warn">暫時讀不到「未歸戶」的用量，上面的花費加起來不一定是全部。請稍後重新整理這一頁。</Notice>
          ) : null}
          {!loadFailed && apps.length > 0 && unowned?.totalCalls === 0 ? (
            <p className="apps-hint">這段期間的每一筆請求都對得到軟體，沒有漏掉的花費。</p>
          ) : null}

          {archived.length > 0 ? (
            <Disclosure title={`已封存 ${archived.length} 個`} hint="金鑰已失效，只留花費紀錄">
              <ul className="apps-archived">
                {archived.map((a) => (
                  <li key={a.id}>
                    <div>
                      <strong>{a.name}</strong>
                      {a.description?.trim() ? <span>{a.description}</span> : null}
                      <span>
                        金鑰末四碼 <code className="apps-mono">{a.keyTail}</code>
                      </span>
                    </div>
                    <span className="num">
                      {spendLabel} {a.spend == null ? "讀不到" : `US$${formatUsd(a.spend)}`}
                    </span>
                  </li>
                ))}
              </ul>
            </Disclosure>
          ) : null}
          {apps.length > 0 ? (
            <Disclosure title="重新同步可用模型" hint="閘道上的模型改名或移除之後才需要">
              <p>
                一次處理全部軟體：保留各軟體已經勾選的模型，只拿掉閘道上已經沒有的名稱。不會開放新的模型。
              </p>
              {/* 放在按鈕上方：按鈕在畫面最下緣時，結果也不會落到畫面外。 */}
              <div className="apps-resync">
                <div aria-live="polite">
                  {resyncing ? <p>正在重新同步，完成後結果會寫在這裡。</p> : null}
                  {resynced ? (
                    <Notice
                      tone={resynced.tone}
                      title={resynced.title}
                      action={
                        <Button variant="text" size="sm" onClick={() => setResynced(null)}>
                          關閉
                        </Button>
                      }
                    >
                      <ul className="apps-lines">
                        {resynced.lines.map((l) => (
                          <li key={l}>{l}</li>
                        ))}
                      </ul>
                    </Notice>
                  ) : null}
                </div>
                <Button loading={resyncing} loadingLabel="同步中…" onClick={() => resync()}>
                  重新同步全部軟體
                </Button>
              </div>
            </Disclosure>
          ) : null}
        </div>
      </section>

      {/* 網址上的 new=1 要等清單更新完才會消失，金鑰視窗出來時就先收掉表單 */}
      {adding && !loadFailed && !issued ? (
        <NewAppDialog
          takenNames={[...apps, ...archived].map((a) => a.name)}
          onCreated={(key) => {
            setIssued({ key, models: gateway.models });
            refresh();
          }}
          onClose={() => setAdding(false)}
        />
      ) : null}
      {issued ? (
        <KeyDialog
          issued={issued.key}
          models={issued.models}
          gateway={gateway}
          onClose={() => setIssued(null)}
          resetModels={
            issued.resetModelsOf === undefined
              ? undefined
              : {
                  // 清單更新完才能開，否則拿到的是舊金鑰的設定，視窗會說讀不到。
                  waiting: refreshing,
                  open: () => {
                    const app = apps.find((a) => a.id === issued.resetModelsOf);
                    setIssued(null);
                    if (app) setDialog({ kind: "models", app });
                  },
                }
          }
        />
      ) : null}
      {dialog?.kind === "rotate" ? (
        <RotateDialog
          app={dialog.app}
          onIssued={(key, defaultModels) => {
            const { app } = dialog;
            // 預設清單就是閘道上全部的模型（不含訂閱），跟新增的軟體一樣。
            const models = defaultModels ? gateway.models : app.models ? modelState(app.models, gateway.models).names : [];
            setIssued({ key, models, resetModelsOf: defaultModels ? app.id : undefined });
            refresh();
          }}
          onConflict={refresh}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "limit" ? (
        <LimitDialog app={dialog.app} fx={fx} onSaved={refresh} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === "models" ? (
        <ModelsDialog app={dialog.app} gateway={gateway} onSaved={refresh} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === "subs" ? (
        <SubsDialog app={dialog.app} onSaved={refresh} onClose={() => setDialog(null)} />
      ) : null}
    </>
  );
}

function AppRow({
  app,
  issues,
  gateway,
  fx,
  spendLabel,
  resyncing,
  open,
  onToggle,
  onAction,
}: {
  app: AppView;
  issues: AppIssue[];
  gateway: Gateway;
  fx: Fx;
  spendLabel: string;
  resyncing: boolean;
  open: boolean;
  onToggle: () => void;
  onAction: (action: DetailAction) => unknown;
}) {
  const panelId = `app-${app.id}-detail`;
  const unread = app.limit === null || app.sub === null || (app.hasKey && app.models === null);
  const status = rowStatus(issues, unread, gateway.down !== null);
  return (
    <li className={open ? "apps-item apps-open" : "apps-item"}>
      <div className="apps-row">
        <h3 className="apps-name">{app.name}</h3>
        <Cell area="spend" label={spendLabel}>
          {app.spend == null ? "讀不到" : <span className="apps-amt">US${formatUsd(app.spend)}</span>}
        </Cell>
        <Cell area="limit" label="每月硬上限">
          <LimitCell app={app} fx={fx} />
        </Cell>
        <Cell area="status" label="狀態">
          <span className={`apps-status apps-${status.tone}`}>{status.label}</span>
        </Cell>
        <Cell area="models" label="可用模型">
          {app.models ? modelCountText(modelState(app.models, gateway.models)) : "讀不到"}
        </Cell>
        <Cell area="subs" label="訂閱額度">
          {!app.sub ? "讀不到" : app.sub.subs.length > 0 ? `已開 ${app.sub.subs.length} 種` : "沒有開"}
        </Cell>
        <ToggleButton name={app.name} open={open} panelId={panelId} onToggle={onToggle} />
      </div>
      {open ? (
        <div id={panelId}>
          <AppDetail app={app} issues={issues} gateway={gateway} fx={fx} resyncing={resyncing} onAction={onAction} />
        </div>
      ) : null}
    </li>
  );
}

function ToggleButton({
  name,
  open,
  panelId,
  onToggle,
}: {
  name: string;
  open: boolean;
  panelId: string;
  onToggle: () => void;
}) {
  return (
    <Button
      size="sm"
      className="apps-more"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      aria-label={`${open ? "收起" : "詳細"}：${name}`}
      onClick={onToggle}
    >
      {open ? "收起" : "詳細"}
    </Button>
  );
}

function Cell({ area, label, children }: { area: string; label: string; children: React.ReactNode }) {
  return (
    <div className={`apps-cell apps-c-${area}`}>
      <span className="apps-k">{label}</span>
      <div>{children}</div>
    </div>
  );
}

function LimitCell({ app, fx }: { app: AppView; fx: Fx }) {
  if (!app.limit) return <>讀不到</>;
  const s = limitState(app.limit);
  const { rate } = fx;
  if (s.kind === "none") {
    return (
      <>
        不設限
        {s.used != null ? (
          <small>
            本月已用 {moneyText(s.used, rate)}
          </small>
        ) : (
          <small>讀不到本月用量</small>
        )}
      </>
    );
  }
  return (
    <>
      US${formatUsd(s.limit)}
      {s.pct != null ? `，用掉 ${s.pct.toFixed(0)}%` : ""}
      {s.pct != null ? (
        <span className="apps-track" aria-hidden="true">
          <i className={s.over ? "apps-full" : s.pct >= 80 ? "apps-near" : undefined} style={{ width: `${Math.min(100, s.pct)}%` }} />
        </span>
      ) : null}
      {s.used != null ? (
        <small>
          已用 US${formatUsd(s.used)}
          {rate == null ? "" : `（約 NT$${formatTwd(s.used * rate)} / NT$${formatTwd(s.limit * rate)}）`}
        </small>
      ) : (
        <small>讀不到用量</small>
      )}
    </>
  );
}

/** 對不回任何軟體的用量。沒有這一列的話，上面的數字看起來就像全部。 */
function UnownedRow({
  data,
  spendLabel,
  open,
  onToggle,
}: {
  data: UnownedView;
  spendLabel: string;
  open: boolean;
  onToggle: () => void;
}) {
  const detail = (e: Entry) => (
    <span className="num">
      {count(e.calls)} 次，{formatTokensZh(e.tokens)} token，最近 {formatTaipei(e.lastAt)}
    </span>
  );
  return (
    <li className={open ? "apps-item apps-unowned apps-open" : "apps-item apps-unowned"}>
      <div className="apps-row">
        <h3 className="apps-name">未歸戶</h3>
        <Cell area="spend" label={spendLabel}>
          <span className="apps-amt">US${formatUsd(data.totalUsd)}</span>
        </Cell>
        <div className="apps-cell apps-c-wide">
          <div>
            對不到任何軟體的 {count(data.totalCalls)} 次請求，共 {formatTokensZh(data.totalTokens)} token
          </div>
        </div>
        <ToggleButton name="未歸戶" open={open} panelId="app-0-detail" onToggle={onToggle} />
      </div>
      {open ? (
        <div className="apps-detail" id="app-0-detail">
          <p>
            這段期間共 US${formatUsd(data.totalUsd, 4)}。閘道只靠金鑰認出是哪個軟體，沒有用軟體自己的金鑰，花費就算不到任何軟體頭上。有不認得的，請到「請求紀錄」查是誰在用。
          </p>
          <ul className="apps-archived">
            {data.masterKey.calls > 0 ? (
              <li>
                <div>
                  <strong>用管理金鑰直接呼叫</strong>
                  <span>健康檢查與手動測試屬於這一類。</span>
                </div>
                {detail(data.masterKey)}
              </li>
            ) : null}
            {data.retired.map((r) => (
              <li key={r.alias}>
                <div>
                  <strong>
                    <code className="apps-mono">{r.alias}</code>
                  </strong>
                  <span>這把金鑰已經撤銷，帳上還留著它的名字。</span>
                </div>
                {detail(r)}
              </li>
            ))}
          </ul>
          <div>
            <ButtonLink href="/usage/requests" size="sm">
              看請求紀錄
            </ButtonLink>
          </div>
        </div>
      ) : null}
    </li>
  );
}
