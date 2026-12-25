<p align="center"><img src="docs/banner.png" alt="AI CostScale：自架的 AI 閘道與儀表板"></p>

# AI CostScale

**自架的 AI 用量與成本管理中心。** 把散在各個專案裡的 AI 金鑰收進一台閘道，每個專案只拿閘道發的「虛擬金鑰」。從此每個專案燒了多少 token、花了多少錢，都看得到，也管得住。

- 開源、自架，資料留在你自己的主機上
- 閘道用 [LiteLLM](https://github.com/BerriAI/litellm)，儀表板用 Next.js，資料庫用 PostgreSQL，一個 `docker compose` 全部拉起來
- 介面與說明全部是繁體中文

## 它解決什麼問題

同時跑好幾個 AI 專案之後，通常會遇到這幾件事：

- 月底帳單來了，分不出是哪個專案花掉的
- 一把金鑰貼在五個專案裡，要換金鑰得一個一個改
- 某個專案寫錯迴圈，一個晚上燒掉一個月的預算
- 已經付了 Claude、ChatGPT 的月費訂閱，自己的小工具卻還在另外付 API 費用

## 功能

| 功能 | 說明 |
|---|---|
| 虛擬金鑰 | 每個專案一把，可以限制它能用哪些模型；外洩了只要重新簽發那一把 |
| 每月硬上限 | 以台幣或美金設定，超過就由閘道直接拒絕，不會轉發給供應商 |
| 花費總覽 | 依專案、模型、日期拆開看，美金與台幣並列 |
| 營運大屏 | 全螢幕的即時數據畫面：流量拓撲、近 24 小時呼叫、免費額度、異常事件 |
| 免費額度追蹤 | 多把免費金鑰輪替，每天用了多少、剩多少一目了然 |
| 金鑰與模型 | 在網頁上新增、測試、移除供應商金鑰，換模型、改單價、停用模型；送出前先驗證，失敗自動還原 |
| 待處理事項 | 模型快停用、預算快超過、花費暴增、訂閱快續約，集中列在每一頁最上面，並附上怎麼處理 |
| 預算告警 | 接近或超過預算、單日花費暴增時寄信，同時顯示在儀表板上 |
| 用量明細 | 各通道用量與狀態、換模型試算、逐筆請求紀錄、Google Cloud 帳單核對 |
| 訂閱橋接（選用） | 讓自己的專案透過閘道使用你已付費的 Claude Code、Codex、Antigravity 訂閱 |
| 訂閱划不划算 | 統計訂閱實際用掉的 token，換算成官方 API 價格，看月費值不值得 |
| 專案看板（選用） | 彙整各專案 repo 裡的進度檔，一頁看完所有專案走到哪裡 |
| 圖文說明書 | 儀表板裡就有，常用的步驟都有標號截圖，不熟電腦的人也能照著做 |

## 架構

```
你的專案 ──虛擬金鑰──► 閘道（LiteLLM）──真金鑰──► Google／Groq／OpenRouter／…
                          │
                          ├─ 每一筆呼叫記帳 ──► PostgreSQL ◄── 儀表板（Next.js）
                          │
                          └─ SSH 反向隧道（選用）──► 家用電腦上的訂閱橋接
```

閘道本身不產生任何內容，它只做三件事：驗虛擬金鑰、換成真金鑰、記一筆帳。

## 需要什麼

有兩種裝法，依你的情況選一種（對照表在 [INSTALL.md 開頭](INSTALL.md)）：

| | 在自己電腦上安裝 | 雲端主機安裝 |
|---|---|---|
| 適合 | AI 專案都在自己這台電腦上跑，想看花費 | 專案分散在多台電腦、雲端服務，或要給別人用 |
| 需要 | Docker（Windows、Mac 用 Docker Desktop，Linux 用 Docker Engine），Compose v2.24.4 以上 | 一台 Linux 主機（2 GB 記憶體以上）、兩個網域 |
| 網址 | `http://localhost:3000`，只有這台電腦打得開 | `https://你的網域` |

- 儀表板用管理員帳號密碼登入，不需要 Google 帳號（Google 登入為選用）
- 用訂閱橋接的話（雲端主機安裝），再加一台 Windows 電腦

## 安裝

**只想在自己電腦上看花費**（只需要 Docker，不用主機與網域）：三步（取得程式碼、設定、啟動），指令在 Windows PowerShell、Mac、Linux 都相同。完整說明見 **[INSTALL.md 的「在自己電腦上安裝」](INSTALL.md)**。

```
git clone https://github.com/kmuftp-creater/AI-CostScale-public.git costscale
cd costscale
docker compose -f docker-compose.setup.yml run --rm setup
docker compose up -d --build
```

第三行互動問你管理員帳號密碼與一把 AI 金鑰（可跳過），第四行啟動。之後開 `http://localhost:3000` 登入。限制：只有這台電腦連得到、電腦關機就不通，沒有閘道看門狗，儀表板不能直接新增供應商金鑰與換模型，訂閱橋接、用量收集器、專案看板在本機模式沒有測試過。

**裝在雲端主機**：最快的做法：照 **[INSTALL.md 的「快速安裝」](INSTALL.md)** 執行一支腳本，回答幾個問題就裝好。要手動安裝，照 **[INSTALL.md](INSTALL.md)** 第 1 到 8 節一節一節做，每一節都有確認步驟。

第 1～8 節做完，閘道與儀表板就能用了。以下是選用元件，要用哪個再裝哪個：

| 想要的功能 | 裝哪裡 |
|---|---|
| 讓自己的專案用你已付費的 Claude Code／Codex 訂閱 | INSTALL 第 9 節（訂閱橋接） |
| 統計自己用掉的訂閱 token，算「省下多少」 | INSTALL 第 10 節（把 `collector/` 複製到那台電腦雙擊安裝） |
| **專案看板**：一頁看完所有專案走到哪 | INSTALL 第 11 節＋ `helper/README.md`（看板讀各專案 repo 裡的 `doc/status.json`，要先裝小幫手把它推上來） |

用 Claude Code 的話，可以讓它帶你裝：把 `skills/costscale-install` 資料夾複製到 `~/.claude/skills/`，然後對 Claude Code 說「幫我安裝 AI CostScale」。

## 更新到新版

先備份，再取得新版、更新資料庫、重建，每一步的指令都在 INSTALL.md：

- 裝在雲端主機：[INSTALL.md 第 12 節](INSTALL.md#12-更新到新版)，資料庫用 `bash scripts/migrate.sh up` 更新
- 裝在自己電腦上：[INSTALL.md 的「更新到新版」](INSTALL.md#更新到新版)，Windows 不需要 bash

## 目錄

```
docker-compose.yml        閘道＋資料庫＋儀表板
docker-compose.vps.yml    正式機覆寫檔（埠位、憑證掛載）
docker-compose.setup.yml  本機安裝模式的設定工具（只需要 Docker）
litellm-config.yaml       閘道的模型與供應商設定
.env.example              所有設定項目與說明
dashboard/                儀表板（Next.js），測試在 dashboard/tests/
db/init/                  資料表，第一次啟動時自動建立；之後的更新用 scripts/migrate.sh 套用
scripts/                  主機上的排程腳本、資料庫更新、發金鑰；local-setup.py 與 local-scheduler.py 是本機安裝模式用的
collector/                訂閱用量收集器：複製到任何一台 Windows 電腦，雙擊安裝
scripts/dev/              開發用：假資料庫、說明書截圖用的示範站、資料庫更新的測試
.github/workflows/        自動測試：型別、測試、ESLint、建置
deploy/                   nginx 設定片段與主機設定腳本
bridge/                   訂閱橋接（Windows）
helper/                   專案看板的本機小幫手（Windows）
claude-skill/             讓 AI 產生專案進度檔的 Claude Code skill
skills/costscale-install/ 帶你安裝這套軟體的 Claude Code skill
```

## 關於訂閱橋接

訂閱橋接**只適合你自己用的專案**。把個人訂閱的額度拿去服務付費客戶，等於轉賣訂閱，會違反各家的服務條款。付費產品請使用 API 金鑰。

## 授權

> `dashboard/public/private/` 裡的文字貼紙圖是網友自製、非官方的第三方圖檔，不在 MIT 授權範圍內，詳見該目錄的 `THIRD-PARTY-NOTICE.md`。

> `dashboard/app/fonts/` 裡的字型是 SIL OFL 1.1 授權，全文在各字型資料夾的 `OFL.txt`。

[MIT](LICENSE)
