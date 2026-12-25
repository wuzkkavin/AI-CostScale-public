import { Suspense } from "react";
import Image from "next/image";
import { signOut } from "@/auth";
import NavRail from "./NavRail";
import ThemeToggle from "./ThemeToggle";
import BigScreenLink from "./BigScreenLink";
import DateRangeSeg from "./DateRangeSeg";
import TodoSection from "./TodoSection";
import ToolLinks from "./ToolLinks";
import { UiProvider } from "@/components/ui";
import { maskEmail } from "@/lib/mask-email";
import { footerCredit } from "@/lib/public-urls";

async function doSignOut() {
  "use server";
  await signOut({ redirectTo: "/login" });
}

export default function AppShell({
  children,
  userEmail,
}: {
  children: React.ReactNode;
  userEmail: string | null;
}) {
  const initial = userEmail ? userEmail.charAt(0).toUpperCase() : "D";
  const credit = footerCredit();

  return (
    <UiProvider>
    <a className="skip-link" href="#content">
      跳到內容
    </a>
    <div className="wrap">
      <header>
        <div className="masthead">
          <Image
            className="brandmark"
            src="/logo.png"
            alt="AI CostScale"
            width={30}
            height={30}
            priority
          />
          <div>
            <div className="brand-name">AI CostScale</div>
          </div>
          <span className="brand-sub">AI 用量與成本管理中心</span>
          <div className="masthead-tools">
            {/* 大屏在儀表板外框之外，按「返回儀表板」之後要能再回去。
                按一下換下一種大屏風格，所以是按鈕不是連結，見 BigScreenLink.tsx。 */}
            <BigScreenLink />
            <ThemeToggle />
            <ToolLinks />
            <div className="who">
              <div className="avatar" title={userEmail ? maskEmail(userEmail) : "開發模式"}>
                {initial}
              </div>
              <form action={doSignOut}>
                <button className="btn-ghost btn-signout" type="submit" aria-label="登出" title="登出">
                  <svg
                    className="tool-icon"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
                  </svg>
                  <span className="tool-label">登出</span>
                </button>
              </form>
            </div>
          </div>
        </div>
        {/* 日期選單跟導覽同一列、不放進右上角：它不是每一頁都有，放在那裡會讓登出鈕跟著移位。 */}
        <div className="nav-row">
          <nav aria-label="主要導覽">
            <NavRail />
          </nav>
          <Suspense fallback={null}>
            <DateRangeSeg />
          </Suspense>
        </div>
      </header>

      <main id="content" tabIndex={-1}>
        <Suspense fallback={null}>
          <TodoSection />
        </Suspense>
        {children}
      </main>

      <footer>
        <span>v0.1</span>
        <span className="sep">/</span>
        {credit ? (
          <span>{credit.url ? <a href={credit.url}>{credit.text}</a> : credit.text}</span>
        ) : (
          <span>AI CostScale · 開源自架版</span>
        )}
      </footer>
    </div>
    </UiProvider>
  );
}
