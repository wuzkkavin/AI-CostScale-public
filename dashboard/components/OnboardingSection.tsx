import { cookies } from "next/headers";
import { connection } from "next/server";
import { ONBOARDING_COOKIE } from "@/lib/onboarding";
import { loadOnboarding } from "@/lib/onboarding-data";
import OnboardingPanel from "./OnboardingPanel";

/**
 * 總覽最上面的「開始使用」。沒有還沒做的步驟時什麼都不渲染。
 * force：從說明頁點回來看（/?onboarding=1），做完或收起了也照樣展開。
 */
export default async function OnboardingSection({ force = false }: { force?: boolean }) {
  await connection();
  const onboarding = await loadOnboarding(force);
  if (!onboarding) return null;
  const folded = !force && (await cookies()).get(ONBOARDING_COOKIE)?.value === "1";
  return <OnboardingPanel onboarding={onboarding} folded={folded} force={force} />;
}
