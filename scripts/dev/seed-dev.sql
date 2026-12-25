-- 本機測試用假資料。只能套用在 costscale_devseed。
-- 所有日期以「執行當下」的台北時間為基準，任何一天重建都有本月到今天與上月整月。
-- 辨認方式：軟體名稱 dev-seed- 開頭、金鑰與請求編號 devseed 開頭。
\set ON_ERROR_STOP on
\encoding UTF8

DO $$ BEGIN
  IF current_database() <> 'costscale_devseed' THEN
    RAISE EXCEPTION '中止：本檔只能套用在 costscale_devseed，目前是 %', current_database();
  END IF;
END $$;

BEGIN;

-- 時間基準。m0＝本月 1 日 00:00（台北），p0＝上月 1 日 00:00（台北），n＝今天幾號。
CREATE TEMP TABLE ref ON COMMIT DROP AS
SELECT date_trunc('month', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'                        AS m0,
       (date_trunc('month', now() AT TIME ZONE 'Asia/Taipei') - interval '1 month') AT TIME ZONE 'Asia/Taipei' AS p0,
       date_trunc('month', now() AT TIME ZONE 'Asia/Taipei')::date                                              AS m0_day,
       (date_trunc('month', now() AT TIME ZONE 'Asia/Taipei') - interval '1 month')::date                       AS p0_day,
       EXTRACT(DAY FROM now() AT TIME ZONE 'Asia/Taipei')::int                                                  AS n;

-- ── 軟體 ──────────────────────────────────────────────────────────
INSERT INTO costscale.apps (name, description, vkey_id, status, retired_vkey_ids, board_project_name)
VALUES
  ('dev-seed-alpha', '假資料：啟用中，換過一次金鑰', 'devseed-alpha-new', 'active',   ARRAY['devseed-alpha-old'], 'dev-seed-alpha'),
  ('dev-seed-beta',  '假資料：啟用中，沒換過金鑰',   'devseed-beta',      'active',   '{}', 'dev-seed-beta'),
  ('dev-seed-gamma', '假資料：已封存',               'devseed-gamma',     'archived', '{}', NULL);

INSERT INTO costscale.apps (name, description, vkey_id, status)
SELECT 'dev-seed-app' || lpad(i::text, 2, '0'), '假資料：排行用', 'devseed-app' || lpad(i::text, 2, '0'), 'active'
  FROM generate_series(4, 11) AS i;

-- ── 呼叫紀錄 ──────────────────────────────────────────────────────
CREATE TEMP TABLE calls (
  api_key text, alias text, spend float8, model text, at timestamptz
) ON COMMIT DROP;

-- 本月 1 日到今天，每天 1 筆。時間取當天台北中午；今天還沒到中午就取現在。
INSERT INTO calls
SELECT v.api_key, v.alias, v.spend, v.model,
       LEAST(r.m0 + make_interval(days => d - 1, hours => 12), now())
  FROM ref r
 CROSS JOIN LATERAL generate_series(1, r.n) AS d
 CROSS JOIN (VALUES
   ('devseed-alpha-new', 'dev-seed-alpha', 1.0, 'claude-opus-5'),
   ('devseed-beta',      'dev-seed-beta',  0.5, 'gemini-2.5-flash')
 ) AS v(api_key, alias, spend, model);

-- alpha 的舊金鑰：本月 1 到 3 日（今天還沒到 3 號就到今天）。
INSERT INTO calls
SELECT 'devseed-alpha-old', 'dev-seed-alpha', 2.0, 'gpt-5.6-terra',
       LEAST(r.m0 + make_interval(days => d - 1, hours => 12), now())
  FROM ref r CROSS JOIN LATERAL generate_series(1, LEAST(r.n, 3)) AS d;

-- 上月整月：alpha 舊金鑰每天 1.0、beta 每天 0.5。
INSERT INTO calls
SELECT v.api_key, v.alias, v.spend, v.model, g.d + interval '12 hours'
  FROM ref r
 CROSS JOIN LATERAL generate_series(r.p0, r.m0 - interval '1 day', interval '1 day') AS g(d)
 CROSS JOIN (VALUES
   ('devseed-alpha-old', 'dev-seed-alpha', 1.0, 'gpt-5.6-terra'),
   ('devseed-beta',      'dev-seed-beta',  0.5, 'gemini-2.5-flash')
 ) AS v(api_key, alias, spend, model);

-- 其餘軟體、已封存軟體、一把對不回任何軟體的金鑰：本月各 1 筆。
INSERT INTO calls
SELECT v.api_key, v.alias, v.spend, v.model, r.m0 + (now() - r.m0) / 2
  FROM ref r
 CROSS JOIN (VALUES
   ('devseed-app04',   'dev-seed-app04',   9.2, 'gemini-2.5-pro'),
   ('devseed-app05',   'dev-seed-app05',   8.2, 'claude-sonnet-5'),
   ('devseed-app06',   'dev-seed-app06',   7.2, 'groq-fast'),
   ('devseed-app07',   'dev-seed-app07',   6.2, 'deepseek-chat'),
   ('devseed-app08',   'dev-seed-app08',   5.2, 'gemini-flash-lite'),
   ('devseed-app09',   'dev-seed-app09',   4.2, 'qwen-max'),
   ('devseed-app10',   'dev-seed-app10',   3.2, 'mistral-large'),
   ('devseed-app11',   'dev-seed-app11',   2.2, 'mistral-large'),
   ('devseed-gamma',   'dev-seed-gamma',   6.0, 'gemini-2.5-pro'),
   ('devseed-unknown', 'dev-seed-unknown', 3.0, 'groq-fast')
 ) AS v(api_key, alias, spend, model);

-- 每筆 800 輸入＋200 輸出＝1,000 token。startTime 欄位存 UTC。
INSERT INTO public."LiteLLM_SpendLogs" (
  request_id, call_type, api_key, spend, total_tokens, prompt_tokens, completion_tokens,
  "startTime", "endTime", model, model_group, metadata, request_tags, status, cache_hit
)
SELECT 'devseed-' || lpad(row_number() OVER (ORDER BY at, api_key)::text, 5, '0'),
       'acompletion', api_key, spend, 1000, 800, 200,
       at AT TIME ZONE 'UTC', (at + interval '2 seconds') AT TIME ZONE 'UTC',
       model, model,
       jsonb_build_object('user_api_key_alias', alias),
       '["feature:dev-seed"]'::jsonb, 'success', 'False'
  FROM calls;

-- 走訂閱的呼叫：花費 0，合計 210,000 token。前 4 筆電腦也有回報（見下面的 devseed-bridge），第 5 筆沒有。
CREATE TEMP TABLE sub_calls AS
SELECT i, v.api_key, v.alias, v.model, v.source, v.tok, r.m0 + (now() - r.m0) * (i / 6.0) AS at
  FROM ref r CROSS JOIN (VALUES
    (1, 'devseed-alpha-new', 'dev-seed-alpha', 'sub-imagegen',         'codex-cli',         60000),
    (2, 'devseed-alpha-old', 'dev-seed-alpha', 'sub-imagegen',         'codex-cli',         50000),
    (3, 'devseed-alpha-new', 'dev-seed-alpha', 'sub-codex-gpt-6-luna', 'codex-cli',         40000),
    (4, 'devseed-beta',      'dev-seed-beta',  'sub-claude-sonnet',    'claude-code-local', 30000),
    (5, 'devseed-beta',      'dev-seed-beta',  'sub-gemini',           NULL,                30000)
  ) AS v(i, api_key, alias, model, source, tok);

INSERT INTO public."LiteLLM_SpendLogs" (
  request_id, call_type, api_key, spend, total_tokens, prompt_tokens, completion_tokens,
  "startTime", "endTime", model, model_group, metadata, request_tags, status, cache_hit
)
SELECT 'devseed-sub-' || i, 'acompletion', api_key, 0, tok, tok - 700, 700,
       at AT TIME ZONE 'UTC', (at + interval '40 seconds') AT TIME ZONE 'UTC',
       'openai/' || model, model, jsonb_build_object('user_api_key_alias', alias), '[]'::jsonb, 'success', 'False'
  FROM sub_calls;

-- ── 閘道金鑰表 ────────────────────────────────────────────────────
INSERT INTO public."LiteLLM_VerificationToken" (token, key_alias, key_name, models)
SELECT vkey_id, name, 'sk-devseed', ARRAY['gemini-2.5-flash', 'claude-opus-5']
  FROM costscale.apps WHERE status = 'active';

INSERT INTO public."LiteLLM_DeletedVerificationToken" (id, token, key_alias, key_name)
VALUES ('devseed-del-1', 'devseed-alpha-old', 'dev-seed-alpha', 'sk-devseed'),
       ('devseed-del-2', 'devseed-gamma',     'dev-seed-gamma', 'sk-devseed');

-- ── 本機收集器用量：直接在電腦上用的 Claude Code 合計 1,000,000、Codex 合計 500,000，
--    另有軟體走訂閱、閘道也記過的 180,000 ──
-- total = input + output + cache_read + cache_write（Claude）；
-- total = input + output，input 含 cached（Codex）。
INSERT INTO costscale.cli_session_usage (
  source, session_id, model, started_at, last_event_at,
  input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, total_tokens, host
)
SELECT 'claude-code-local', 'devseed-claude-' || i, 'claude-opus-5',
       r.m0 + (now() - r.m0) * (i / 10.0), r.m0 + (now() - r.m0) * ((i + 1) / 10.0),
       50000, 150000, 20000, 30000, 250000, 'dev-seed-pc'
  FROM ref r CROSS JOIN generate_series(1, 4) AS i
UNION ALL
SELECT 'codex-cli', 'devseed-codex-' || i, 'gpt-5.6-terra',
       r.m0 + (now() - r.m0) * (i / 10.0), r.m0 + (now() - r.m0) * ((i + 1) / 10.0),
       220000, 150000, 0, 30000, 250000, 'dev-seed-pc'
  FROM ref r CROSS JOIN generate_series(1, 2) AS i
UNION ALL
SELECT source, 'devseed-bridge-' || i, NULL, at, at + interval '45 seconds',
       CASE WHEN source = 'codex-cli' THEN tok - 700 ELSE 300 END,
       CASE WHEN source = 'codex-cli' THEN tok - 20000 ELSE tok - 1000 END,
       0, 700, tok, 'dev-seed-pc'
  FROM sub_calls WHERE source IS NOT NULL;

-- ── 遙測：Claude Code 合計 400,000（總 Token 不應再加這一份）──────
INSERT INTO costscale.otel_usage (received_at, source, model, input_tokens, output_tokens, cache_read, cache_write, raw_attrs)
SELECT r.m0 + (now() - r.m0) * (i / 5.0), 'claude-code', 'claude-opus-5',
       20000, 30000, 140000, 10000, '{"seed":"dev-seed"}'::jsonb
  FROM ref r CROSS JOIN generate_series(1, 2) AS i;

-- ── 匯率（固定 32，手續費 1.5%）───────────────────────────────────
INSERT INTO costscale.fx_rates (day, base, quote, rate, source)
SELECT (now() AT TIME ZONE 'Asia/Taipei')::date, 'USD', 'TWD', 32, 'dev-seed';

INSERT INTO costscale.settings (key, value)
VALUES ('fx_usd_twd', '32'), ('fx_markup_pct', '1.5')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

-- ── 訂閱 ──────────────────────────────────────────────────────────
-- service 名稱沿用 Claude／ChatGPT，儀表板靠這兩個名稱對應 token 來源。
INSERT INTO costscale.subscriptions
  (service, plan, fee, currency, billing_day, status, note, billing_cycle, tax_pct, overseas)
VALUES
  ('Claude',  'dev-seed', 100, 'USD', 5,  'active', 'dev-seed 假資料', 'monthly', 5, TRUE),
  ('ChatGPT', 'dev-seed', 690, 'TWD', 10, 'active', 'dev-seed 假資料', 'monthly', 0, TRUE);

-- 上月各一筆自動扣款，讓訂閱頁的扣款歷史有內容。
INSERT INTO costscale.subscription_charges
  (sub_id, charged_on, fee, currency, fx_rate, fx_source, markup_pct, amount_twd, source, plan, tax_pct, note)
SELECT s.id, r.p0_day + (s.billing_day - 1), s.fee, s.currency,
       CASE WHEN s.currency = 'TWD' THEN 1 ELSE 32 END, 'dev-seed', 1.5,
       ROUND(s.fee * (1 + s.tax_pct / 100) * (CASE WHEN s.currency = 'TWD' THEN 1 ELSE 32 END) * 1.015, 2),
       'auto', s.plan, s.tax_pct, 'dev-seed 假資料'
  FROM costscale.subscriptions s CROSS JOIN ref r;

-- ── 預算 ──────────────────────────────────────────────────────────
INSERT INTO costscale.budgets (scope, app_id, monthly_limit, warn_pct, critical_pct, include_gcp, label)
VALUES ('global', NULL, 500, 80, 95, TRUE, 'dev-seed 全域預算');

-- alpha 預算：警示金額 T = 本月現行金鑰花費 + 舊金鑰筆數（舊金鑰花費的一半），上限 = T / 80%。
-- 所以「只算現行金鑰」低於警示門檻，「加上舊金鑰」超過警示門檻，任何一天重建都成立。
INSERT INTO costscale.budgets (scope, app_id, monthly_limit, warn_pct, critical_pct, include_gcp, label)
SELECT 'app', a.id, (r.n + LEAST(r.n, 3)) * 1.25, 80, 95, FALSE, 'dev-seed-alpha 預算'
  FROM costscale.apps a CROSS JOIN ref r
 WHERE a.name = 'dev-seed-alpha';

-- ── GCP 帳單（讓帳單頁不是整頁空白；不影響 expected.sql 的數字）──
INSERT INTO costscale.billing_daily
  (source, day, project_id, client_id, service, sku, currency, gross, credit, net, usage_amount, usage_unit)
SELECT 'vertex', v.day, 'dev-seed-project', 'dev-seed-client', 'Vertex AI', 'dev-seed SKU', 'TWD',
       v.amt, 0, v.amt, 1000000, 'requests'
  FROM ref r CROSS JOIN LATERAL (VALUES (r.p0_day, 200), (r.m0_day, 100)) AS v(day, amt);

INSERT INTO costscale.billing_export_state (source, max_export_time, max_usage_day, rows_seen)
SELECT 'vertex', now(), (now() AT TIME ZONE 'Asia/Taipei')::date - 1, 2;

-- ── 專案看板（讓看板頁不是整頁空白）──────────────────────────────
INSERT INTO costscale.board_cards (id, source, name, title, status, category, summary, created_at, raw)
VALUES
  ('draft:dev-seed-alpha', 'draft', 'dev-seed-alpha', '假資料專案 alpha', 'in-progress', 'dev-seed', '本機測試用', now(), '{"seed":"dev-seed"}'),
  ('draft:dev-seed-beta',  'draft', 'dev-seed-beta',  '假資料專案 beta',  'planned',     'dev-seed', '本機測試用', now(), '{"seed":"dev-seed"}');

COMMIT;
