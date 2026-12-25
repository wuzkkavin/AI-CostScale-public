-- 說明書截圖用的示範資料。只能套用在 costscale_devseed，而且會先清掉裡面的假資料。
-- 名稱、金額、網址全部是編的，沒有任何真實資料，截圖可以公開。
-- 由 dashboard/scripts/manual-demo.mjs 執行；要換回平常的假資料，重跑 dev-db.sh。
\set ON_ERROR_STOP on
\encoding UTF8

DO $$ BEGIN
  IF current_database() <> 'costscale_devseed' THEN
    RAISE EXCEPTION '中止：本檔只能套用在 costscale_devseed，目前是 %', current_database();
  END IF;
END $$;

BEGIN;

TRUNCATE costscale.apps, costscale.app_subscriptions, costscale.budgets, costscale.budget_alerts, costscale.spike_alerts,
         costscale.subscriptions, costscale.subscription_charges, costscale.quota_pools, costscale.sub_usage,
         costscale.sub_usage_history, costscale.cli_session_usage, costscale.otel_usage, costscale.billing_daily,
         costscale.billing_export_state, costscale.credit_pools, costscale.credit_pool_grants, costscale.board_cards,
         costscale.board_github, costscale.board_overrides, costscale.board_activity, costscale.gcp_usage,
         costscale.fx_rates, public."LiteLLM_SpendLogs", public."LiteLLM_VerificationToken",
         public."LiteLLM_DeletedVerificationToken" RESTART IDENTITY CASCADE;

CREATE TEMP TABLE ref ON COMMIT DROP AS
SELECT date_trunc('month', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'                        AS m0,
       (date_trunc('month', now() AT TIME ZONE 'Asia/Taipei') - interval '1 month') AT TIME ZONE 'Asia/Taipei' AS p0,
       (now() AT TIME ZONE 'Asia/Taipei')::date                                                                AS today;

-- ── 軟體 ──
INSERT INTO costscale.apps (name, description, vkey_id, status, board_project_name, review_at, hard_limit_usd, billing_client_ids)
SELECT v.name, v.descr, v.k, v.st, v.board, CASE WHEN v.k = 'demo-image' THEN r.today + 3 END, v.lim, v.tags
  FROM ref r CROSS JOIN (VALUES
    ('客服機器人',   '官網右下角的客服', 'demo-chat',  'active',   '客服機器人', 30::numeric, ARRAY['chat_bot']),
    ('官網問答',     '',                 'demo-faq',   'active',   NULL,         NULL,        ARRAY[]::text[]),
    ('產品翻譯',     '',                 'demo-trans', 'active',   NULL,         NULL,        ARRAY[]::text[]),
    ('文章摘要',     '',                 'demo-sum',   'active',   '文章摘要',   NULL,        ARRAY[]::text[]),
    ('商品圖產生',   '用 Codex 訂閱產圖', 'demo-image', 'active',   NULL,         NULL,        ARRAY[]::text[]),
    ('會議紀錄',     '',                 'demo-meet',  'active',   NULL,         NULL,        ARRAY[]::text[]),
    ('舊版問卷',     '',                 'demo-old',   'archived', NULL,         NULL,        ARRAY[]::text[])
  ) AS v(name, descr, k, st, board, lim, tags);

INSERT INTO costscale.app_subscriptions (app_id, sub_model)
SELECT id, 'sub-imagegen' FROM costscale.apps WHERE vkey_id = 'demo-image';

INSERT INTO public."LiteLLM_VerificationToken" (token, key_alias, key_name, models, max_budget, budget_duration)
SELECT vkey_id, name, 'sk-...demo',
       CASE vkey_id
         WHEN 'demo-chat'  THEN ARRAY['gemini-fast', 'gemini-smart', 'gemini-free']
         WHEN 'demo-image' THEN ARRAY['gemini-fast', 'sub-imagegen']
         ELSE ARRAY['gemini-fast', 'gemini-smart', 'gemini-free', 'claude-sonnet', 'gpt-mini', 'groq-free'] END,
       hard_limit_usd, CASE WHEN hard_limit_usd IS NOT NULL THEN '1mo' END
  FROM costscale.apps WHERE status = 'active';

-- ── 呼叫紀錄：每天、每個軟體 6 次，金額用固定公式，重跑結果一樣 ──
INSERT INTO public."LiteLLM_SpendLogs" (
  request_id, call_type, api_key, spend, total_tokens, prompt_tokens, completion_tokens,
  "startTime", "endTime", model, model_id, model_group, metadata, request_tags, status, cache_hit)
SELECT 'demo-' || v.k || '-' || to_char(d, 'YYYYMMDD') || '-' || i, 'acompletion', v.k,
       round((v.day_usd / 6 * w.f)::numeric, 6), v.tok + (v.tok * 0.2 * w.f)::int, v.tok, (v.tok * 0.2 * w.f)::int,
       at AT TIME ZONE 'UTC', (at + interval '3 seconds') AT TIME ZONE 'UTC', v.backend, v.dep, v.model,
       jsonb_build_object('user_api_key_alias', v.name, 'usage_object', jsonb_build_object(
         'completion_tokens_details', jsonb_build_object('reasoning_tokens', CASE WHEN v.think THEN (v.tok * 0.11 * w.f)::int ELSE 0 END))),
       to_jsonb(ARRAY['feature:' || CASE WHEN i % 2 = 0 THEN v.f1 ELSE v.f2 END]), 'success', 'False'
  FROM ref r
 CROSS JOIN LATERAL generate_series(r.p0, now(), interval '1 day') AS d
 CROSS JOIN generate_series(1, 6) AS i
 CROSS JOIN LATERAL (SELECT 1 + 0.45 * sin(extract(doy FROM d) * 0.9) + 0.1 * (i % 3) AS f) AS w
 CROSS JOIN LATERAL (SELECT d + make_interval(hours => 7 + i * 2, mins => (i * 17) % 60) AS at) AS t
 CROSS JOIN (VALUES
   ('demo-chat',  '客服機器人', 0.55::float8, 5200, 'gemini-smart',  'gemini/gemini-3.1-pro',        'demo-dep-smart',  TRUE,  'reply',     'classify'),
   ('demo-faq',   '官網問答',   0.34,         3100, 'claude-sonnet', 'anthropic/claude-sonnet-5-6',     'demo-dep-sonnet', FALSE, 'answer',    'answer'),
   ('demo-trans', '產品翻譯',   0.16,         2600, 'gpt-mini',      'openai/gpt-5.6-mini',             'demo-dep-gpt',    FALSE, 'translate', 'proofread'),
   ('demo-sum',   '文章摘要',   0.07,         4100, 'gemini-fast',   'gemini/gemini-3.1-flash-lite', 'demo-dep-fast',   FALSE, 'summary',   'summary'),
   ('demo-meet',  '會議紀錄',   0.0,          6400, 'gemini-free',   'gemini/gemini-3.1-flash-lite',    'demo-dep-free1',  FALSE, 'minutes',   'minutes')
 ) AS v(k, name, day_usd, tok, model, backend, dep, think, f1, f2)
 WHERE at <= now();

-- 第二把免費金鑰、兩筆失敗、已封存的軟體
UPDATE public."LiteLLM_SpendLogs" SET model_id = 'demo-dep-free2' WHERE model_id = 'demo-dep-free1' AND request_id ~ '[246]$';
INSERT INTO public."LiteLLM_SpendLogs" (
  request_id, call_type, api_key, spend, total_tokens, prompt_tokens, completion_tokens,
  "startTime", "endTime", model, model_id, model_group, metadata, request_tags, status, cache_hit)
SELECT v.id, 'acompletion', v.k, v.usd, v.tok, v.tok, 0, v.at AT TIME ZONE 'UTC', (v.at + interval '1 second') AT TIME ZONE 'UTC',
       v.backend, v.dep, v.model, jsonb_build_object('user_api_key_alias', v.name) || v.extra, '[]'::jsonb, v.st, 'False'
  FROM ref r CROSS JOIN LATERAL (VALUES
    ('demo-fail-1', 'demo-meet', '會議紀錄', 0::float8, 0, now() - interval '9 minutes', 'gemini/gemini-3.1-flash-lite', 'demo-dep-free1', 'gemini-free', 'failure',
     '{"error_information":{"error_code":"429","error_class":"RateLimitError","error_message":"RateLimitError: You exceeded your current quota, please check your plan and billing details."}}'::jsonb),
    ('demo-ok-1',   'demo-chat', '客服機器人', 0.0123, 5230, now() - interval '4 minutes', 'gemini/gemini-3.1-pro', 'demo-dep-smart', 'gemini-smart', 'success', '{}'::jsonb),
    ('demo-old-1',  'demo-old',  '舊版問卷', 0.86, 91000, r.m0 + interval '30 hours', 'gemini/gemini-3.1-flash-lite', 'demo-dep-fast', 'gemini-fast', 'success', '{}'::jsonb)
  ) AS v(id, k, name, usd, tok, at, backend, dep, model, st, extra);

-- 走訂閱產圖：電腦也會回報同一批
CREATE TEMP TABLE img ON COMMIT DROP AS
SELECT i, r.m0 + (now() - r.m0) * (i / 40.0) AS at, 52000 + i * 37 AS tok FROM ref r CROSS JOIN generate_series(1, 38) AS i;
INSERT INTO public."LiteLLM_SpendLogs" (
  request_id, call_type, api_key, spend, total_tokens, prompt_tokens, completion_tokens,
  "startTime", "endTime", model, model_id, model_group, metadata, request_tags, status, cache_hit)
SELECT 'demo-img-' || i, 'aimage_generation', 'demo-image', 0, tok, tok - 260, 260, at AT TIME ZONE 'UTC', (at + interval '50 seconds') AT TIME ZONE 'UTC',
       'openai/sub-imagegen', 'demo-dep-img', 'sub-imagegen', '{"user_api_key_alias":"商品圖產生"}'::jsonb, '[]'::jsonb, 'success', 'False' FROM img;

INSERT INTO costscale.cli_session_usage (source, session_id, model, started_at, last_event_at,
  input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, total_tokens, host)
SELECT 'codex-cli', 'demo-img-' || i, 'gpt-5.6-terra', at, at + interval '55 seconds', tok - 260, tok - 9000, 0, 260, tok, '辦公室電腦' FROM img
UNION ALL
SELECT 'claude-code-local', 'demo-cc-' || i, 'claude-opus-5-6', r.m0 + (now() - r.m0) * (i / 24.0), r.m0 + (now() - r.m0) * ((i + 0.5) / 24.0),
       90000, 5200000, 310000, 64000, 5664000, '辦公室電腦' FROM ref r CROSS JOIN generate_series(1, 22) AS i
UNION ALL
SELECT 'codex-cli', 'demo-cx-' || i, 'gpt-5.6-terra', r.m0 + (now() - r.m0) * (i / 12.0), r.m0 + (now() - r.m0) * ((i + 0.5) / 12.0),
       2100000, 1800000, 0, 42000, 2142000, '辦公室電腦' FROM ref r CROSS JOIN generate_series(1, 10) AS i;
INSERT INTO costscale.otel_usage (received_at, source, model, input_tokens, output_tokens, cache_read, cache_write, raw_attrs)
SELECT now() - interval '2 hours', 'claude-code', 'claude-opus-5-6', 20000, 3000, 140000, 10000, '{}'::jsonb;

UPDATE costscale.apps SET acl_synced_at = now() WHERE vkey_id = 'demo-image';
UPDATE public."LiteLLM_VerificationToken" t
   SET spend = (SELECT sum(l.spend) FROM public."LiteLLM_SpendLogs" l, ref r WHERE l.api_key = t.token AND l."startTime" >= r.m0 AT TIME ZONE 'UTC')
 WHERE t.token IN ('demo-chat', 'demo-faq', 'demo-trans', 'demo-sum');

-- ── 匯率與設定 ──
INSERT INTO costscale.fx_rates (day, base, quote, rate, source) SELECT today, 'USD', 'TWD', 32, '示範' FROM ref;
INSERT INTO costscale.settings (key, value) VALUES ('fx_usd_twd', '32'), ('fx_markup_pct', '1.5'), ('budget_checked_at', now()::text)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
UPDATE costscale.settings SET value = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') WHERE key = 'budget_checked_at';

-- ── 訂閱 ──
INSERT INTO costscale.subscriptions (service, plan, fee, currency, billing_day, status, note, billing_cycle, tax_pct, overseas)
VALUES ('Claude',  'Max 5x', 100, 'USD', 5,  'active', '', 'monthly', 5, TRUE),
       ('ChatGPT', 'Plus',   20,  'USD', 10, 'active', '', 'monthly', 0, TRUE);
INSERT INTO costscale.subscription_charges (sub_id, charged_on, fee, currency, fx_rate, fx_source, markup_pct, amount_twd, source, plan, tax_pct, actual_twd, reconciled_at)
SELECT s.id, (g.m::date + (s.billing_day - 1)), s.fee, 'USD', 32, '示範', 1.5, round(s.fee * (1 + s.tax_pct / 100) * 32 * 1.015, 2), 'auto', s.plan, s.tax_pct,
       CASE WHEN g.m < r.m0 AT TIME ZONE 'Asia/Taipei' THEN round(s.fee * (1 + s.tax_pct / 100) * 32 * 1.016) END,
       CASE WHEN g.m < r.m0 AT TIME ZONE 'Asia/Taipei' THEN now() END
  FROM costscale.subscriptions s CROSS JOIN ref r
 CROSS JOIN LATERAL (VALUES (r.p0 AT TIME ZONE 'Asia/Taipei'), (r.m0 AT TIME ZONE 'Asia/Taipei')) AS g(m)
 WHERE g.m::date + (s.billing_day - 1) <= r.today;

INSERT INTO costscale.sub_usage (provider, window_label, window_seconds, used_percent, remaining_percent, reset_at, plan, limit_reached, fetched_at)
VALUES ('claude', '5 小時', 18000, 22, 78, now() + interval '3 hours', 'Max 5x', FALSE, now() - interval '6 minutes'),
       ('claude', '一週', 604800, 41, 59, now() + interval '4 days', 'Max 5x', FALSE, now() - interval '6 minutes'),
       ('codex',  '一週', 604800, 63, 37, now() + interval '2 days', 'Plus', FALSE, now() - interval '6 minutes');
INSERT INTO costscale.sub_usage_history (provider, window_label, used_percent, remaining_percent, reset_at, fetched_at)
SELECT v.p, '一週', u.pct, 100 - u.pct, date_trunc('hour', now()) + v.off - make_interval(days => 7 * w), now() + v.off - make_interval(days => 7 * w) - make_interval(days => d)
  FROM (VALUES ('claude', interval '4 days', 62), ('codex', interval '2 days', 88)) AS v(p, off, peak)
 CROSS JOIN generate_series(0, 4) AS w CROSS JOIN generate_series(0, 6) AS d
 CROSS JOIN LATERAL (SELECT round(v.peak * (7 - d) / 7.0) AS pct) AS u
 WHERE now() + v.off - make_interval(days => 7 * w) - make_interval(days => d) <= now();

-- ── 預算、免費額度 ──
INSERT INTO costscale.budgets (scope, app_id, monthly_limit, warn_pct, critical_pct, include_gcp)
VALUES ('global', NULL, 60, 80, 95, FALSE);
INSERT INTO costscale.budgets (scope, app_id, monthly_limit, warn_pct, critical_pct, include_gcp)
SELECT 'app', a.id, round((s.usd / 0.86)::numeric, 0), 80, 95, FALSE FROM costscale.apps a
 CROSS JOIN LATERAL (SELECT sum(l.spend) AS usd FROM public."LiteLLM_SpendLogs" l, ref r WHERE l.api_key = a.vkey_id AND l."startTime" >= r.m0 AT TIME ZONE 'UTC') AS s
 WHERE a.vkey_id = 'demo-chat';
INSERT INTO costscale.quota_pools (model_name, provider, key_count, limit_rpd, limit_tpd, source, enabled)
VALUES ('gemini-free', 'Google AI Studio', 2, 500, NULL, 'user', TRUE);

-- ── GCP 帳單與贈金 ──
INSERT INTO costscale.billing_daily (source, day, project_id, client_id, service, sku, currency, gross, credit, net, usage_amount, usage_unit)
SELECT 'vertex', d::date, 'demo-project', v.client, 'Vertex AI', v.sku, 'TWD', x.g, -x.g, 0, 1200000, 'requests'
  FROM ref r CROSS JOIN LATERAL generate_series(r.p0 AT TIME ZONE 'Asia/Taipei', r.today - 1, interval '1 day') AS d
 CROSS JOIN (VALUES ('chat_bot', 'Gemini 3.1 Pro Text Output', 9.5), ('(unlabeled)', 'Gemini 3.1 Flash Lite Text Input', 14.0)) AS v(client, sku, amt)
 CROSS JOIN LATERAL (SELECT round((v.amt * (1 + 0.4 * sin(extract(doy FROM d) * 0.9)))::numeric, 2) AS g) AS x;
INSERT INTO costscale.billing_export_state (source, max_export_time, max_usage_day, rows_seen) SELECT 'vertex', now(), today - 1, 90 FROM ref;
INSERT INTO costscale.credit_pools (label, billing_source, console_url, anchor_balance_twd, anchor_day, warn_below_twd)
SELECT '公司帳號', 'vertex', 'https://console.cloud.google.com/billing', 9000, today - 20, 1000 FROM ref;

-- ── 專案看板 ──
INSERT INTO costscale.board_cards (id, source, name, title, status, category, summary, progress, notes, created_at, updated_at, raw)
VALUES
  ('draft:客服機器人', 'draft', '客服機器人', '客服機器人', 'in-progress', '網站', '官網右下角的自動客服。', '常見問題已經接好，下一步是接訂單查詢。', '月底前要給老闆看', now() - interval '40 days', to_char(now(), 'YYYY-MM-DD'), '{}'),
  ('draft:文章摘要',   'draft', '文章摘要',   '文章摘要',   'done',        '內容', '把長文章整理成三句話。', '已經上線。', '', now() - interval '70 days', to_char(now() - interval '9 days', 'YYYY-MM-DD'), '{}'),
  ('draft:報表助理',   'draft', '報表助理',   '報表助理',   'planned',     '內部', '每週自動整理業績。', '', '', now() - interval '5 days', to_char(now() - interval '5 days', 'YYYY-MM-DD'), '{}');

COMMIT;
