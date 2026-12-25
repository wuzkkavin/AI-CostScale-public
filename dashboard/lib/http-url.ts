/**
 * 別人填的網址能不能做成連結：只收 http:// 和 https:// 開頭、而且格式正確的完整網址。
 * javascript:、data:、相對路徑一律回 false，畫面要改成純文字。
 */
export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  // 瀏覽器會忽略網址裡的換行與控制字元，拿它們來混淆的一律不收。
  if (/[\u0000-\u001f\u007f]/.test(value) || !/^https?:\/\/[^/\s\\]/i.test(value.trim())) return false;
  try {
    const { protocol } = new URL(value.trim());
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
