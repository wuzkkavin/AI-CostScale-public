/** 軟體與金鑰：基本資料、可用的訂閱與模型、每月硬上限。 */
import type { PoolClient } from "pg";
import { ISSUE_ID_FIELD, ISSUE_SETTLE_MS, issueAgeMs, type KeyFacts } from "@/lib/abandoned-key";
import { markLoadFailed } from "@/lib/load-state";
import { perRequest } from "@/lib/request-cache";
import { APP_VKEYS_SQL, getPool } from "./core";
import { KeyLockBusyError, withKeyNameLock } from "./key-lock";

export type AppRow = {
  id: number;
  name: string;
  description: string | null;
  vkey_id: string | null;
  status: string;
  created_at: string;
  /**
   * 換過的舊金鑰。歸戶一定要連它一起比對——
   * 只比 `vkey_id` 的話，換過鑰的軟體會整批掉進「未歸戶」。
   * 2026-08-30 補進這支查詢：`getSpendByProject` 與 `getUnattributedUsage`
   * 8/26 就修好了，**但總覽的軟體費用排行沒有一起改**，
   * 於是有個軟體換鑰之後，它八月的 86 筆、US$0.7563 全部被算進
   * 排行最後那列「開發測試」，而它本來應該是第一名。
   */
  retired_vkey_ids: string[];
};

export const listApps = perRequest(async (): Promise<AppRow[]> => {
  try {
    const client = getPool();
    const result = await client.query<AppRow>(
      `SELECT id, name, description, vkey_id, status, created_at,
              COALESCE(retired_vkey_ids, '{}') AS retired_vkey_ids
       FROM costscale.apps
       ORDER BY created_at DESC`
    );
    return result.rows;
  } catch (err) {
    console.warn("[db] listApps failed, degrading to empty list:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
});

/**
 * 確定沒有寫進資料庫的原因。busy＝等不到鎖；expired＝這把金鑰發出來太久，不准再寫
 * （原因見 lib/abandoned-key.ts 的 ISSUE_SETTLE_MS）。
 */
export type NotSaved = "busy" | "expired";

/** 換金鑰時要照搬到新金鑰的設定，整理成可以直接比對的文字。key 是 null＝閘道上沒有那把金鑰。 */
export type KeySettings = { app: string; key: string | null };

/**
 * 讀出換金鑰要照搬的設定：上限、訂閱額度、直通，以及金鑰上的可用模型。
 * vkey 不給就看資料庫現在指著的那一把。沒有這個軟體回 null，讀不到會丟錯。
 */
export async function readKeySettings(
  client: Pick<PoolClient, "query">,
  id: number,
  vkey?: string
): Promise<KeySettings | null> {
  const { rows } = await client.query(
    `SELECT a.hard_limit_usd::text AS hard_limit, a.vertex_passthrough,
            ARRAY(SELECT s.sub_model::text FROM costscale.app_subscriptions s WHERE s.app_id = a.id) AS subs,
            t.token, t.models, t.aliases, t.max_budget, t.budget_duration
       FROM costscale.apps a
       LEFT JOIN "LiteLLM_VerificationToken" t ON t.token = COALESCE($2::text, a.vkey_id)
      WHERE a.id = $1`,
    [id, vkey ?? null]
  );
  const r = rows[0];
  if (!r) return null;
  const sorted = (list: string[] | null | undefined) => [...new Set(list ?? [])].sort();
  return {
    app: JSON.stringify([r.hard_limit, r.vertex_passthrough, sorted(r.subs)]),
    key: r.token
      ? JSON.stringify([
          sorted(r.models),
          sorted(Object.entries(asObject(r.aliases)).map((e) => JSON.stringify(e))),
          r.max_budget,
          r.budget_duration,
        ])
      : null,
  };
}

/** 換金鑰途中設定被改過。丟出去讓交易取消。 */
class SettingsChanged extends Error {}

/** 要在拿到鎖之後才問：等鎖的時間也算。交易裡的 now() 是開始等鎖之前的時間，不能用。 */
async function issuedTooLongAgo(client: PoolClient, issuedAt: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 AS too_old WHERE clock_timestamp() >= $1::timestamptz + $2::float8 * interval '1 millisecond'`,
    [issuedAt, ISSUE_SETTLE_MS]
  );
  return rows.length > 0;
}

/** null＝失敗，斷線的話不確定有沒有寫進去。issuedAt 是金鑰的簽發時間（issueKey 回傳的）。 */
export async function createApp(input: {
  name: string;
  description?: string | null;
  vkeyId: string;
  issuedAt: string;
}): Promise<AppRow | NotSaved | null> {
  try {
    return await withKeyNameLock(input.name, async (client) => {
      if (await issuedTooLongAgo(client, input.issuedAt)) return "expired";
      const { rows } = await client.query<AppRow>(
        `INSERT INTO costscale.apps (name, description, vkey_id, status)
         VALUES ($1, $2, $3, 'active')
         RETURNING id, name, description, vkey_id, status, created_at`,
        [input.name, input.description ?? null, input.vkeyId]
      );
      return rows[0] ?? null;
    });
  } catch (err) {
    console.warn("[db] createApp failed:", err instanceof Error ? err.message : err);
    return err instanceof KeyLockBusyError ? "busy" : null;
  }
}

/**
 * 改名稱或狀態。只給 lib/update-app.ts 在名稱鎖裡用，失敗會丟錯，讓整個交易取消。
 * null＝這段期間被另一次操作改掉了（名稱不同，或已經封存卻要改回啟用），什麼都沒有寫。
 */
export async function patchApp(
  client: PoolClient,
  id: number,
  lockedName: string,
  patch: { name?: string; status?: string }
): Promise<AppRow | null> {
  const { rows } = await client.query<AppRow>(
    `UPDATE costscale.apps
        SET name = COALESCE($3::text, name), status = COALESCE($4::text, status)
      WHERE id = $1 AND name = $2 AND (status = 'active' OR $4::text IS DISTINCT FROM 'active')
      RETURNING id, name, description, vkey_id, status, created_at,
                COALESCE(retired_vkey_ids, '{}') AS retired_vkey_ids`,
    [id, lockedName, patch.name ?? null, patch.status ?? null]
  );
  return rows[0] ?? null;
}

/**
 * 一個軟體名下、閘道上還有效的金鑰：現行的、以前沒撤掉的，以及發了卻沒有存進資料庫的
 * （靠簽發時寫進 metadata 的軟體名稱認出來，別的軟體在用的不算）。
 * issuing＝剛發出來還沒存進資料庫，另一次操作可能正在處理。讀不到會丟錯，不可以當成沒有。
 */
export async function findAppLiveKeys(
  client: PoolClient,
  app: Pick<AppRow, "id" | "vkey_id" | "retired_vkey_ids">,
  name: string
): Promise<{ token: string; issuing: boolean }[]> {
  const owned = [app.vkey_id, ...(app.retired_vkey_ids ?? [])].filter((t): t is string => !!t);
  const { rows } = await client.query<{ token: string; metadata: unknown; db_now: Date }>(
    `SELECT t.token, t.metadata, clock_timestamp() AS db_now
       FROM "LiteLLM_VerificationToken" t
      WHERE t.token = ANY($1)
         OR (t.metadata->>'app' = $2
             AND NOT EXISTS (SELECT 1 FROM costscale.apps a WHERE a.id <> $3 AND t.token = ANY(${APP_VKEYS_SQL})))`,
    [owned, name, app.id]
  );
  return rows.map((r) => ({
    token: r.token,
    issuing: !owned.includes(r.token) && issueAgeMs(asObject(r.metadata), new Date(r.db_now).getTime()) < ISSUE_SETTLE_MS,
  }));
}

/**
 * 換金鑰：新的寫進 vkey_id，舊的推進 retired_vkey_ids。
 *
 * 兩件事必須在同一句 SQL 裡完成。分兩次寫的話，中間掛掉會變成
 * 「新金鑰生效但舊金鑰沒被記下」——那個軟體過去的花費就永久對不回來了。
 *
 * 舊金鑰為 null（本來就沒有金鑰的軟體）時只寫新的，不要往陣列塞 null。
 *
 * 只有資料庫仍然指著 oldVkey（含 null）、名稱沒變、而且沒有被封存時才寫。
 * app 是 null、failed 是假＝這段期間被另一次操作改掉了，什麼都沒有寫。
 * 有 notSaved 時也是確定沒有寫。issuedAt 是新金鑰的簽發時間（issueKey 回傳的）。
 * copied 是一開始讀到、已經照搬到新金鑰上的設定；存的時候不一樣了就不寫（notSaved 是 changed），
 * 不然剛改好的上限或可用模型會跟著舊金鑰一起不見。
 */
export async function retireAppVkey(
  id: number,
  name: string,
  oldVkey: string | null,
  newVkey: string,
  issuedAt: string,
  copied: KeySettings
): Promise<AppLookup<AppRow> & { notSaved?: NotSaved | "changed" }> {
  try {
    return await withKeyNameLock(name, async (client) => {
      if (await issuedTooLongAgo(client, issuedAt)) return { app: null, failed: false, notSaved: "expired" as const };
      const { rows } = await client.query<AppRow>(
        `UPDATE costscale.apps
            SET vkey_id = $2,
                retired_vkey_ids = CASE
                  WHEN $3::text IS NULL OR $3 = '' THEN retired_vkey_ids
                  WHEN $3 = ANY(retired_vkey_ids) THEN retired_vkey_ids
                  ELSE array_append(retired_vkey_ids, $3::text)
                END
          WHERE id = $1 AND name = $4 AND status = 'active' AND vkey_id IS NOT DISTINCT FROM $3::text
          RETURNING id, name, description, vkey_id, status, created_at,
                    COALESCE(retired_vkey_ids, '{}') AS retired_vkey_ids`,
        [id, newVkey, oldVkey, name]
      );
      if (rows[0]) {
        const now = await readKeySettings(client, id, oldVkey ?? "");
        // 舊金鑰已經不在的話，它的設定不會再變，只比資料庫這邊
        if (now?.app !== copied.app || (now.key !== null && now.key !== copied.key)) throw new SettingsChanged();
      }
      return { app: rows[0] ?? null, failed: false };
    });
  } catch (err) {
    if (err instanceof SettingsChanged) return { app: null, failed: false, notSaved: "changed" };
    console.warn("[db] retireAppVkey failed:", err instanceof Error ? err.message : err);
    return err instanceof KeyLockBusyError
      ? { app: null, failed: false, notSaved: "busy" }
      : markLoadFailed({ app: null, failed: true });
  }
}

/**
 * 取消剛才寫進去的新金鑰：改回指著舊金鑰（本來沒有就改回沒有）。
 * 資料庫已經不是指著 newVkey，或軟體已經封存時不動。回傳有沒有改成。
 */
export async function undoRetireAppVkey(
  id: number,
  name: string,
  oldVkey: string | null,
  newVkey: string
): Promise<boolean> {
  try {
    const { rows } = await withKeyNameLock(name, (client) =>
      client.query(
        `UPDATE costscale.apps
            SET vkey_id = $3::text, retired_vkey_ids = array_remove(retired_vkey_ids, $3::text)
          WHERE id = $1 AND vkey_id = $2 AND status = 'active'
          RETURNING id`,
        [id, newVkey, oldVkey]
      )
    );
    return rows.length > 0;
  } catch (err) {
    console.warn("[db] undoRetireAppVkey failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

/** 單一軟體的查詢結果。failed 為真代表讀不到，與「沒有這個軟體」（app 為 null）是兩回事。 */
export type AppLookup<T> = { app: T | null; failed: boolean };

export async function findAppById(id: number): Promise<AppLookup<AppRow>> {
  try {
    const client = getPool();
    const result = await client.query<AppRow>(
      `SELECT id, name, description, vkey_id, status, created_at FROM costscale.apps WHERE id = $1`,
      [id]
    );
    return { app: result.rows[0] ?? null, failed: false };
  } catch (err) {
    console.warn("[db] findAppById failed:", err instanceof Error ? err.message : err);
    return markLoadFailed({ app: null, failed: true });
  }
}

// ── Phase 3：軟體可用的訂閱 ──────────────────────────────────────

/**
 * 非訂閱模型的萬用比對組合。
 *
 * LiteLLM 的金鑰白名單只有「允許清單」沒有「拒絕清單」，所以要擋訂閱模型，
 * 就得把「其餘全部」明確列出來。用萬用比對而不是逐一列舉，是為了避免
 * 日後閘道新增模型時，沒有重新同步的軟體突然打不通。
 *
 * 2026-08-21 實測這組涵蓋所有既有模型且不會誤中 sub-*：
 *   gemini-3.1-flash-lite、gemini-flash-free、groq-large、openrouter-auto 全放行
 *   sub-claude、sub-gemini、sub-imagegen 擋下
 *
 * 註：`["*"]` 會連 sub-* 一起放行，不可使用。
 */
/**
 * 取不到閘道部署清單時的退路。
 *
 * 2026-08-26 之前這是唯一的來源（全部是萬用樣式）。現在正常情況下
 * 會改用 listGatewayModelNames() 拿實際部署名；只有閘道連不上時才回退到這裡。
 * 退回樣式而不是空陣列是刻意的：空陣列會被 LiteLLM 當成「什麼都不准打」，
 * 一次同步失敗就會讓所有軟體斷線。
 */
export const NON_SUB_MODEL_PATTERNS = [
  "gemini-*",
  "groq-*",
  "openrouter*",
  // 這兩個的部署 2026-08-24 起在 litellm-config.yaml 裡是註解掉的（金鑰無效），
  // 打過去會拿到 400 no healthy deployments。名字留著是刻意的：
  // 之後填了真金鑰、把設定檔的註解拿掉，既有金鑰不必重發就能用。
  "claude-sonnet-paid",
  "gpt-paid",
];

/**
 * Vertex 直通用的萬用樣式。只加給 `vertex_passthrough = true` 的軟體。
 *
 * 直通的模型名是 Google 型錄那一整套，列不完，只能維持萬用。
 * 代價是那個軟體的 /v1/models 會多出上百筆展開的 Vertex 型錄，
 * 所以不需要直通的軟體不要加。
 */
export const VERTEX_PASSTHROUGH_PATTERN = "vertex_ai/*";

/** 一把虛擬金鑰目前的模型設定。直接讀 LiteLLM 自己的資料表，那是唯一的真相。 */
export type KeyModelSetting = {
  /** 允許使用的模型（含訂閱通道與別名本身）。 */
  models: string[];
  /** 這把金鑰專屬的模型對應，例如 { default: "gemini-smart" }。 */
  aliases: Record<string, string>;
};

/**
 * 一次讀多把金鑰的模型設定（2026-09-21）。
 *
 * 為什麼不逐把打 /key/info：軟體一多就是 N 次往返，而這些資料本來就在
 * 同一個資料庫裡，一次查完即可。查不到就回空的，讓畫面顯示「讀不到」，
 * 不要讓整頁掛掉。
 */
export async function getKeyModelSettings(
  vkeyIds: string[]
): Promise<Record<string, KeyModelSetting>> {
  const ids = vkeyIds.filter(Boolean);
  if (ids.length === 0) return {};
  try {
    const client = getPool();
    const { rows } = await client.query<{ token: string; models: string[] | null; aliases: unknown }>(
      `SELECT token, models, aliases FROM "LiteLLM_VerificationToken" WHERE token = ANY($1)`,
      [ids]
    );
    const out: Record<string, KeyModelSetting> = {};
    for (const r of rows) {
      const aliases =
        r.aliases && typeof r.aliases === "object" && !Array.isArray(r.aliases)
          ? (r.aliases as Record<string, string>)
          : {};
      out[r.token] = { models: r.models ?? [], aliases };
    }
    return out;
  } catch (err) {
    console.warn("[db] getKeyModelSettings failed:", err instanceof Error ? err.message : err);
    return markLoadFailed({});
  }
}

/** 閘道上一把金鑰目前實際的設定。 */
export type GatewayKey = KeyModelSetting & {
  token: string;
  alias: string | null;
  maxBudgetUsd: number | null;
  budgetDuration: string | null;
  issueId: string | null;
};

const asObject = (v: unknown): Record<string, unknown> => {
  let value = v;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
};

/**
 * 依雜湊、名稱或一次性識別碼找閘道上的金鑰。failed 為真代表讀不到，不是沒有。
 * 直接讀閘道的資料表而不打 /key/info：閘道逾時的時候也查得到實況。
 */
export async function findGatewayKeys(
  by: { token: string } | { alias: string } | { issueId: string }
): Promise<{ keys: GatewayKey[]; failed: boolean }> {
  const [where, value] =
    "token" in by
      ? ["token = $1", by.token]
      : "alias" in by
        ? ["key_alias = $1", by.alias]
        : ["position($1 in metadata::text) > 0", by.issueId];
  try {
    const { rows } = await getPool().query(
      `SELECT token, key_alias, models, aliases, max_budget, budget_duration, metadata
         FROM "LiteLLM_VerificationToken" WHERE ${where}`,
      [value]
    );
    const keys = rows.map((r): GatewayKey => {
      const issueId = asObject(r.metadata)[ISSUE_ID_FIELD];
      return {
        token: r.token,
        alias: r.key_alias ?? null,
        models: r.models ?? [],
        aliases: asObject(r.aliases) as Record<string, string>,
        maxBudgetUsd: r.max_budget == null ? null : Number(r.max_budget),
        budgetDuration: r.budget_duration ?? null,
        issueId: typeof issueId === "string" ? issueId : null,
      };
    });
    // 識別碼要在指定的欄位上完全相同才算，不能只是內容裡剛好出現。
    return { keys: "issueId" in by ? keys.filter((k) => k.issueId === by.issueId) : keys, failed: false };
  } catch (err) {
    console.warn("[db] findGatewayKeys failed:", err instanceof Error ? err.message : err);
    return markLoadFailed({ keys: [], failed: true });
  }
}

/** 資料庫現在的時間（ISO 字串）。讀不到回 null。 */
export async function readDbTime(): Promise<string | null> {
  try {
    const { rows } = await getPool().query<{ db_now: Date }>(`SELECT now() AS db_now`);
    return rows[0] ? new Date(rows[0].db_now).toISOString() : null;
  } catch (err) {
    console.warn("[db] readDbTime failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * 讀出 lib/abandoned-key.ts 判斷要用的事實。讀不到回 null，不可以當成沒有。
 * 用握著名稱鎖的那條連線讀：讀得到就代表鎖還在。
 */
export async function readKeyFacts(client: Pick<PoolClient, "query">, tokens: string[]): Promise<KeyFacts[] | null> {
  try {
    const { rows } = await client.query(
      `SELECT t.token, t.metadata, t.spend, clock_timestamp() AS db_now,
              t.last_active IS NOT NULL AS active,
              EXISTS (SELECT 1 FROM "LiteLLM_SpendLogs" s WHERE s.api_key = t.token) AS has_logs,
              EXISTS (SELECT 1 FROM costscale.apps a WHERE t.token = ANY(${APP_VKEYS_SQL})) AS owned
         FROM "LiteLLM_VerificationToken" t
        WHERE t.token = ANY($1)`,
      [tokens]
    );
    return rows.map((r) => ({
      token: r.token,
      metadata: asObject(r.metadata),
      spend: Number(r.spend),
      active: r.active,
      hasLogs: r.has_logs,
      owned: r.owned,
      dbNow: new Date(r.db_now).getTime(),
    }));
  } catch (err) {
    console.warn("[db] readKeyFacts failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export type AppSubRow = {
  id: number;
  name: string;
  vkey_id: string | null;
  sub_note: string | null;
  review_at: string | null;
  acl_synced_at: Date | null;
  acl_error: string | null;
  /** 允許使用的訂閱模型，例如 ["sub-claude", "sub-codex"]。 */
  subs: string[];
  /**
   * 是否需要 Vertex 直通。true 才會在白名單裡保留 `vertex_ai/*`。
   * 代價是該軟體的 /v1/models 會多出上百筆展開的 Vertex 型錄，
   * 所以不需要直通的軟體不要開（2026-08-26）。
   */
  vertex_passthrough: boolean;
  /** App Hub 看板上的專案名（資料夾名）。與 name 是兩套命名，必須明填。 */
  board_project_name: string | null;
  /** GCP 帳單 labels 的 client_id 值，可多個——專案改過名時舊標籤仍留在歷史帳單裡。 */
  billing_client_ids: string[] | null;
};

/**
 * 「訂閱橋接」面板的資料源。**只回 active 的軟體**（2026-08-29 加的過濾）。
 *
 * 封存過的軟體金鑰已經撤銷，給它勾訂閱不會有任何作用，卻會出現在面板上
 * 讓人以為設定得動。更實際的問題在「重新同步白名單」：那支路由拿這份清單
 * 逐一打 /key/update，而封存軟體的 token 在閘道上早就不存在，
 * 每一個都會回 404 被算成同步失敗——**封存的軟體累積得越多，
 * 那顆按鈕就越常回報一串假的失敗**，久了就沒人會認真看它的結果。
 */
export async function listAppSubscriptions(): Promise<AppSubRow[]> {
  try {
    const client = getPool();
    const { rows } = await client.query(
      `SELECT a.id, a.name, a.vkey_id, a.sub_note,
              to_char(a.review_at, 'YYYY-MM-DD') AS review_at,
              a.acl_synced_at, a.acl_error, a.vertex_passthrough,
              a.board_project_name, a.billing_client_ids,
              COALESCE(
                ARRAY_AGG(s.sub_model ORDER BY s.sub_model)
                  FILTER (WHERE s.sub_model IS NOT NULL),
                '{}'
              ) AS subs
         FROM costscale.apps a
         LEFT JOIN costscale.app_subscriptions s ON s.app_id = a.id
        WHERE a.status = 'active'
        GROUP BY a.id
        ORDER BY a.id`
    );
    return rows as AppSubRow[];
  } catch (err) {
    console.warn("[db] listAppSubscriptions failed:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
}

/** 整組取代某個軟體的訂閱允許清單。 */
export async function setAppSubscriptions(appId: number, subs: string[]): Promise<boolean> {
  const conn = await getPool()
    .connect()
    .catch((err) => {
      console.warn("[db] setAppSubscriptions failed:", err instanceof Error ? err.message : err);
      return null;
    });
  if (!conn) return false;
  try {
    await conn.query("BEGIN");
    await conn.query(`DELETE FROM costscale.app_subscriptions WHERE app_id = $1`, [appId]);
    for (const s of subs) {
      await conn.query(
        `INSERT INTO costscale.app_subscriptions (app_id, sub_model) VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [appId, s]
      );
    }
    // 設定一改，先前的同步就過期了。清掉時間戳讓介面顯示「待同步」，
    // 不要讓使用者以為改完就生效了。
    await conn.query(
      `UPDATE costscale.apps SET acl_synced_at = NULL, acl_error = NULL WHERE id = $1`,
      [appId]
    );
    await conn.query("COMMIT");
    return true;
  } catch (err) {
    await conn.query("ROLLBACK").catch(() => {});
    console.warn("[db] setAppSubscriptions failed:", err instanceof Error ? err.message : err);
    return false;
  } finally {
    conn.release();
  }
}

export async function patchAppMeta(
  appId: number,
  patch: {
    note?: string | null;
    reviewAt?: string | null;
    boardProjectName?: string | null;
    billingClientIds?: string[] | null;
  }
): Promise<boolean> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (patch.note !== undefined) {
    vals.push(patch.note);
    sets.push(`sub_note = $${vals.length}`);
  }
  if (patch.reviewAt !== undefined) {
    vals.push(patch.reviewAt);
    sets.push(`review_at = $${vals.length}::date`);
  }
  if (patch.boardProjectName !== undefined) {
    vals.push(patch.boardProjectName);
    sets.push(`board_project_name = $${vals.length}`);
  }
  if (patch.billingClientIds !== undefined) {
    vals.push(patch.billingClientIds);
    sets.push(`billing_client_ids = $${vals.length}::text[]`);
  }
  if (!sets.length) return false;
  vals.push(appId);
  try {
    const client = getPool();
    await client.query(
      `UPDATE costscale.apps SET ${sets.join(", ")} WHERE id = $${vals.length}`,
      vals
    );
    return true;
  } catch (err) {
    console.warn("[db] patchAppMeta failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

export async function markAclSynced(appId: number, error?: string): Promise<void> {
  try {
    const client = getPool();
    await client.query(
      `UPDATE costscale.apps
          SET acl_synced_at = CASE WHEN $2::text IS NULL THEN now() ELSE acl_synced_at END,
              acl_error = $2
        WHERE id = $1`,
      [appId, error ?? null]
    );
  } catch (err) {
    console.warn("[db] markAclSynced failed:", err instanceof Error ? err.message : err);
  }
}

// ── 軟體的每月硬上限（2026-09-10）────────────────────────────────────
//
// 真正擋請求的是 LiteLLM（虛擬金鑰的 max_budget），這裡只負責
// 「使用者設了多少」與「閘道那邊現在是什麼狀態」。
// 閘道的金鑰表跟這個儀表板在同一個資料庫，直接 join，不另外打 API。

export type AppLimit = {
  appId: number;
  /** 使用者設的每月上限，美元。null＝不設限。 */
  hardLimitUsd: number | null;
  /** 閘道上這把金鑰現在的計數——LiteLLM 拿**這個**跟 max_budget 比。 */
  keySpendUsd: number | null;
  /** 閘道上實際生效的上限。應該等於 hardLimitUsd，不等就是沒套上。 */
  keyMaxBudgetUsd: number | null;
  /** 下一次歸零時間。 */
  budgetResetAt: string | null;
};

export async function listAppLimits(): Promise<AppLimit[]> {
  try {
    const client = getPool();
    const result = await client.query(
      // budget_reset_at 是不帶時區的 timestamp、內容是 UTC。在 SQL 裡先轉成 timestamptz，
      // 不讓 node 用容器時區去猜——賣給別人時容器不一定是 UTC。
      `SELECT a.id, a.hard_limit_usd, t.spend, t.max_budget,
              (t.budget_reset_at AT TIME ZONE 'UTC') AS budget_reset_at
         FROM costscale.apps a
         LEFT JOIN "LiteLLM_VerificationToken" t ON t.token = a.vkey_id
        WHERE a.status = 'active'`
    );
    return result.rows.map((r) => ({
      appId: Number(r.id),
      hardLimitUsd: r.hard_limit_usd == null ? null : Number(r.hard_limit_usd),
      keySpendUsd: r.spend == null ? null : Number(r.spend),
      keyMaxBudgetUsd: r.max_budget == null ? null : Number(r.max_budget),
      budgetResetAt: r.budget_reset_at ? new Date(r.budget_reset_at).toISOString() : null,
    }));
  } catch (err) {
    console.warn("[db] listAppLimits failed:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
}

/** 一個使用中軟體的設定，與它的金鑰在閘道上的實況。key 是 null＝閘道上沒有這把金鑰。 */
export type AppKeyState = {
  appId: number;
  name: string;
  hardLimitUsd: number | null;
  subs: string[];
  key: { models: string[]; maxBudgetUsd: number | null } | null;
};

/** 給 lib/apps-view.ts 的 keyGaps 比對用。沒有金鑰的軟體不列。 */
export const listAppKeyStates = perRequest(async (): Promise<AppKeyState[]> => {
  try {
    const { rows } = await getPool().query(
      `SELECT a.id, a.name, a.hard_limit_usd,
              ARRAY(SELECT s.sub_model::text FROM costscale.app_subscriptions s WHERE s.app_id = a.id) AS subs,
              t.token, t.models, t.max_budget
         FROM costscale.apps a
         LEFT JOIN "LiteLLM_VerificationToken" t ON t.token = a.vkey_id
        WHERE a.status = 'active' AND a.vkey_id IS NOT NULL
        ORDER BY a.id`
    );
    return rows.map((r) => ({
      appId: Number(r.id),
      name: String(r.name),
      hardLimitUsd: r.hard_limit_usd == null ? null : Number(r.hard_limit_usd),
      subs: r.subs ?? [],
      key: r.token ? { models: r.models ?? [], maxBudgetUsd: r.max_budget == null ? null : Number(r.max_budget) } : null,
    }));
  } catch (err) {
    console.warn("[db] listAppKeyStates failed:", err instanceof Error ? err.message : err);
    return markLoadFailed([]);
  }
});

export type AppForLimit = {
  id: number;
  name: string;
  status: string;
  vkey_id: string | null;
  retired_vkey_ids: string[];
  hard_limit_usd: number | null;
};

export async function findAppForLimit(appId: number): Promise<AppLookup<AppForLimit>> {
  try {
    const client = getPool();
    const result = await client.query(
      `SELECT id, name, status, vkey_id, COALESCE(retired_vkey_ids, '{}') AS retired_vkey_ids, hard_limit_usd
         FROM costscale.apps WHERE id = $1`,
      [appId]
    );
    const r = result.rows[0];
    if (!r) return { app: null, failed: false };
    const app: AppForLimit = {
      id: Number(r.id),
      name: String(r.name),
      status: String(r.status),
      vkey_id: r.vkey_id ?? null,
      retired_vkey_ids: r.retired_vkey_ids ?? [],
      hard_limit_usd: r.hard_limit_usd == null ? null : Number(r.hard_limit_usd),
    };
    return { app, failed: false };
  } catch (err) {
    console.warn("[db] findAppForLimit failed:", err instanceof Error ? err.message : err);
    return markLoadFailed({ app: null, failed: true });
  }
}

export async function setAppHardLimitUsd(appId: number, usd: number | null): Promise<boolean> {
  try {
    const client = getPool();
    const { rowCount } = await client.query(
      `UPDATE costscale.apps SET hard_limit_usd = $2 WHERE id = $1`,
      [appId, usd]
    );
    return (rowCount ?? 0) > 0;
  } catch (err) {
    console.warn("[db] setAppHardLimitUsd failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

/** 閘道算出來的下一次歸零時間。讀不到回 null，呼叫方要當成錯誤處理。 */
export async function getKeyBudgetResetAt(vkey: string): Promise<Date | null> {
  try {
    const client = getPool();
    const result = await client.query(
      `SELECT (budget_reset_at AT TIME ZONE 'UTC') AS budget_reset_at
         FROM "LiteLLM_VerificationToken" WHERE token = $1`,
      [vkey]
    );
    const v = result.rows[0]?.budget_reset_at;
    return v ? new Date(v) : null;
  } catch (err) {
    console.warn("[db] getKeyBudgetResetAt failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * 一組金鑰從某個時間點起經閘道花了多少（美元）。
 * 要連舊金鑰一起算：月中換過鑰的軟體，本月花費有一部分記在舊金鑰上。
 * 查詢失敗回 null——**不能回 0**，0 會被當成「本期沒花錢」寫進閘道的計數。
 */
export async function spendOfKeysSince(vkeys: string[], since: Date): Promise<number | null> {
  if (vkeys.length === 0) return 0;
  try {
    const client = getPool();
    const result = await client.query(
      `SELECT COALESCE(SUM("spend"), 0)::float8 AS s
         FROM "LiteLLM_SpendLogs"
        WHERE "api_key" = ANY($1)
          AND "startTime" >= ($2::timestamptz AT TIME ZONE 'UTC')`,
      [vkeys, since.toISOString()]
    );
    return Number(result.rows[0]?.s ?? 0);
  } catch (err) {
    console.warn("[db] spendOfKeysSince failed:", err instanceof Error ? err.message : err);
    return null;
  }
}
