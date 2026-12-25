// 測試用：照 scripts/set-admin-password.sh 的格式算密碼雜湊（scrypt:N:r:p:salt:hash）。
import { randomBytes, scryptSync } from "node:crypto";

export function hashForTest(password) {
  const salt = randomBytes(16);
  return `scrypt:16384:8:1:${salt.toString("hex")}:${scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex")}`;
}
