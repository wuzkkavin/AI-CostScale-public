import Image from "next/image";
import { redirect } from "next/navigation";
import { AuthError } from "next-auth";
import { signIn } from "@/auth";
import { Command } from "@/components/ui";
import { loginMethods } from "@/lib/auth-config";
import { isLocalMode } from "@/lib/mode";
import { secretProblemText } from "@/lib/secret-check";
import { applyCommands, enterDirStep, LOCAL_SETUP_COMMAND, type FixStep } from "@/lib/security-warnings";
import { loginErrorText } from "@/lib/subs-text";

export const metadata = {
  title: "登入 · AI CostScale",
};

// 登入頁要依 .env 即時判斷有哪些登入方式，不能在建置時就定死。
export const dynamic = "force-dynamic";

/*
 * 下面的步驟沒登入也看得到，所以資料夾只用佔位文字，不寫出這台主機實際的安裝位置。
 * 說明頁要登入才看得到，不能只給連結。
 */
function applyStep(local: boolean): FixStep {
  return {
    text: `讓新設定生效，做完後重新整理這個頁面。只執行 restart 不會讀到新的 .env。${local ? "" : "依你的安裝方式選一行執行："}`,
    commands: applyCommands("dashboard", local),
  };
}

function secretSteps(local: boolean): FixStep[] {
  if (local) {
    return [
      enterDirStep(null, true),
      {
        text: "執行設定工具，選「檢查並補齊缺少的欄位」。它會把太短或範本值的 AUTH_SECRET 換成新的亂數：",
        commands: [{ label: null, command: LOCAL_SETUP_COMMAND }],
      },
      applyStep(true),
    ];
  }
  return [
    enterDirStep(null),
    { text: "產生一組新的亂數，把印出來的那一行複製起來：", commands: [{ label: null, command: "openssl rand -hex 32" }] },
    {
      text: "打開 .env，找到 AUTH_SECRET= 那一行，把等號後面換成剛才複製的亂數（前後不要留空白），存檔。",
      commands: [{ label: null, command: "nano .env" }],
    },
    {
      text:
        "確認至少有一種登入方式，少了的話，連你自己也進不去。用帳號密碼登入，就執行下面這一行設定帳號與密碼（已經設過就略過）；" +
        "用 Google 登入，就確認 .env 的 AUTH_GOOGLE_ID、AUTH_GOOGLE_SECRET、AUTH_ALLOWED_EMAILS 都填好了。",
      commands: [{ label: null, command: "bash scripts/set-admin-password.sh" }],
    },
    applyStep(false),
  ];
}

function methodSteps(local: boolean): FixStep[] {
  return [
    enterDirStep(null, local),
    local
      ? {
          text: "執行設定工具，選「更改管理員帳號或密碼」，依畫面提示設定：",
          commands: [{ label: null, command: LOCAL_SETUP_COMMAND }],
        }
      : {
          text: "執行下面這一行，依畫面提示設定管理員的帳號與密碼。想改用 Google 登入，做法看 INSTALL.md 第 4 節。",
          commands: [{ label: null, command: "bash scripts/set-admin-password.sh" }],
        },
    applyStep(local),
  ];
}

function Steps({ steps }: { steps: FixStep[] }) {
  return (
    <ol>
      {steps.map((step) => (
        <li key={step.text}>
          {step.text}
          {step.commands?.map((c) => <Command key={c.command} label={c.label} command={c.command} />)}
        </li>
      ))}
    </ol>
  );
}

/** 登入後要回去的路徑：只收站內路徑，擋掉 //evil.com 與 /\evil.com 這類寫法。 */
function safeRedirect(from: string | undefined): string {
  if (!from || !from.startsWith("/") || from.startsWith("//") || from.startsWith("/\\") || from === "/login") {
    return "/";
  }
  return from;
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; code?: string; from?: string }>;
}) {
  const params = await searchParams;
  const redirectTo = safeRedirect(params.from);
  const { password, google, secretProblem } = loginMethods();
  const local = isLocalMode();

  async function passwordLogin(formData: FormData) {
    "use server";
    try {
      await signIn("credentials", {
        username: String(formData.get("username") ?? ""),
        password: String(formData.get("password") ?? ""),
        redirectTo,
      });
    } catch (e) {
      // 登入成功時 signIn 會丟出導向用的例外，必須原樣往外丟；只攔登入失敗。
      if (e instanceof AuthError) {
        const code = (e as { code?: string }).code ?? "";
        const q = new URLSearchParams({ error: "CredentialsSignin", code });
        if (redirectTo !== "/") q.set("from", redirectTo);
        redirect(`/login?${q.toString()}`);
      }
      throw e;
    }
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <Image
          className="login-art"
          src="/login-illustration.png"
          alt="AI CostScale：小機器人在挖 token 硬幣"
          width={160}
          height={160}
          priority
        />
        <div className="login-title">AI CostScale</div>
        <div className="login-sub">AI 用量與成本管理中心</div>

        {password ? (
          <form className="login-form" action={passwordLogin}>
            <label className="login-field">
              <span>帳號</span>
              <input
                name="username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={64}
                required
              />
            </label>
            <label className="login-field">
              <span>密碼</span>
              <input name="password" type="password" autoComplete="current-password" maxLength={1024} required />
            </label>
            <button className="btn-login" type="submit">
              登入
            </button>
          </form>
        ) : null}

        {password && google ? <div className="login-or">或</div> : null}

        {google ? (
          <form
            action={async () => {
              "use server";
              await signIn("google", { redirectTo });
            }}
          >
            <button className="btn-google" type="submit">
              <svg width="17" height="17" viewBox="0 0 48 48" aria-hidden="true">
                <path
                  fill="#EA4335"
                  d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.8 6.1C12.3 13.4 17.7 9.5 24 9.5z"
                />
                <path
                  fill="#4285F4"
                  d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z"
                />
                <path
                  fill="#FBBC05"
                  d="M10.4 28.7a14.5 14.5 0 0 1 0-9.4l-7.8-6.1a24 24 0 0 0 0 21.6l7.8-6.1z"
                />
                <path
                  fill="#34A853"
                  d="M24 48c6.2 0 11.4-2 15.4-5.5l-7.5-5.8c-2.1 1.4-4.8 2.3-7.9 2.3-6.3 0-11.7-3.9-13.6-9.3l-7.8 6.1C6.5 42.6 14.6 48 24 48z"
                />
              </svg>
              使用 Google 登入
            </button>
          </form>
        ) : null}

        {google ? <div className="login-note">只有名單上的 Google 帳號能登入</div> : null}

        {secretProblem !== null ? (
          <div className="login-secret-warn" role="alert">
            <strong>登入功能已停用：AUTH_SECRET 還沒設好</strong>
            <p>
              .env 裡的 <code>AUTH_SECRET</code> {secretProblemText(secretProblem)}。這個欄位是儀表板簽發登入憑證用的密鑰，
              沒設好的時候，系統會拒絕所有登入，避免有人用公開的預設值偽造登入。
            </p>
            <p>請安裝這套軟體的人依序做：</p>
            <Steps steps={secretSteps(local)} />
          </div>
        ) : null}

        {secretProblem === null && !password && !google ? (
          <div className="login-secret-warn" role="alert">
            <strong>還沒有設定任何登入方式</strong>
            <p>現在沒有人能登入。這是刻意的：沒有設定時，系統不會放行任何人。</p>
            <p>請安裝這套軟體的人依序做：</p>
            <Steps steps={methodSteps(local)} />
          </div>
        ) : null}

        {params.error ? (
          <div className="login-error" role="alert">
            {loginErrorText(params.error, params.code)}
          </div>
        ) : null}
      </div>
    </div>
  );
}
