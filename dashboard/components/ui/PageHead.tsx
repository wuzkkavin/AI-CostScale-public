import Link from "next/link";

/**
 * 每一頁最上面的標題列：頁名、一句白話說明、右側主要動作、「本頁說明」連結。
 * 可以直接放在 Server Component；actions 裡有 onClick 時，把那顆按鈕放進 Client Component。
 */
export function PageHead({
  title,
  desc,
  help,
  actions,
}: {
  title: React.ReactNode;
  /** 一句話說明這一頁能做什麼。 */
  desc?: React.ReactNode;
  /** 說明頁的章節錨點，不含 #；也可以給完整網址，例如 "/manual#keys"。 */
  help?: string;
  /** 右側的按鈕，最多一顆主要按鈕。 */
  actions?: React.ReactNode;
}) {
  const helpHref = help ? (help.startsWith("/") ? help : `/manual#${help.replace(/^#/, "")}`) : null;
  return (
    <div className="ui-pagehead">
      <div className="ui-pagehead-text">
        <div className="ui-pagehead-line">
          <h1 className="ui-pagehead-title">{title}</h1>
          {helpHref ? (
            <Link className="ui-pagehead-help" href={helpHref}>
              本頁說明
            </Link>
          ) : null}
        </div>
        {desc ? <p className="ui-pagehead-desc">{desc}</p> : null}
      </div>
      {actions ? <div className="ui-pagehead-actions">{actions}</div> : null}
    </div>
  );
}
