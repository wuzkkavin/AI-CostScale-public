import Link from "next/link";
import type { SubUsageRow } from "@/lib/db";
import { DataState, Disclosure, Notice } from "@/components/ui";
import { formatTaipei } from "@/lib/format";
import { quotaNotes, shortDay, splitQuota } from "@/lib/home-view";
import { isLoadFailed } from "@/lib/load-state";
import { isLocalMode } from "@/lib/mode";

/** 資料庫存的是機器名，直接顯示看不出是哪一個訂閱帳號。 */
const PROVIDER_LABEL: Record<string, string> = {
  codex: "Codex（ChatGPT 訂閱）",
  antigravity: "Antigravity（Google 訂閱）",
  claude: "Claude Code（Claude 訂閱）",
};
const providerName = (provider: string) => PROVIDER_LABEL[provider] ?? provider;

/** 訂閱額度剩多少。數字由訂閱橋接定時抓回來，不是即時的。 */
export default function SubscriptionQuota({ rows, now }: { rows: SubUsageRow[]; now: Date }) {
  const failed = isLoadFailed(rows);
  const { current, expired } = splitQuota(rows, now);
  const shown = (provider: string) => current.some((u) => u.provider === provider);
  return (
    <section className="block tight" id="subscription-quota">
      <div className="panel">
        <div className="home-head">
          <h2 className="panel-title">訂閱額度還剩多少</h2>
          <p>訂閱方案本身的使用限制，由各家回報，不用自己填。</p>
        </div>
        {rows.length > 0 ? (
          <>
            {current.length > 0 ? (
              <>
                {failed ? (
                  <Notice tone="warn">讀不到最近的使用速度，暫時不能預估會不會提早用完。</Notice>
                ) : null}
                <ul className="home-quota">
                  {current.map((u) => (
                    <li key={`${u.provider}-${u.windowLabel}`}>
                      <h3>
                        {providerName(u.provider)}
                        <span>
                          {u.windowLabel}
                          {u.plan ? `，${u.plan} 方案` : ""}
                        </span>
                      </h3>
                      <div className={`stat-figure${u.limitReached ? " home-bad" : ""}`}>
                        <span className="unit">剩 </span>
                        {Math.round(u.remainingPercent)}
                        <span className="unit"> %</span>
                      </div>
                      <p className="home-note">
                        {quotaNotes(u, u.resetAt ? shortDay(formatTaipei(u.resetAt).slice(0, 10).replaceAll("/", "-")) : null).join("。")}。
                      </p>
                    </li>
                  ))}
                </ul>
                {shown("antigravity") || shown("claude") ? (
                  <p className="home-note">
                    {shown("antigravity") ? "Antigravity 的「Claude+GPT」是它自己附的額度，跟你的 Claude 訂閱無關。" : null}
                    {shown("claude") ? "查 Claude 的額度每次會用掉一點點額度。" : null}
                  </p>
                ) : null}
              </>
            ) : (
              <DataState kind="empty" title="現在沒有可以顯示的額度">
                收到的都是重置前的舊數字。項目列在下面。
              </DataState>
            )}
            {expired.length > 0 ? (
              <div className="home-quota-old">
                <Disclosure title={`有 ${expired.length} 項沒有顯示`} hint="重置時間已經過了，手上是舊數字">
                  <ul className="home-lines">
                    {expired.map((u) => (
                      <li key={`${u.provider}-${u.windowLabel}`}>
                        <span>
                          {providerName(u.provider)}，{u.windowLabel}
                        </span>
                        <span>最後收到 {formatTaipei(u.fetchedAt).slice(0, 10)}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="home-note">
                    訂閱橋接還沒有回報這幾項的新數字。剛重置的話，過 15 分鐘再看；很久沒更新、你也沒在用，就不用理它。
                    <Link href="/usage?view=status">看訂閱橋接通不通</Link>
                  </p>
                </Disclosure>
              </div>
            ) : null}
          </>
        ) : failed ? (
          <DataState kind="error" what="訂閱額度" />
        ) : (
          <DataState kind="setup" title="還沒有啟用（選用）" link={{ href: "/usage?view=status", label: "看訂閱橋接通不通" }}>
            <p>
              {isLocalMode() ? (
                "這個數字要靠訂閱橋接回報。裝在自己電腦上的版本沒有包含橋接，這一格會維持空白，不影響其他功能。"
              ) : (
                <>
                  裝了訂閱橋接，這裡才會顯示額度。不裝不影響其他功能，怎麼裝看說明頁的
                  <Link href="/manual#bridge">「讓軟體用你的訂閱額度」</Link>。
                </>
              )}
            </p>
          </DataState>
        )}
      </div>
    </section>
  );
}
