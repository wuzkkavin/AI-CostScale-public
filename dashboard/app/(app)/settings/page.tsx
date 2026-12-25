import Link from "next/link";
import { Disclosure, Notice, PageHead, ButtonLink } from "@/components/ui";
import { getFxRate, listAppLimits, listQuotaPools, SPIKE_DEFAULT_MIN_USD, SPIKE_DEFAULT_MULTIPLIER } from "@/lib/db";
import { googleEnabled, passwordEnabled } from "@/lib/auth-config";
import { isLoadFailed } from "@/lib/load-state";
import { isLocalMode } from "@/lib/mode";
import { alertRecipients, mailConfigured } from "@/lib/mail";
import { dashboardUrl, footerCredit, gatewayUrl, installDir } from "@/lib/public-urls";
import { buildSettingsOverview, type SettingGroup, type SettingItem } from "@/lib/settings-overview";
import { modelExpiryWarnDays, readCreditPools, readMonthBudgets, readSettings } from "@/lib/todo-data";
import "./settings.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "設定 · AI CostScale" };

/** 讀不到就回 null。要在展開或 map 之前檢查，標記才還在。 */
const ok = <T,>(value: T): T | null => (isLoadFailed(value) ? null : value);

/** 設定總覽：列出每一項設定現在的值，以及去哪裡改。這一頁不直接改設定。 */
export default async function SettingsPage() {
  const [settings, fxRate, budgets, limits, credits, quotas] = await Promise.all([
    readSettings(),
    getFxRate(),
    readMonthBudgets(),
    listAppLimits(),
    readCreditPools(),
    listQuotaPools(),
  ]);
  const fx = ok(fxRate);
  const budgetRows = ok(budgets);
  const limitRows = ok(limits);
  const quotaRows = ok(quotas);
  const groups = buildSettingsOverview(
    {
      settings: ok(settings),
      fx: fx ? { rate: fx.rate, auto: fx.source !== "manual", day: fx.day } : null,
      budgets: budgetRows ? { total: budgetRows.length, enabled: budgetRows.filter((b) => b.enabled).length } : null,
      hardLimits: limitRows
        ? { apps: limitRows.length, limited: limitRows.filter((l) => l.hardLimitUsd !== null).length }
        : null,
      creditWarnings: ok(credits),
      freeQuotas: quotaRows
        ? {
            total: quotaRows.length,
            limited: quotaRows.filter((q) => q.limit_rpd !== null || q.limit_tpd !== null).length,
          }
        : null,
      modelExpiryDays: modelExpiryWarnDays(),
      recipients: alertRecipients(),
      mailReady: mailConfigured(),
      dashboardUrl: dashboardUrl(),
      gatewayUrl: gatewayUrl(),
      installDir: installDir(),
      passwordLogin: passwordEnabled(),
      googleLogin: googleEnabled(),
      footer: footerCredit(),
      spikeDefaults: { multiplier: SPIKE_DEFAULT_MULTIPLIER, minUsd: SPIKE_DEFAULT_MIN_USD },
    },
    process.env
  );
  const internal = groups.find((g) => g.id === "internal");

  return (
    <>
      <PageHead title="設定" desc="所有設定現在的值，以及要去哪裡改。" help="settings" />
      <div className="setpage-note">
        <Notice title="標著「安裝時設定」的項目，不能在畫面上改">
          {isLocalMode() ? "打開放這個專案的資料夾裡的 .env 檔" : "到安裝這套軟體的主機，打開安裝資料夾裡的 .env 檔"}
          ，改該項目列出的那一行，存檔後重建儀表板才會生效。
          一步一步的做法看<Link href="/manual#env">說明頁的「安裝時設定怎麼改」</Link>。
        </Notice>
      </div>
      {groups
        .filter((g) => g !== internal)
        .map((g) => (
          <section key={g.id} className="setpage-group" aria-labelledby={`setpage-${g.id}`}>
            <div className="panel">
              <h2 id={`setpage-${g.id}`}>{g.title}</h2>
              <Rows group={g} />
            </div>
          </section>
        ))}
      {internal ? (
        <div className="setpage-group">
          <Disclosure title={internal.title}>
            <Rows group={internal} />
          </Disclosure>
        </div>
      ) : null}
    </>
  );
}

function Rows({ group }: { group: SettingGroup }) {
  return (
    <ul className="setpage-list">
      {group.items.map((item) => (
        <Row key={item.name} item={item} />
      ))}
    </ul>
  );
}

function Row({ item }: { item: SettingItem }) {
  return (
    <li className="setpage-row">
      <div>
        <span className="setpage-name">{item.name}</span>
        <span className="setpage-desc">{item.desc}</span>
      </div>
      {item.list ? (
        <ul className="setpage-value setpage-values" aria-label={item.value}>
          {item.list.map((v, i) => (
            <li key={i}>{v}</li>
          ))}
        </ul>
      ) : (
        <div className={`setpage-value is-${item.state}`}>{item.value}</div>
      )}
      <div className="setpage-where">
        {item.link ? (
          <ButtonLink size="sm" href={item.link.href} aria-label={`${item.link.label}：${item.name}`}>
            {item.link.label}
          </ButtonLink>
        ) : null}
        {item.env ? (
          <div className="setpage-install">
            安裝時設定
            {item.env.map((name) => (
              <code key={name}>{name}</code>
            ))}
          </div>
        ) : null}
      </div>
    </li>
  );
}
