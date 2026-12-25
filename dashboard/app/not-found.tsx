import Image from "next/image";
import { ButtonLink } from "@/components/ui";

export const metadata = { title: "找不到這一頁 · AI CostScale" };

/** 沒有這個網址時的畫面。不套儀表板外框：外框會列出待處理事項，這一頁有機會被沒登入的人看到。 */
export default function NotFound() {
  return (
    <main className="login-page">
      <div className="login-card">
        <Image src="/logo.png" alt="" width={56} height={56} className="notfound-logo" />
        <h1 className="login-title">找不到這一頁</h1>
        <p className="login-sub">網址打錯了，或這一頁已經搬走。回總覽可以找到每一頁。</p>
        <ButtonLink variant="primary" href="/">
          回總覽
        </ButtonLink>
      </div>
    </main>
  );
}
