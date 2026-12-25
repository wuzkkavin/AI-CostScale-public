# 共用元件用法

全部從同一個地方匯入：

```tsx
import { Button, Dialog, DataState, useConfirm } from "@/components/ui";
```

樣式在 `app/ui.css`，class 一律 `ui-` 開頭。頁面不要自己寫這些 class，也不要替元件加行內樣式；不夠用就改元件。

## 前置條件

`useConfirm`、`useFormDialog`、`useToast` 需要外層有 `<UiProvider>`。整個 `(app)` 只掛一個，位置是 `components/AppShell.tsx` 最外層（包住 `<div className="wrap">`）。沒有掛時，呼叫這三個 hook 會丟出錯誤。其他元件不需要它。

## 先選對元件

| 想做的事 | 用這個 |
|---|---|
| 問「要不要做」 | `useConfirm()` |
| 問一到數個值 | `useFormDialog()` |
| 欄位會互相影響、有勾選清單、要即時試算 | `Dialog`＋`Field`，自己排內容 |
| 只給人看的說明 | `Dialog`，不給 `footer` |
| 告訴使用者剛才的動作成功或失敗 | `useToast()` |
| 一直留在版面上的說明或警告 | `Notice` |
| 沒資料、讀不到、還沒設定、讀取中 | `DataState` |
| 要使用者照貼到主機執行的指令 | `Command`，一行一個，要替換的文字先在前面說明 |
| 平常不必看到的表單或設定 | `Disclosure` |

## 對照：原本的寫法怎麼換

### `confirm()`

```tsx
// 原本
if (!confirm(`刪除「${name}」這筆預算？該筆的告警紀錄會一併刪除。`)) return;
await remove(id);

// 換成（元件最上面先寫 const confirm = useConfirm();）
const ok = await confirm({
  title: `刪除「${name}」這筆預算？`,
  body: "這筆預算的告警紀錄會一併刪除，刪掉就找不回來。",
  confirmLabel: "刪除",       // 寫動作名稱，不寫「確定」
  danger: true,               // 刪掉或收不回來才用紅色
  action: () => remove(id),   // 執行中關不掉；丟出 Error 會顯示在框內
});
if (ok) toast.success("預算已刪除");
```

- 按下確認而且 `action` 做完才會得到 `true`；取消、Esc、點背景都是 `false`。
- 預設焦點在取消，直接按 Enter 等於取消。
- 最危險的動作（封存軟體、刪掉還有紀錄的項目）加 `typeToConfirm: name`，要照著輸入名稱才能按。

### `prompt()`，包含連續跳好幾個

```tsx
// 原本
const w = prompt("警示門檻（1-100）", String(b.warn_pct));
if (!w || !w.trim()) return;
const c = prompt("嚴重門檻（須大於警示門檻）", String(b.critical_pct));
if (!c || !c.trim()) return;
patch(b.id, { warnPct: Number(w), criticalPct: Number(c) });

// 換成（元件最上面先寫 const ask = useFormDialog();）
const saved = await ask({
  title: `改「${name}」的門檻`,
  body: "花到門檻就會通知你，改完立刻生效。",
  submitLabel: "儲存門檻",
  fields: [
    { name: "warn", label: "警示門檻", type: "number", unit: "%", integer: true, min: 1, max: 100, required: true, defaultValue: b.warn_pct },
    { name: "crit", label: "嚴重門檻", type: "number", unit: "%", integer: true, min: 1, max: 100, required: true, defaultValue: b.critical_pct,
      validate: (v, all) => (Number(v) > Number(all.warn) ? null : "要比警示門檻大。") },
  ],
  onSubmit: (v) => patch(b.id, { warnPct: v.warn, criticalPct: v.crit }),
});
if (saved) toast.success("門檻已更新");
```

- 取消得到 `null`；成功得到整份值，型別照欄位推出來。
- 欄位 `type`：`text`、`textarea`、`number`、`date`、`select`（要給 `options`）、`checkbox`。
- 共同屬性：`name`、`label`、`hint`、`required`、`defaultValue`、`validate`。數字另有 `min`、`max`、`integer`、`unit`（寫在後面）、`prefix`（寫在前面，例如 `US$`）。
- 數字欄得到 `number`；沒寫 `required` 又留空時得到 `null`，不是 0。收得下「1,739.16」與「NT$ 300」。
- 送出失敗會留在對話框內顯示原因，已填的內容不會消失。

### 送出用的函式：失敗要丟出錯誤

`action` 與 `onSubmit` 靠「有沒有丟出 Error」判斷成敗。原本失敗時只呼叫 `setError(...)` 就 `return` 的函式要改，否則對話框會當成成功而關閉：

```tsx
async function patch(id: number, body: object) {
  const res = await fetch(`/api/budgets/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `儲存失敗（${res.status}）`);
  router.refresh();
}
```

斷線不必另外處理，對話框會換成白話的說明。

### 空狀態

```tsx
// 原本
<div className="empty-state"><span className="microlabel">尚無資料</span>尚未設定任何預算。</div>

// 換成
<DataState
  kind="empty"
  title="還沒有任何預算"
  action={<Button variant="primary" onClick={() => setAdding(true)}>新增預算</Button>}
>
  設定預算之後，快超過時會通知你。按「新增預算」，填一個每月上限就完成。
</DataState>
```

內文一定要寫三件事：這裡為什麼是空的、去哪一頁、按哪一顆。要去別頁時用 `link={{ href: "/keys", label: "到「金鑰與模型」新增供應商金鑰" }}`。不要寫指令、腳本或程式名詞。

```tsx
<DataState kind="setup" title="還沒有設定供應商金鑰" link={{ href: "/keys", label: "到「金鑰與模型」新增金鑰" }}>
  要先有金鑰，這裡才會有資料。
</DataState>
<DataState kind="error" what="預算" />     {/* 自帶「資料沒有不見」與「重新載入」鈕 */}
<DataState kind="loading" what="預算" />
```

- 查詢失敗用 `error`，查得到但是零筆才用 `empty`，兩者不可混用。
- 四種都能直接放在 Server Component。只有 `onRetry`（自訂重新載入的動作）與帶 `onClick` 的按鈕要在 Client Component 裡用；不給 `onRetry` 時會重新讀取整頁資料。

## 各元件最短範例

### Button

```tsx
<Button variant="primary" onClick={save}>儲存</Button>
```

- `variant`：`primary`（一個畫面一顆）、不寫（一般）、`text`、`danger`。
- `onClick` 回傳 Promise 時會自動顯示「處理中…」並擋掉重複點擊。要由外面控制時用 `loading`。`onClick` 裡若是在等對話框，寫成 `onClick={() => { edit(); }}`，按鈕才不會在對話框開著時顯示處理中。
- 現在不能按時用 `disabledReason="先填名稱，才能新增。"`，不要用 `disabled`：按下去會顯示原因，不會毫無反應。
- 預設是 `type="button"`，在表單裡送出要寫 `type="submit"`。

### Notice

```tsx
<Notice tone="warn" title="贈金快用完了">剩下 NT$120。</Notice>
```

`tone`：`info`（預設）、`success`、`warn`、`error`。右側按鈕放 `action`。

### Field

```tsx
<FieldGrid>
  <Field label="每月上限" prefix="US$" required hint="超過就會通知你。" error={limitError}>
    <input value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" />
  </Field>
  <Field label="超過時寄信給我"><input type="checkbox" checked={mail} onChange={(e) => setMail(e.target.checked)} /></Field>
</FieldGrid>
```

裡面放一個 `input`、`select` 或 `textarea`，標籤與說明會自動接上。`error` 有值就顯示錯誤樣式。

### Dialog

```tsx
{target ? (
  <Dialog
    title={`「${target.name}」可以用哪些模型`}
    onClose={() => setTarget(null)}
    dirty={hasChanges(before, picked)}
    onSubmit={() => saveModels(target.id, picked)}
    footer={<><DialogClose /><DialogSubmit>儲存</DialogSubmit></>}
  >
    …內容…
  </Dialog>
) : null}
```

- `onSubmit` 做完會自動呼叫 `onClose`；丟出 Error 會顯示在按鈕上方並留著；回傳 `false` 則留著不關。
- `dirty` 為真時，Esc、點背景、關閉、取消都會先問。取消鈕一律用 `<DialogClose />`，自己寫 `onClick` 會跳過詢問。
- 不是用 `onSubmit` 送出時，自己傳 `busy`（送出中關不掉）與 `error`。
- `size`：`sm`、`md`（預設）、`lg`。
- 開啟時焦點放在第一個輸入框；要指定別的元素就加 `data-autofocus`。
- 會掛到 `body`，所以放在表格列或表單裡都可以。

`<ConfirmDialog>` 與 `<FormDialog>` 是上面兩個 hook 的底層，參數相同，多一個 `onClose`。只有不方便用 hook 時才直接用。

### Toast

```tsx
const toast = useToast();
toast.success("已儲存");
toast.error("同步失敗，請再試一次。");
```

`success` 與 `info` 五秒後消失，`warn` 與 `error` 留到使用者關閉。對話框裡的失敗不用 toast，丟出 Error 就會顯示在框內。

對話框開著時，提示接在對話框最下面、佔自己的空間，不會蓋住標題與欄位。打開新的對話框時，先前的 `success` 與 `info` 會收掉，`warn` 與 `error` 留著。

### Disclosure

```tsx
<Disclosure title="新增預算" hint="填一個每月上限" open={adding} onOpenChange={setAdding}>
  …表單，成功後 setAdding(false)…
</Disclosure>
<Disclosure title="進階設定">…</Disclosure>
```

### PageHead

```tsx
<PageHead
  title="軟體"
  desc="每個軟體一把金鑰，花多少錢分開算。"
  help="apps"
  actions={<Button variant="primary" onClick={() => setAdding(true)}>新增軟體</Button>}
/>
```

- 每一頁最上面放一個，是那一頁唯一的 `h1`。後面直接接 `<section className="block">`，間距會自動縮小。
- `help` 填說明頁的章節錨點（不含 `#`），會連到 `/manual#apps`。
- `actions` 最多一顆主要按鈕；手機上會移到說明下方並撐滿寬度。
- 可以放在 Server Component。按鈕有 `onClick` 時，把整個 `PageHead` 或那顆按鈕放進 Client Component。
- 頁面含頁籤時順序是 `PageHead`、`Tabs`、內容。

### Tabs

```tsx
<Tabs
  label="用量明細"
  keep={["range", "from", "to"]}
  items={[{ href: "/usage", label: "通道與用量" }, { href: "/usage/requests", label: "請求紀錄" }]}
/>
```

每個頁籤是一個網址，用連結切換；`keep` 是切換時要一起帶過去的網址參數。

## 載入與錯誤畫面

`app/(app)/loading.tsx` 與 `error.tsx` 已經涵蓋所有頁面，各頁不必再做。頁面內單一區塊讀取失敗，用 `DataState kind="error"`，不要讓整頁壞掉。
