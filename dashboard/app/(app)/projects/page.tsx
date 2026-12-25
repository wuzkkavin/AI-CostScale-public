import { getBoardData, getFxRate, getSpendByProject } from "@/lib/db";
import { githubTokens } from "@/lib/board-write";
import { anyLoadFailed, isLoadFailed } from "@/lib/load-state";
import { resolveRange } from "@/lib/range";
import { readSettings } from "@/lib/todo-data";
import BoardClient from "./BoardClient";

export const metadata = { title: "專案看板 · AI CostScale" };
export const dynamic = "force-dynamic";

type Spend = { gateway: number; billingGross: number | null; billingNet: number | null };
const addNullable = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/** 設定裡的清單是 JSON 陣列字串；內容壞掉就當成空的，整頁還是要開得起來。 */
function parseList(v: string | undefined): string[] {
  if (!v) return [];
  try {
    const a = JSON.parse(v);
    return Array.isArray(a) ? a.map(String) : [];
  } catch {
    return [];
  }
}

/** 專案看板。只讀資料庫，不直接連 GitHub；卡片上的花費跟著頁首的日期走。 */
export default async function ProjectsPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string; from?: string; to?: string }>;
}) {
  const range = resolveRange(await searchParams);
  const fx = await getFxRate();
  const [board, spend, settings] = await Promise.all([
    getBoardData(),
    getSpendByProject(new Date(range.from), new Date(range.to), fx.rate),
    readSettings(),
  ]);

  // 花費用專案名稱對應，不是資料夾名。閘道與 GCP 有一部分重疊，分開帶、不相加。
  const spendOf = new Map<string, Spend>();
  for (const s of spend) {
    if (!s.boardProjectName) continue;
    const prev = spendOf.get(s.boardProjectName);
    spendOf.set(s.boardProjectName, {
      gateway: (prev?.gateway ?? 0) + s.gatewayTwd,
      billingGross: addNullable(prev?.billingGross ?? null, s.billingGrossTwd),
      billingNet: addNullable(prev?.billingNet ?? null, s.billingNetTwd),
    });
  }

  return (
    <BoardClient
      projects={board.projects.map((p) => {
        const s = spendOf.get(p.name);
        return {
          ...p,
          spendGatewayTwd: s ? s.gateway : null,
          spendBillingGrossTwd: s ? s.billingGross : null,
          spendBillingNetTwd: s ? s.billingNet : null,
        };
      })}
      failed={isLoadFailed(board)}
      spendFailed={anyLoadFailed(spend, fx)}
      githubSyncedAt={board.githubSyncedAt ? board.githubSyncedAt.toISOString() : null}
      githubRepoCount={board.githubRepoCount}
      hasGithubToken={githubTokens().length > 0}
      categoryOptions={parseList(settings.board_categories)}
      appOptions={parseList(settings.board_apps)}
      listsFailed={isLoadFailed(settings)}
      periodLabel={range.label}
    />
  );
}
