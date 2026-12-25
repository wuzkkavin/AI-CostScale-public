/** 一個軟體的花費＝現行金鑰加全部舊金鑰（重新簽發前花的錢記在舊金鑰上）。 */
export type CostEntry = { spend: number; tokens: number };

export function sumAppCost(
  costByVkey: Record<string, CostEntry>,
  vkeyId: string | null,
  retiredVkeyIds: string[] | null | undefined
): CostEntry {
  const total = { spend: 0, tokens: 0 };
  for (const k of new Set([vkeyId, ...(retiredVkeyIds ?? [])])) {
    const c = k ? costByVkey[k] : undefined;
    if (!c) continue;
    total.spend += c.spend;
    total.tokens += c.tokens;
  }
  return total;
}
