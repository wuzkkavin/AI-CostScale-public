/**
 * 資料庫查詢的對外入口。實作依領域放在 ./db/，改查詢請到對應的檔案：
 * - db/core.ts：連線池與跨領域共用的 SQL 片段。全部查詢共用這一個連線池。
 * - db/key-lock.ts：金鑰名稱鎖，發金鑰與停用金鑰時一次只做一件。
 * - db/settings.ts：系統設定值與匯率。
 * - db/apps.ts：軟體與金鑰：基本資料、可用的訂閱與模型、每月硬上限。
 * - db/usage.ts：閘道用量彙總：總覽、專案花費、期間比較、匯出、未歸戶、軟體 × 模型。
 * - db/requests.ts：請求紀錄：依 feature 加總與逐筆查詢。
 * - db/billing.ts：GCP 帳單、Vertex 用量與對帳、贈金池。
 * - db/subscriptions.ts：訂閱帳號與扣款紀錄、訂閱費換算。
 * - db/economics.ts：訂閱划不划算：單位成本比較與訂閱省下的金額。
 * - db/local.ts：本機用量與遙測：訂閱制 CLI 的遙測與逐 session 用量。
 * - db/quota.ts：額度：免費金鑰池、訂閱方案用量與建議。
 * - db/budgets.ts：預算、告警、花費突增與到期提醒。
 * - db/board.ts：專案看板。
 */
export {
  getPool,
  getLockPool,
} from "./db/core";
export * from "./db/key-lock";
export * from "./db/settings";
export * from "./db/apps";
export * from "./db/usage";
export * from "./db/requests";
export {
  type BillingClientRow,
  type BillingSkuRow,
  type BillingExportState,
  type BillingSummary,
  getBillingSummary,
  type GcpUsageRow,
  type GcpUsageSummary,
  getGcpUsage,
  type VertexReconciliation,
  getVertexReconciliation,
  type CreditPoolLevel,
  type CreditPoolStatus,
  evaluateCreditPools,
  calibrateCreditPool,
  setCreditPoolWarn,
  setCreditPoolEnabled,
  listCreditSources,
  createCreditPool,
  type CreditSource,
  listCreditPoolProjects,
  countCallsByModelGroup,
  addCreditGrant,
  claimCreditPoolAlert,
  markCreditPoolAlerted,
} from "./db/billing";
export * from "./db/subscriptions";
export * from "./db/economics";
export * from "./db/local";
export * from "./db/quota";
export * from "./db/budgets";
export * from "./db/board";
