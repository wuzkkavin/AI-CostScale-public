"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useSyncExternalStore, useTransition } from "react";
import { Button, ButtonLink, Command } from "@/components/ui";
import { ONBOARDING_COOKIE, type Onboarding, type OnboardingStep } from "@/lib/onboarding";

const SKIP_KEY = "costscale.onboarding.skip-subscription";
const CHANGE_EVENT = "costscale-onboarding";

let skippedInMemory = false;

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function readSkipped(): "yes" | "no" {
  try {
    if (window.localStorage.getItem(SKIP_KEY) === "1") return "yes";
  } catch {
    // 讀不到就看這次瀏覽期間有沒有按過
  }
  return skippedInMemory ? "yes" : "no";
}

function skip() {
  skippedInMemory = true;
  try {
    window.localStorage.setItem(SKIP_KEY, "1");
  } catch {
    // 存不了的話，重新整理後會再出現
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** 「先收起」只記在這個瀏覽器，換一台會再看到清單。 */
function setFolded(folded: boolean) {
  document.cookie = `${ONBOARDING_COOKIE}=${folded ? "1" : ""}; path=/; SameSite=Lax; max-age=${folded ? 31536000 : 0}`;
}

export default function OnboardingPanel({
  onboarding,
  folded,
  force,
}: {
  onboarding: Onboarding;
  folded: boolean;
  /** 從說明頁點回來看：每一步都展開說明。 */
  force: boolean;
}) {
  const titleId = useId();
  const router = useRouter();
  const { steps, current, doneCount, remaining } = onboarding;
  const skipped = useSyncExternalStore(subscribe, readSkipped, () => "unknown" as const);
  // 只剩選做的那一步時，先確認這台瀏覽器有沒有按過「不用再顯示」，避免閃一下又消失。
  if (!force && current === "subscription" && skipped !== "no") return null;

  const toggle = (value: boolean) => {
    setFolded(value);
    router.refresh();
  };

  if (folded) {
    return (
      <section className="onboard onboard-folded" aria-labelledby={titleId}>
        <span id={titleId}>{remaining > 0 ? `「開始使用」還有 ${remaining} 步沒完成` : "「開始使用」還有一步選做的"}</span>
        <Button size="sm" onClick={() => toggle(false)}>
          展開
        </Button>
      </section>
    );
  }

  return (
    <section className="onboard" aria-labelledby={titleId}>
      <div className="onboard-head">
        <h2 id={titleId}>開始使用</h2>
        <span>
          完成 {doneCount} / {steps.length} 步
        </span>
        {force ? null : (
          <Button size="sm" variant="text" onClick={() => toggle(true)}>
            先收起
          </Button>
        )}
      </div>
      <ol className="onboard-steps">
        {steps.map((step, i) => {
          const now = step.id === current;
          return (
            <li
              key={step.id}
              className={step.done ? "is-done" : now ? "is-now" : undefined}
              aria-current={now ? "step" : undefined}
            >
              <span className="onboard-mark" aria-hidden="true">
                {step.done ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                  </svg>
                ) : step.done === null ? (
                  "?"
                ) : (
                  i + 1
                )}
              </span>
              <div className="onboard-body">
                <span className="onboard-title">
                  {step.title}
                  {step.optional ? "（選做）" : ""}
                  {step.done === null ? "：無法確認" : null}
                  {step.done ? <span className="ui-sr">：已完成</span> : null}
                </span>
                {now ? <StepBody step={step} /> : force || step.done === null ? <p>{step.note || step.desc}</p> : null}
              </div>
            </li>
          );
        })}
      </ol>
      {force ? (
        <p className="onboard-more">
          接下來可以做：到<Link href="/apps">軟體</Link>頁替軟體設每月上限，花到上限就自動擋住；看一遍
          <Link href="/manual">說明</Link>，了解每個數字怎麼讀。
        </p>
      ) : null}
    </section>
  );
}

function StepBody({ step }: { step: OnboardingStep }) {
  return (
    <>
      <p>{step.desc}</p>
      {step.note ? <p>{step.note}</p> : null}
      {step.commands.map((c) => (
        <Command key={c.command} label={c.label} command={c.command} />
      ))}
      <StepActions step={step} />
    </>
  );
}

function StepActions({ step }: { step: OnboardingStep }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [checked, setChecked] = useState(false);
  // 這幾步在別的地方做完才會打勾，給一顆按鈕重新看。
  const recheck = step.id === "call" || step.id === "schedule" || (step.id === "key" && step.commands.length > 0);
  return (
    <>
      <div className="onboard-acts">
        {recheck ? (
          <Button
            variant="primary"
            loading={pending}
            loadingLabel="檢查中…"
            onClick={() => {
              setChecked(false);
              startTransition(() => {
                router.refresh();
                setChecked(true);
              });
            }}
          >
            重新檢查
          </Button>
        ) : null}
        {step.link ? (
          <ButtonLink variant={recheck ? undefined : "primary"} href={step.link.href}>
            {step.link.label}
          </ButtonLink>
        ) : null}
        {step.optional ? (
          <Button variant="text" onClick={skip}>
            我沒有訂閱，不用再顯示
          </Button>
        ) : null}
      </div>
      {recheck ? (
        <p role="status" className="onboard-result">
          {checked && !pending
            ? step.id === "call"
              ? "還沒收到成功的呼叫。到「請求紀錄」看有沒有失敗的那一筆，或打開說明頁的「打不通的時候」。"
              : "還沒有看到更新，照上面的做法再檢查一次。"
            : null}
        </p>
      ) : null}
    </>
  );
}
