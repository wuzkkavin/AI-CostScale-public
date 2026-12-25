import { connection } from "next/server";
import { currentSecurityWarnings } from "@/lib/security-env";

/**
 * 大屏最上緣的安全警告細條：登入檢查已關閉、主金鑰或資料庫密碼是範本值時才出現。
 * 大屏沒有頁首，看不到「待處理事項」，所以另外顯示標籤與一句話。
 */
export default async function SecurityStrip() {
  // 環境變數要在請求當下讀，不能在建置時就定死（建置時沒有 .env）。
  await connection();
  const warnings = currentSecurityWarnings();
  if (warnings.length === 0) return null;
  return (
    <div className="sec-strip" role="alert">
      {warnings.map((w) => (
        <p key={w.id}>
          <strong>{w.tag}</strong>
          {w.summary}
        </p>
      ))}
    </div>
  );
}
