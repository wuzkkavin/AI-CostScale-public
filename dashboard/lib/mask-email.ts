/** 遮住信箱：ab***@example.com。帳號太短時只留第一個字。只在伺服器端呼叫，遮好才送到瀏覽器。 */
export function maskEmail(raw: string): string {
  const email = raw.trim();
  const at = email.lastIndexOf("@");
  const name = at > 0 ? email.slice(0, at) : email;
  const shown = `${name.slice(0, name.length > 3 ? 2 : 1)}***`;
  return at > 0 ? shown + email.slice(at) : shown;
}
