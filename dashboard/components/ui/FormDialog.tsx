"use client";

import { useId, useState } from "react";
import { flushSync } from "react-dom";
import { hasChanges } from "@/lib/board-edit";
import { checkForm, initialValues, type FormField, type ValuesOf } from "@/lib/ui-form";
import { Dialog, DialogClose, DialogSubmit } from "./Dialog";
import { Field } from "./Field";

export type FormDialogOptions<Fs extends readonly FormField[]> = {
  title: React.ReactNode;
  /** 欄位上方的說明：填了會怎樣、數字去哪裡找。 */
  body?: React.ReactNode;
  fields: Fs;
  /** 送出鈕寫動作名稱，例如「儲存上限」。 */
  submitLabel: string;
  /** 送出。成功就自動關閉；丟出 Error 會把訊息顯示在對話框內，已填的內容留著。 */
  onSubmit?: (values: ValuesOf<Fs>) => unknown;
};

export function FormDialog<const Fs extends readonly FormField[]>({
  title,
  body,
  fields,
  submitLabel,
  onSubmit,
  onClose,
}: FormDialogOptions<Fs> & { onClose: () => void }) {
  const base = useId();
  const [initial] = useState(() => initialValues(fields));
  const [raw, setRaw] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});

  function change(name: string, value: string | boolean) {
    setRaw((prev) => ({ ...prev, [name]: value }));
    setErrors((prev) => {
      const next = { ...prev };
      delete next[name];
      return next;
    });
  }

  async function submit() {
    const r = checkForm(fields, raw);
    const bad = fields.find((f) => r.errors[f.name]);
    if (bad) {
      flushSync(() => setErrors(r.errors));
      document.getElementById(`${base}-${bad.name}`)?.focus();
      return false;
    }
    setErrors({});
    await onSubmit?.(r.values as ValuesOf<Fs>);
  }

  return (
    <Dialog
      title={title}
      onClose={onClose}
      onSubmit={submit}
      dirty={hasChanges(initial, raw)}
      footer={
        <>
          <DialogClose />
          <DialogSubmit>{submitLabel}</DialogSubmit>
        </>
      }
    >
      {typeof body === "string" ? <p>{body}</p> : body}
      {fields.map((f) => (
        <Field
          key={f.name}
          label={f.label}
          hint={f.hint}
          error={errors[f.name]}
          required={f.required}
          prefix={f.type === "number" ? f.prefix : undefined}
          unit={f.type === "number" ? f.unit : undefined}
        >
          {control(f, `${base}-${f.name}`, raw[f.name], (v) => change(f.name, v))}
        </Field>
      ))}
    </Dialog>
  );
}

function control(f: FormField, id: string, value: string | boolean, onChange: (v: string | boolean) => void) {
  if (f.type === "checkbox") {
    return <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
  }
  const common = {
    id,
    value: String(value),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      onChange(e.target.value),
  };
  if (f.type === "select") {
    return (
      <select {...common}>
        {f.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  }
  if (f.type === "textarea") return <textarea {...common} rows={4} placeholder={f.placeholder} />;
  if (f.type === "date") return <input {...common} type="date" />;
  // 數字欄用文字框加數字鍵盤：滾輪不會誤改數字，也收得下「1,739.16」。
  return (
    <input
      {...common}
      type="text"
      inputMode={f.type === "number" ? (f.integer ? "numeric" : "decimal") : undefined}
      placeholder={f.placeholder}
      autoComplete="off"
    />
  );
}
