import nodemailer, { type Transporter } from "nodemailer";

/**
 * 寄信管道。用一般的 SMTP 寄信，任何郵件服務都可以，設定寫在 SMTP_* 這幾個變數。
 *
 * 沒設定 SMTP 時不視為錯誤——告警仍會寫入資料庫並顯示在儀表板橫幅上，
 * 只是不寄信。這是刻意的：寄信管道壞掉不該讓整個告警機制失效。
 */

let transporter: Transporter | null = null;

export function mailConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM);
}

function getTransporter(): Transporter {
  if (!transporter) {
    const port = Number(process.env.SMTP_PORT || 587);
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      // 465 是隱式 TLS；587 走 STARTTLS，secure 必須是 false 否則連不上。
      secure: port === 465,
      auth:
        process.env.SMTP_USER && process.env.SMTP_PASS
          ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
          : undefined,
    });
  }
  return transporter;
}

const emailList = (raw: string | undefined) =>
  (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * 告警收件人。沒填 ALERT_EMAIL_TO 時退回登入白名單（AUTH_ALLOWED_EMAILS）。
 * docker-compose 會把沒填的變數傳成空字串，所以空字串、只有空白或逗號也算沒填，不能用 `??` 判斷。
 */
export function alertRecipients(): string[] {
  const own = emailList(process.env.ALERT_EMAIL_TO);
  return own.length ? own : emailList(process.env.AUTH_ALLOWED_EMAILS);
}

export type MailResult = { ok: true } | { ok: false; error: string };

export async function sendMail(subject: string, text: string): Promise<MailResult> {
  if (!mailConfigured()) {
    return {
      ok: false,
      error: "還沒設定寄信：在安裝資料夾的 .env 填 SMTP_HOST 與 SMTP_FROM，然後重建儀表板",
    };
  }

  const to = alertRecipients();
  if (to.length === 0) {
    return { ok: false, error: "沒有收件人：.env 的 ALERT_EMAIL_TO 與 AUTH_ALLOWED_EMAILS 都是空的" };
  }

  try {
    await getTransporter().sendMail({
      from: process.env.SMTP_FROM,
      to: to.join(", "),
      subject,
      text,
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
