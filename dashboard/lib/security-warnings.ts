/**
 * 儀表板的安全警告（純函式，不碰環境變數與其他檔案，方便用 node 直接跑測試：scripts/test-security-warnings.mjs）。
 *
 * 三種警告，都「不阻擋啟動」，只負責讓人看到：
 *   - auth-disabled：AUTH_DISABLED=1，所有頁面與 API 免登入。保留這個開關是為了測試，但不能無聲無息。
 *   - master-key-template：LITELLM_MASTER_KEY 還是 .env.example 的範本值（公開的）。
 *   - db-password-template：資料庫密碼還是 .env.example 的範本值（公開的）。
 *
 * 版面上固定顯示在每一頁最上方（待處理事項的安全類，lib/todo.ts），啟動時與放行時另外留 log（lib/security-env.ts）。
 * 雲端主機套用設定的指令有兩種（一般安裝、用到 docker-compose.vps.yml 的主機），兩種都列，由看的人選；安裝資料夾由呼叫端傳入。
 * 裝在自己電腦上（local）時只有一種，而且盡量用設定工具，不用手改 .env。
 */

export type SecurityWarningId = "auth-disabled" | "master-key-template" | "db-password-template";

export type FixCommand = { label: string | null; command: string };
/** 一個步驟：先說明，再列出可以整行複製的指令。 */
export type FixStep = { text: string; commands?: FixCommand[] };

export type SecurityWarning = {
  id: SecurityWarningId;
  /** 橫幅左邊的短標籤。 */
  tag: string;
  /** 一句話講清楚「現在有什麼風險」。 */
  summary: string;
  /** 怎麼改回來，一步一項。 */
  fix: FixStep[];
  /** 說明頁的完整步驟。 */
  help: string;
};

export type SecurityFlags = {
  authDisabled: boolean;
  /** LITELLM_MASTER_KEY 是範本值、空值時為 true。 */
  masterKeyTemplate: boolean;
  /** 資料庫密碼是範本值、空值時為 true。 */
  dbPasswordTemplate: boolean;
};

/** 指令裡代表安裝資料夾的那一段。路徑含空白或括號時要加引號，照貼才不會斷掉。 */
export function shellDir(installDir: string | null): string {
  if (!installDir) return "你的安裝資料夾";
  return /[\s()&;]/.test(installDir) ? `"${installDir}"` : installDir;
}

const cmd = (command: string): FixCommand[] => [{ label: null, command }];

/** 裝在自己電腦上時的設定工具。 */
export const LOCAL_SETUP_COMMAND = "docker compose -f docker-compose.setup.yml run --rm setup";

/** 第一步：進到安裝資料夾。不知道、或不能寫出實際位置（登入頁）時傳 null。 */
export function enterDirStep(installDir: string | null, local = false): FixStep {
  if (local) return { text: "打開終端機（Windows 用 PowerShell），用 cd 切到放這個專案的資料夾（裡面有 docker-compose.yml）。" };
  return {
    text: installDir
      ? "登入安裝這套軟體的主機，進到安裝資料夾："
      : "登入安裝這套軟體的主機。先把下面的「你的安裝資料夾」換成裡面有 docker-compose.yml 的那個資料夾的完整路徑，再執行：",
    commands: cmd(`cd ${shellDir(installDir)}`),
  };
}

/** 讓 .env 的新內容生效。services 是要重建的服務。 */
export function applyCommands(services: string, local = false): FixCommand[] {
  if (local) return cmd(`docker compose up -d ${services}`);
  const up = `--profile full up -d --no-deps ${services}`;
  return [
    { label: "一般安裝：", command: `docker compose ${up}` },
    {
      label: "安裝時有用到 docker-compose.vps.yml 的主機：",
      command: `docker compose -f docker-compose.yml -f docker-compose.vps.yml ${up}`,
    },
  ];
}

/**
 * installDir 是這套軟體裝在主機的哪個資料夾；沒設定傳 null，步驟改用通用說法。
 * local 是裝在自己電腦上的版本。兩個都由呼叫端讀環境變數後傳進來，這個檔維持純函式。
 */
export function buildSecurityWarnings(
  flags: SecurityFlags,
  installDir: string | null = null,
  local = false
): SecurityWarning[] {
  const out: SecurityWarning[] = [];
  const enter = enterDirStep(installDir, local);
  const applyText = local ? "讓它生效：" : "讓它生效。依你的安裝方式選一行執行：";
  const restartText = local
    ? "讓它生效。閘道會重新啟動，這段時間所有軟體都打不通："
    : "讓它生效。閘道會重新啟動，這段時間所有軟體都打不通。依你的安裝方式選一行執行：";
  const editEnv = local ? undefined : cmd("nano .env");
  const openEnv = local ? "用記事本或任何文字編輯器打開資料夾裡的 .env" : "打開 .env";

  if (flags.authDisabled) {
    out.push({
      id: "auth-disabled",
      tag: "登入檢查已關閉",
      summary:
        "目前設定了 AUTH_DISABLED=1：任何連得到這個網址的人，不用登入就能看到全部花費、替自己發金鑰。這個設定只能用在測試。",
      fix: local
        ? [
            enter,
            {
              text: "執行設定工具，選「檢查並補齊缺少的欄位」。它會確認登入的帳號密碼設好了，並把 AUTH_DISABLED 改回 0：",
              commands: cmd(LOCAL_SETUP_COMMAND),
            },
            { text: applyText, commands: applyCommands("dashboard", local) },
          ]
        : [
            enter,
            {
              text: "先確認至少有一種登入方式設好了，否則打開登入檢查之後連你自己也進不去。用帳號密碼登入的話，執行下面這一行設定帳號與密碼（已經設過就略過）：",
              commands: cmd("bash scripts/set-admin-password.sh"),
            },
            {
              text: "打開 .env，確認 AUTH_SECRET 填好了。只用 Google 登入的話，AUTH_GOOGLE_ID、AUTH_GOOGLE_SECRET、AUTH_ALLOWED_EMAILS 三行也都要填。",
              commands: editEnv,
            },
            { text: "找到 AUTH_DISABLED= 那一行，把等號後面改成 0，存檔。" },
            { text: applyText, commands: applyCommands("dashboard") },
          ],
      help: "/manual#login-fix",
    });
  }

  if (flags.masterKeyTemplate) {
    out.push({
      id: "master-key-template",
      tag: "主金鑰是範本值",
      summary:
        ".env 的 LITELLM_MASTER_KEY 是空的或還是範本裡的公開預設值：連得到轉送服務（閘道）的人只要知道這個預設值，就能用管理介面發金鑰、查看全部紀錄。",
      fix: [
        enter,
        ...(local
          ? [
              {
                text: "執行設定工具，選「檢查並補齊缺少的欄位」，它會把範本值換成新的亂數：",
                commands: cmd(LOCAL_SETUP_COMMAND),
              },
            ]
          : [
              { text: "產生一串亂數，把印出來的那一行複製起來：", commands: cmd("openssl rand -hex 32") },
              { text: "打開 .env，把 LITELLM_MASTER_KEY= 後面改成 sk- 加上這串亂數，存檔。", commands: editEnv },
            ]),
        { text: restartText, commands: applyCommands("dashboard litellm", local) },
        { text: "所有拿舊主金鑰呼叫閘道的腳本與服務都要換成新的，否則會被拒絕。" },
      ],
      help: "/manual#env-gateway",
    });
  }

  if (flags.dbPasswordTemplate) {
    out.push({
      id: "db-password-template",
      tag: "資料庫密碼是範本值",
      summary:
        ".env 的 DB_PASSWORD 還是範本裡的公開預設值。資料庫只綁在這台主機的 127.0.0.1，外部連不到，但主機上的任何程式都能用預設密碼登入。",
      fix: [
        enter,
        {
          text: "先在資料庫裡改密碼，順序不能反：只改 .env 會讓閘道與儀表板連不上資料庫。把下面的「新密碼」換成你自己的，只用英文字母和數字，再執行：",
          commands: cmd(`docker compose exec db psql -U costscale -d costscale -c "ALTER USER costscale PASSWORD '新密碼'"`),
        },
        { text: `${openEnv}，把 DB_PASSWORD= 後面改成同一組新密碼，存檔。`, commands: editEnv },
        {
          text: restartText,
          // 本機版的排程容器也連同一個資料庫，不指定服務就會一起換。
          commands: local ? cmd("docker compose up -d") : applyCommands("dashboard litellm"),
        },
      ],
      help: "/manual#env-gateway",
    });
  }

  return out;
}

/**
 * 「AUTH_DISABLED=1 放行」的 log 節流。每次放行都呼叫 note()，但同一段時間內只真正印一行，
 * 並在那一行帶上期間放行的次數，避免每個請求都洗版。第一次放行一定會印。
 */
export class PassLogGate {
  private lastLogAt = 0;
  private skipped = 0;
  private readonly intervalMs: number;
  constructor(intervalMs: number = 5 * 60 * 1000) {
    this.intervalMs = intervalMs;
  }

  /** 回傳要印的訊息；這次不用印回 null。 */
  note(now: number = Date.now()): string | null {
    if (this.lastLogAt !== 0 && now - this.lastLogAt < this.intervalMs) {
      this.skipped += 1;
      return null;
    }
    const prev = this.skipped;
    this.lastLogAt = now;
    this.skipped = 0;
    return (
      "[security] 警告：AUTH_DISABLED=1，登入檢查已關閉，這個請求沒有經過驗證就被放行。" +
      `（每 ${Math.round(this.intervalMs / 60000)} 分鐘最多記一行${prev > 0 ? `；上一行之後另有 ${prev} 次放行` : ""}）` +
      "要改回需要登入：把 .env 的 AUTH_DISABLED 改成 0，再重建儀表板。"
    );
  }
}
