# 本機假資料庫 costscale_devseed

**這只給本機測試用，不得在正式主機執行。**

建出來的是一個獨立的資料庫 `costscale_devseed`，原本的開發庫 `costscale` 不會被更動。

## 三步使用

開始前確認 Docker Desktop 已啟動，容器 `costscale-db-1` 正在執行。以下指令都在專案根目錄用 Git Bash 執行。

### 第 1 步：建立

```bash
bash scripts/dev/dev-db.sh
```

最後出現各表筆數與「完成。」即成功。可以重複執行，每次都整個重建。容器名稱不同時：

```bash
DEV_DB_CONTAINER=你的容器名稱 bash scripts/dev/dev-db.sh
```

### 第 2 步：看預期數字

```bash
docker exec -i costscale-db-1 psql -U costscale -d costscale_devseed -f - < scripts/dev/expected.sql
```

要在畫面上核對：啟動儀表板時，把連線設定 `DATABASE_URL` 最後面的資料庫名稱改成 `costscale_devseed`，再打開各頁面比對。核對完改回原本的名稱。

### 第 3 步：刪除

```bash
docker exec -i costscale-db-1 psql -U costscale -d postgres -c "DROP DATABASE IF EXISTS costscale_devseed WITH (FORCE);"
```

## 重拍說明書的截圖

說明頁的圖不是手動截的。畫面改版後，照這四步重拍，圖上的紅圈會自己對好位置。以下在專案根目錄執行，需要電腦上有 `playwright-core` 套件。

1. 建立假資料庫：`bash scripts/dev/dev-db.sh`
2. 開示範站，等它印出 Ready，不要關：`node dashboard/scripts/manual-demo.mjs`。它會把示範資料放進 `costscale_devseed`，並用假的閘道，不會連到真的閘道。
3. 另開一個視窗拍圖。只想重拍幾張時，最後面加上圖的名稱，用逗號分開：

   ```bash
   PLAYWRIGHT_CORE="playwright-core 套件的資料夾" node dashboard/scripts/manual-shots.mjs
   ```

4. 關掉示範站，再執行一次第 1 步，換回平常的假資料。

拍完逐張看過，再執行 `cd dashboard && node --test tests/manual.test.mjs`。說明書的步驟數與圖上的紅圈數不同時，測試會指出是哪一張。

## 要知道的事

- 資料以建立當下的時間為準。隔天以後要核對「本月到今天」，重新執行第 1 步。
- alpha 的單一軟體預算上限依建立當天是幾號計算：只算現行金鑰一律低於警示門檻（80%），含舊金鑰一律超過。每月 1 至 3 日含舊金鑰會超過 100%（顯示超標），4 日起顯示警示。
- 軟體名稱以 `dev-seed-` 開頭，金鑰與請求編號以 `devseed` 開頭。訂閱的服務名稱沿用 `Claude`、`ChatGPT`（儀表板靠名稱對應 token 來源），方案欄填 `dev-seed`。
- 啟用中的軟體共 10 個：`dev-seed-alpha`、`dev-seed-beta`、`dev-seed-app04` 到 `dev-seed-app11`。已封存 1 個：`dev-seed-gamma`。
- 本機用量（Claude Code、Codex）與遙測只有本月資料，選「上月」時這幾格是空的。
- 金鑰頁、模型路由頁、即時額度需要閘道服務，不由這份假資料提供。

## 沒放假資料的表

| 資料表 | 影響 |
|---|---|
| `costscale.gcp_usage` | 「Vertex 用量」區塊顯示空白；全域預算只含閘道花費 |
| `costscale.sub_usage`、`costscale.sub_usage_history` | 「訂閱額度剩餘」顯示空白 |
| `costscale.quota_pools` | 「免費額度剩餘」顯示空白 |
| `costscale.budget_alerts`、`costscale.spike_alerts` | 沒有告警紀錄 |
| `costscale.credit_pools`、`costscale.credit_pool_grants` | 沒有贈金餘額 |
| `costscale.app_subscriptions` | 沒有軟體的訂閱模型設定 |
| `costscale.board_github`、`costscale.board_overrides`、`costscale.board_activity` | 看板只有 2 張手動卡片 |

閘道的資料表只建儀表板會讀的三張：`LiteLLM_SpendLogs`、`LiteLLM_VerificationToken`、`LiteLLM_DeletedVerificationToken`。
