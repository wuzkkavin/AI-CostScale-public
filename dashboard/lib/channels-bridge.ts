/**
 * 橋接那一格要顯示哪一種狀態。
 * 有沒有啟用只看安裝者的設定（BRIDGE_CONFIGURED），不能從閘道的模型清單推：
 * 隨附的閘道設定檔本來就列了 sub- 模型，沒裝橋接的人也看得到它們。
 * 有設定卻連不上一律是 down——真的斷線被說成「沒啟用」，等於沒有人會發現。
 */
export function bridgeState(input: {
  reachable: boolean;
  configured: boolean;
}): "up" | "down" | "off" {
  if (input.reachable) return "up";
  return input.configured ? "down" : "off";
}
