import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { auth } from "@/auth";
import { authSecretProblem } from "@/lib/secret-check";
import { noteAuthDisabledPass } from "@/lib/security-env";
import { isApiPath, isPublicApiRequest } from "@/lib/api-access";

/**
 * Next.js 16 把 middleware.js 重新命名為 proxy.js（行為相同，只是換了檔名與
 * 匯出函式名），這裡沿用官方新慣例。功能對應原始需求裡的 middleware.ts：
 * AUTH_DISABLED=1 時直接放行；否則沒有 session 時，頁面導去 /login、API 回 401 JSON。
 *
 * API 預設要登入，只有 lib/api-access.ts 清單上的端點例外（它們自己驗固定 token）。
 * 各 route handler 仍然用 lib/auth-guard.ts 的 requireSession() 再查一次，兩道防線。
 */
export async function proxy(request: NextRequest) {
  if (process.env.AUTH_DISABLED === "1") {
    // 放行時留一行警告（有節流）；每一頁最上方的「待處理事項」也會固定顯示（lib/todo.ts）。
    noteAuthDisabledPass();
    return NextResponse.next();
  }

  const { pathname } = request.nextUrl;
  if (pathname === "/login" || isPublicApiRequest(request.method, pathname)) {
    return NextResponse.next();
  }

  // AUTH_SECRET 沒設好（空值、範本值、太短）：不看任何 session，一律當成沒登入。
  // auth.ts 本身也已停用所有登入並換掉簽章密鑰，這裡是第二道，不依賴 next-auth 的行為。
  const session = authSecretProblem() !== null ? null : await auth();
  if (!session?.user) {
    // 呼叫 API 的是程式，給它看得懂的 401，不要轉址到 HTML 登入頁。
    if (isApiPath(pathname)) {
      return NextResponse.json({ error: "未登入或 session 已過期" }, { status: 401 });
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("from", pathname);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    // 靜態資源（Logo、圖示）一律不經過登入守衛，
    // 否則未登入時登入頁自己的 Logo 也會被導去 /login（2026-08-19 踩到）。
    // 登入頁用到的圖都要列在這裡：2026-09-12 換上插畫時漏了 login-illustration.png，
    // 未登入的人拿到的是 307 轉址，登入頁的圖是破的。
    // 最後兩項是收大量資料的端點（要完全相符才跳過），理由見 lib/api-access.ts 的
    // PROXY_SKIPPED_API_PATHS。
    "/((?!_next/static|_next/image|favicon.ico|logo.png|icon.png|apple-icon.png|login-illustration.png|api/otel/v1/metrics$|api/cli-usage$).*)",
  ],
};
