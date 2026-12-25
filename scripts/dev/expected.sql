-- 直接從假資料算出各畫面應顯示的數字，不經儀表板程式。只讀不寫。
\set ON_ERROR_STOP on
\encoding UTF8

DO $$ BEGIN
  IF current_database() <> 'costscale_devseed' THEN
    RAISE EXCEPTION '中止：本檔只能在 costscale_devseed 執行，目前是 %', current_database();
  END IF;
END $$;

WITH ref AS (
  -- 月界線＝台北每月 1 日 00:00；startTime 欄位存 UTC，所以界線轉成 UTC 掛鐘再比。
  SELECT (date_trunc('month', tp) AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'UTC'                         AS m0,
         ((date_trunc('month', tp) + interval '1 month') AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'UTC'  AS m1,
         ((date_trunc('month', tp) - interval '1 month') AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'UTC'  AS p0,
         date_trunc('month', tp) AT TIME ZONE 'Asia/Taipei'                                              AS m0tz,
         (date_trunc('month', tp) + interval '1 month') AT TIME ZONE 'Asia/Taipei'                       AS m1tz,
         EXTRACT(DAY FROM tp)::int                                                                       AS n
    FROM (SELECT now() AT TIME ZONE 'Asia/Taipei' AS tp) x
),
cur AS (
  SELECT s.* FROM public."LiteLLM_SpendLogs" s, ref
   WHERE s."startTime" >= ref.m0 AND s."startTime" < ref.m1
),
prev AS (
  SELECT s.* FROM public."LiteLLM_SpendLogs" s, ref
   WHERE s."startTime" >= ref.p0 AND s."startTime" < ref.m0
),
keymap AS (
  SELECT a.id, a.name, a.status, a.vkey_id, k AS api_key
    FROM costscale.apps a, unnest(array_append(a.retired_vkey_ids, a.vkey_id)) AS k
),
app_spend AS (
  SELECT k.name, k.status,
         SUM(c.spend) AS usd,
         COALESCE(SUM(c.spend) FILTER (WHERE c.api_key = k.vkey_id), 0) AS usd_current
    FROM cur c JOIN keymap k ON k.api_key = c.api_key
   GROUP BY k.name, k.status
),
ranked AS (
  SELECT name, usd, row_number() OVER (ORDER BY usd DESC, name) AS rk
    FROM app_spend WHERE status = 'active'
),
models AS (
  SELECT model, SUM(spend) AS usd, row_number() OVER (ORDER BY SUM(spend) DESC, model) AS rk
    FROM cur GROUP BY model
),
tok AS (
  SELECT (SELECT COALESCE(SUM(total_tokens), 0) FROM cur) AS gw,
         (SELECT COALESCE(SUM(u.total_tokens), 0) FROM costscale.cli_session_usage u, ref
           WHERE u.source = 'claude-code-local' AND u.last_event_at >= ref.m0tz AND u.last_event_at < ref.m1tz) AS claude,
         (SELECT COALESCE(SUM(u.total_tokens), 0) FROM costscale.cli_session_usage u, ref
           WHERE u.source = 'codex-cli' AND u.last_event_at >= ref.m0tz AND u.last_event_at < ref.m1tz) AS codex,
         (SELECT COALESCE(SUM(u.total_tokens), 0) FROM costscale.cli_session_usage u
           WHERE u.session_id LIKE 'devseed-bridge-%') AS twice,
         (SELECT COALESCE(SUM(o.input_tokens + o.output_tokens + o.cache_read + o.cache_write), 0)
            FROM costscale.otel_usage o, ref
           WHERE o.received_at >= ref.m0tz AND o.received_at < ref.m1tz) AS otel
),
fx AS (
  SELECT (SELECT rate FROM costscale.fx_rates WHERE base = 'USD' AND quote = 'TWD' ORDER BY day DESC LIMIT 1) AS base,
         (SELECT value::numeric FROM costscale.settings WHERE key = 'fx_markup_pct') AS markup
),
subs AS (
  SELECT s.id, s.service, s.currency,
         s.fee * (1 + s.tax_pct / 100) / (CASE WHEN s.billing_cycle = 'yearly' THEN 12 ELSE 1 END)
           * CASE
               WHEN s.currency <> 'TWD' THEN fx.base * (1 + fx.markup / 100)
               WHEN s.overseas IS TRUE THEN 1 + fx.markup / 100
               ELSE 1
             END AS twd
    FROM costscale.subscriptions s, fx
   WHERE s.status = 'active'
),
bud AS (
  SELECT b.scope, b.monthly_limit AS lim, b.warn_pct,
         CASE WHEN b.scope = 'global' THEN (SELECT SUM(spend) FROM cur)::numeric END AS total,
         (SELECT usd_current FROM app_spend WHERE name = 'dev-seed-alpha')::numeric AS a_cur,
         (SELECT usd FROM app_spend WHERE name = 'dev-seed-alpha')::numeric         AS a_all
    FROM costscale.budgets b
),
rows (ord, item, val, note) AS (
  SELECT 10, '本月到今天的閘道總花費（USD）', to_char(SUM(spend), 'FM999990.00'),
         '本月全部呼叫紀錄的 spend 加總，含已封存與未歸戶' FROM cur
  UNION ALL
  SELECT 20, '上月同期花費（USD）', to_char(COALESCE(SUM(p.spend), 0), 'FM999990.00'),
         '上月 1 日起 ' || MAX(ref.n) || ' 天（超過上月天數就取整月）'
    FROM prev p, ref WHERE p."startTime" < LEAST(ref.p0 + make_interval(days => ref.n), ref.m0)
  UNION ALL
  SELECT 30, '上月整月花費（USD）', to_char(SUM(spend), 'FM999990.00'), '上月全部呼叫紀錄' FROM prev
  UNION ALL
  SELECT 40, 'alpha 本月，只算現行金鑰（USD）', to_char(usd_current, 'FM999990.00'),
         '修好前的錯誤值：漏掉舊金鑰' FROM app_spend WHERE name = 'dev-seed-alpha'
  UNION ALL
  SELECT 50, 'alpha 本月，含舊金鑰（USD）', to_char(usd, 'FM999990.00'),
         '正確值：現行 ' || to_char(usd_current, 'FM999990.00') || ' ＋ 舊金鑰 ' || to_char(usd - usd_current, 'FM999990.00')
    FROM app_spend WHERE name = 'dev-seed-alpha'
  UNION ALL
  SELECT 60, 'beta 本月花費（USD）', to_char(usd, 'FM999990.00'), '每天 0.50' FROM app_spend WHERE name = 'dev-seed-beta'
  UNION ALL
  SELECT 70, '未歸戶本月花費（USD）', to_char(SUM(c.spend), 'FM999990.00'), '金鑰對不回任何軟體（含舊金鑰比對後）'
    FROM cur c WHERE NOT EXISTS (SELECT 1 FROM keymap k WHERE k.api_key = c.api_key)
  UNION ALL
  SELECT 80, '已封存軟體本月花費（USD）', to_char(SUM(usd), 'FM999990.00'), '不進排行名次，另列一列'
    FROM app_spend WHERE status <> 'active'
  UNION ALL
  SELECT 100 + rk, '排行第 ' || rk || ' 名：' || name, to_char(usd, 'FM999990.00'), '啟用中軟體，含舊金鑰（USD）'
    FROM ranked WHERE rk <= 8
  UNION ALL
  SELECT 120, '排行「其他」合計（USD）', to_char(SUM(usd), 'FM999990.00'),
         '啟用中第 9 名起，共 ' || COUNT(*) || ' 個：' || string_agg(name, '、' ORDER BY rk)
    FROM ranked WHERE rk > 8
  UNION ALL
  SELECT 200 + m.rk, '模型第 ' || m.rk || ' 名：' || m.model, to_char(m.usd, 'FM999990.00'),
         'USD，占比 ' || to_char(m.usd * 100 / (SELECT SUM(spend) FROM cur), 'FM990.0') || '%'
    FROM models m WHERE m.rk <= 5
  UNION ALL
  SELECT 220, '模型「其他」合計（USD）', to_char(SUM(usd), 'FM999990.00'),
         '第 6 名起，共 ' || COUNT(*) || ' 種，占比 '
           || to_char(SUM(usd) * 100 / (SELECT SUM(spend) FROM cur), 'FM990.0') || '%'
    FROM models WHERE rk > 5
  UNION ALL
  SELECT 300, '總 Token：正確值', to_char(gw + claude + codex - twice, 'FM999,999,999,990'),
         '閘道 ' || gw || ' ＋ claude-code-local ' || claude || ' ＋ codex-cli ' || codex || ' － 兩邊都記的 ' || twice FROM tok
  UNION ALL
  SELECT 310, '總 Token：錯誤算法（再加遙測）', to_char(gw + claude + codex - twice + otel, 'FM999,999,999,990'),
         '正確值 ＋ 遙測 ' || otel FROM tok
  UNION ALL
  SELECT 400 + row_number() OVER (ORDER BY s.id), '訂閱每月台幣：' || s.service, to_char(s.twd, 'FM999990.00'),
         CASE WHEN s.currency = 'TWD' THEN '690 × 1.015（海外交易服務費）'
              ELSE '100 × 1.05（稅）× 32 × 1.015（手續費）' END
    FROM subs s
  UNION ALL
  SELECT 450, '訂閱每月台幣合計', to_char(SUM(twd), 'FM999990.00'), '畫面四捨五入方式依儀表板格式' FROM subs
  UNION ALL
  SELECT 500, 'alpha 預算月上限（USD）', to_char(lim, 'FM999990.00'), '警示門檻 ' || warn_pct || '%，嚴重 95%'
    FROM bud WHERE scope = 'app'
  UNION ALL
  SELECT 510, 'alpha 預算使用率：只算現行金鑰', to_char(a_cur * 100 / lim, 'FM999990.0') || '%',
         '修好前的錯誤值，低於警示門檻' FROM bud WHERE scope = 'app'
  UNION ALL
  SELECT 520, 'alpha 預算使用率：含舊金鑰', to_char(a_all * 100 / lim, 'FM999990.0') || '%',
         '正確值，超過警示門檻（月初 1 至 3 日為超標，其後為警示）' FROM bud WHERE scope = 'app'
  UNION ALL
  SELECT 530, '全域預算使用率', to_char(total * 100 / lim, 'FM999990.0') || '%',
         '本月閘道總花費 ÷ ' || to_char(lim, 'FM999990.00') FROM bud WHERE scope = 'global'
)
SELECT item AS "項目", val AS "數值", note AS "算式說明" FROM rows ORDER BY ord;
