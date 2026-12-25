import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { getPool } from "@/lib/db";
import { listAllRepos } from "@/lib/board-write";
import { planSettingsWrite } from "@/lib/board-settings";

export const dynamic = "force-dynamic";

/** 三個設定鍵都存 JSON 陣列字串，與 App Hub 的 KV 同形狀，讀寫端不必轉換。 */
const KEYS = {
  tracked: "board_tracked",
  categories: "board_categories",
  apps: "board_apps",
} as const;

async function readList(key: string): Promise<string[]> {
  const client = getPool();
  const { rows } = await client.query(`SELECT value FROM costscale.settings WHERE key = $1`, [key]);
  if (!rows[0]) return [];
  try {
    const v = JSON.parse(rows[0].value);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/** GET：設定頁需要的全部資料，含可勾選的 repo 清單。 */
export async function GET() {
  const guard = await requireSession();
  if (guard) return guard;

  let lists: string[][];
  try {
    lists = await Promise.all([readList(KEYS.tracked), readList(KEYS.categories), readList(KEYS.apps)]);
  } catch (err) {
    console.error("讀取看板設定失敗", err);
    return NextResponse.json({ error: "讀取設定失敗：資料庫暫時連不上，請稍後再試。" }, { status: 500 });
  }
  const [tracked, categories, apps] = lists;

  // repo 清單要打 GitHub，慢且可能沒設 token——失敗時回空陣列，
  // 設定頁的其他兩區照樣可用，不要因為一區壞掉整頁開不了。
  let repos: { full: string; name: string; tracked: boolean }[] = [];
  let reposError: string | null = null;
  try {
    repos = await listAllRepos();
    if (!repos.length) {
      reposError = "沒有取得任何 GitHub 專案。請確認安裝資料夾的 .env 有填 GITHUB_TOKEN，而且這把權杖讀得到你的專案。";
    }
  } catch (err) {
    reposError = err instanceof Error ? err.message : "取得 repo 清單失敗";
  }

  return NextResponse.json({ tracked, categories, apps, repos, reposError });
}

/** PUT：整組覆寫。只送有帶的欄位，沒帶的不動。 */
export async function PUT(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "送來的資料格式不對" }, { status: 400 });
  }

  const plan = planSettingsWrite(body, KEYS);
  if (!plan.rows) return NextResponse.json({ error: plan.error }, { status: 400 });

  if (plan.rows.length) {
    // 一道 INSERT 寫完所有欄位：要嘛全部成功，要嘛全部不動。
    const values = plan.rows.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2})`).join(", ");
    try {
      await getPool().query(
        `INSERT INTO costscale.settings (key, value) VALUES ${values}
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        plan.rows.flatMap((r) => [r.key, r.value])
      );
    } catch (err) {
      console.error("儲存看板設定失敗", err);
      return NextResponse.json({ error: "儲存失敗：資料庫暫時連不上或寫入出錯，請稍後再試。" }, { status: 500 });
    }
  }

  return NextResponse.json({ ok: true, saved: plan.rows.map((r) => r.field) });
}
