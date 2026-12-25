/**
 * 一個軟體在某段期間的花費：現行金鑰加上換掉的舊金鑰。
 * 只看現行金鑰的話，換過鑰的軟體花費會少掉一截，預算告警也就不會響。
 */
export function spendOfApp(
  spendByKey: Map<string, number>,
  app: { vkey_id: string | null; retired_vkey_ids?: string[] } | undefined
): number {
  if (!app) return 0;
  const keys = new Set([app.vkey_id, ...(app.retired_vkey_ids ?? [])]);
  let total = 0;
  for (const key of keys) if (key) total += spendByKey.get(key) ?? 0;
  return total;
}
