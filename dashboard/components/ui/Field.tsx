import { cloneElement, useId } from "react";

type ControlProps = {
  id?: string;
  type?: string;
  className?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  "aria-required"?: boolean;
};

const OPTIONAL = "（選填）";

/**
 * 一個欄位：標籤、說明、錯誤、必填、單位。標籤結尾寫「（選填）」時，樣式和「（必填）」一樣。
 * children 放一個 input、select 或 textarea，id 與 aria 屬性會自動接上。
 */
export function Field({
  label,
  hint,
  error,
  required = false,
  prefix,
  unit,
  children,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  required?: boolean;
  /** 寫在輸入框前面的單位，例如「US$」。 */
  prefix?: string;
  /** 寫在輸入框後面的單位，例如「天」。 */
  unit?: string;
  children: React.ReactElement<ControlProps>;
}) {
  const auto = useId();
  const id = children.props.id ?? auto;
  const isCheck = children.props.type === "checkbox";
  const describedBy = [
    children.props["aria-describedby"],
    prefix ? `${id}-prefix` : null,
    unit ? `${id}-unit` : null,
    hint ? `${id}-hint` : null,
    error ? `${id}-error` : null,
  ]
    .filter(Boolean)
    .join(" ");

  const control = cloneElement(children, {
    id,
    className: [isCheck ? "ui-check" : "ui-input", children.props.className].filter(Boolean).join(" "),
    "aria-describedby": describedBy || undefined,
    "aria-invalid": error ? true : undefined,
    "aria-required": required || undefined,
  });
  const optional = typeof label === "string" && label.endsWith(OPTIONAL);
  const mark = required ? "（必填）" : optional ? OPTIONAL : null;
  const labelEl = (
    <label className="ui-label" htmlFor={id}>
      {optional ? label.slice(0, -OPTIONAL.length) : label}
      {mark ? <span className="ui-required">{mark}</span> : null}
    </label>
  );

  return (
    <div className="ui-field">
      {isCheck ? (
        <div className="ui-check-row">
          {control}
          {labelEl}
        </div>
      ) : (
        <>
          {labelEl}
          <div className="ui-control">
            {prefix ? <span className="ui-unit" id={`${id}-prefix`}>{prefix}</span> : null}
            {control}
            {unit ? <span className="ui-unit" id={`${id}-unit`}>{unit}</span> : null}
          </div>
        </>
      )}
      {hint ? <div className="ui-hint" id={`${id}-hint`}>{hint}</div> : null}
      {error ? <div className="ui-field-error" id={`${id}-error`}>{error}</div> : null}
    </div>
  );
}

/** 欄位的排版：寬的時候並排，窄的時候一欄。 */
export function FieldGrid({ children }: { children: React.ReactNode }) {
  return <div className="ui-field-grid">{children}</div>;
}
