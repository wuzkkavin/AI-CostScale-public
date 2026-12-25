"use client";

import { useRouter } from "next/navigation";
import { formatTokens } from "@/lib/format";
import type { QuotaCandidate } from "@/lib/keys";
import { quotaPatch } from "@/lib/keys-quota";
import type { FormField } from "@/lib/ui-form";
import { Button, DataState, useConfirm, useFormDialog, useToast } from "@/components/ui";

type Pool = {
  id: number;
  model_name: string;
  provider: string;
  key_count: number;
  keyCountSource?: "gateway" | "manual";
  limit_rpd: number | null;
  limit_tpd: number | null;
  source: "default" | "user";
  enabled: boolean;
  note: string | null;
  usedRequests: number;
  usedTokens: number;
  poolLimitRpd: number | null;
  poolLimitTpd: number | null;
  pctRequests: number | null;
  pctTokens: number | null;
};

function barClass(pct: number | null): string {
  if (pct == null) return "bar-ok";
  if (pct >= 100) return "bar-over";
  if (pct >= 95) return "bar-crit";
  if (pct >= 80) return "bar-warn";
  return "bar-ok";
}

const LIMIT_FIELDS = [
  {
    name: "limitRpd",
    label: "每把金鑰一天最多幾次",
    type: "number",
    unit: "次",
    integer: true,
    min: 1,
    hint: "不知道就留空。",
  },
  {
    name: "limitTpd",
    label: "每把金鑰一天最多幾個 token",
    type: "number",
    unit: "token",
    integer: true,
    min: 1,
    hint: "有些供應商沒有這一項限制（例如 Google AI Studio），留空才正確。",
  },
] as const;

const n = (v: number) => v.toLocaleString("zh-TW");

const keysText = (count: number) => (count > 0 ? `${count} 把金鑰` : "還沒填金鑰");

function Limit({ each, pool, unit }: { each: number | null; pool: number | null; unit: string }) {
  if (each == null) return <span className="keys-muted">沒有填</span>;
  return (
    <>
      每把 {n(each)} {unit}
      <small>{pool == null ? "填了金鑰才有合計" : `合計 ${n(pool)} ${unit}`}</small>
    </>
  );
}

export default function QuotaPoolsClient({
  initial,
  candidates,
  configFailed,
}: {
  initial: Pool[];
  candidates: QuotaCandidate[];
  /** 讀不到閘道設定檔。這時候選清單是空的，但不代表沒有金鑰。 */
  configFailed: boolean;
}) {
  const router = useRouter();
  const ask = useFormDialog();
  const confirm = useConfirm();
  const toast = useToast();

  async function send(path: string, method: "POST" | "PATCH", body: Record<string, unknown>) {
    const res = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error ?? `儲存失敗（${res.status}）`);
    }
    router.refresh();
  }

  const patch = (id: number, body: Record<string, unknown>) => send(`/api/quota-pools/${id}`, "PATCH", body);

  async function add() {
    const ok = await ask({
      title: "新增免費額度項目",
      body: "選一個用免費金鑰的模型，這裡就會開始算它今天用了多少。上限請看供應商後台，填一把金鑰的就好，會自動乘上把數。",
      submitLabel: "新增項目",
      fields: [
        {
          name: "modelName",
          label: "哪一個模型",
          type: "select",
          required: true,
          options: candidates.map((c) => ({
            value: c.modelName,
            label: `${c.modelName}（${c.provider}，${keysText(c.keyCount)}${c.free ? "" : "，沒有標示免費"}）`,
          })),
        },
        { ...LIMIT_FIELDS[0] },
        { ...LIMIT_FIELDS[1] },
      ],
      onSubmit: (v) => send("/api/quota-pools", "POST", v),
    });
    if (ok) toast.success("免費額度項目已新增。");
  }
  const addButton = candidates.length > 0 ? <Button onClick={() => void add()}>新增免費額度項目</Button> : null;

  async function editLimits(p: Pool) {
    // 把數平常跟著閘道設定自動算，讀不到設定時才需要手填。
    const manual = p.keyCountSource !== "gateway";
    const fields: FormField[] = [
      { ...LIMIT_FIELDS[0], defaultValue: p.limit_rpd },
      { ...LIMIT_FIELDS[1], defaultValue: p.limit_tpd },
    ];
    if (manual) {
      fields.push({
        name: "keyCount",
        label: "有幾把金鑰輪流使用",
        type: "number",
        unit: "把",
        integer: true,
        min: 1,
        required: true,
        defaultValue: p.key_count,
        hint: configFailed ? "讀不到閘道設定，所以要自己填。" : "這個模型現在沒有在用，所以要自己填。",
      });
    }
    let changed = true;
    const saved = await ask({
      title: `「${p.model_name}」的每日上限`,
      body: `填一把金鑰的上限就好，合計會自動乘上${manual || p.key_count === 0 ? "金鑰的把數" : ` ${p.key_count} 把`}。數字請看供應商後台。`,
      submitLabel: "儲存上限",
      fields,
      onSubmit: async (v) => {
        const before = { limitRpd: p.limit_rpd, limitTpd: p.limit_tpd, keyCount: p.key_count };
        const body = quotaPatch(before, v, p.source === "default");
        changed = body !== null;
        if (body) await patch(p.id, body);
      },
    });
    if (!saved) return;
    if (changed) toast.success("每日上限已更新。");
    else toast.info("沒有改到任何數字，維持原樣。");
  }

  async function toggle(p: Pool) {
    if (!p.enabled) {
      try {
        await patch(p.id, { enabled: true });
        toast.success(`「${p.model_name}」已啟用。`);
      } catch (e) {
        toast.error(e instanceof Error && !(e instanceof TypeError) ? e.message : "連不上 AI CostScale，沒有更新。請再試一次。");
      }
      return;
    }
    const done = await confirm({
      title: `停用「${p.model_name}」的額度統計？`,
      body: "總覽和大屏不再顯示它的免費額度。金鑰照常使用，軟體不會中斷，隨時可以再啟用。",
      confirmLabel: "停用",
      action: () => patch(p.id, { enabled: false }),
    });
    if (done) toast.success(`「${p.model_name}」已停用。`);
  }

  if (initial.length === 0) {
    return (
      <DataState
        kind="empty"
        title="還沒有免費額度項目"
        action={addButton}
        link={{ href: "/manual#free-tier", label: "看說明" }}
      >
        {`這裡記錄免費金鑰一天能用多少、今天用了多少。${
          addButton
            ? "按「新增免費額度項目」，選一個模型就會開始算。"
            : configFailed
              ? "現在讀不到閘道的設定檔，不能新增。"
              : "要先新增一把供應商金鑰，才有模型可以選。"
        }`}
      </DataState>
    );
  }

  return (
    <>
    <div className="table-scroll" tabIndex={0} role="region" aria-label="免費額度">
      <table className="ledger keys-table">
        <thead>
          <tr>
            <th>模型名稱</th>
            <th>今天用了</th>
            <th>每日次數上限</th>
            <th>每日 token 上限</th>
            <th>
              <span className="ui-sr">操作</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {initial.map((p) => (
            <tr key={p.id} className={p.enabled ? undefined : "row-muted"}>
              <td className="t-name">
                <code>{p.model_name}</code>
                <small>
                  {p.provider}，{keysText(p.key_count)}{p.key_count > 1 ? "輪流" : ""}
                  {p.keyCountSource === "gateway" ? "" : configFailed ? "（讀不到閘道設定，這是手填的數字）" : "（這個模型現在沒有在用，這是手填的數字）"}
                </small>
                {p.enabled ? null : <small>已停用</small>}
                {p.source === "default" ? <small className="keys-warn">上限還沒確認，請照供應商後台的數字修改</small> : null}
                {p.note ? <small>{p.note}</small> : null}
              </td>
              <td data-label="今天用了">
                {n(p.usedRequests)} 次<small>{formatTokens(p.usedTokens)} token</small>
                {p.poolLimitRpd != null ? (
                  <div className="rankbar">
                    <i className={barClass(p.pctRequests)} style={{ width: `${Math.min(p.pctRequests ?? 0, 100)}%` }} />
                  </div>
                ) : null}
              </td>
              <td data-label="每日次數上限">
                <Limit each={p.limit_rpd} pool={p.poolLimitRpd} unit="次" />
              </td>
              <td data-label="每日 token 上限">
                <Limit each={p.limit_tpd} pool={p.poolLimitTpd} unit="token" />
              </td>
              <td className="keys-act">
                <Button size="sm" onClick={() => void editLimits(p)} aria-label={`改「${p.model_name}」的上限`}>
                  改上限
                </Button>
                <Button size="sm" onClick={p.enabled ? () => void toggle(p) : () => toggle(p)}>
                  {p.enabled ? "停用" : "啟用"}
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {addButton ? <p className="keys-gap">{addButton}</p> : null}
    </>
  );
}
