#!/usr/bin/env python3
"""自助發放虛擬金鑰（給沒有瀏覽器工作階段的專案 AI 用）。由 issue-key.sh 呼叫。

規則跟儀表板的「新增軟體」與「重新簽發金鑰」一致：
- 限制（可用模型、別名、每月硬上限）在發出的同一次請求就帶上，沒有不受限制的空檔。
- 換金鑰照搬舊金鑰的可用模型、預設模型、硬上限與本月花費，不順便換權限。
- 全程握著跟儀表板同一把的金鑰名稱鎖（dashboard/lib/db/key-lock.ts）。
- 已封存的軟體不能再發，跟畫面上一樣。
- 任何一項讀不到就停，什麼都不動；中途失敗就收回新金鑰、把舊金鑰的名稱改回去。

環境變數（一般不用設，測試用）：
  COSTSCALE_DB_CONTAINER、COSTSCALE_DB_USER、COSTSCALE_DB_NAME、COSTSCALE_GATEWAY_URL
"""
import datetime
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
USAGE = "用法：issue-key.sh <軟體名稱> [說明|--force]"
VERTEX = "vertex_ai/*"
# 後台的訂閱勾選 → 底下模型的名稱前綴。要跟 dashboard/lib/key-models.ts 一致（npm test 會核對）。
SUB_VARIANT_PREFIXES = {
    "sub-claude": ["sub-claude-"],
    "sub-codex": ["sub-codex-"],
    "sub-gemini": ["sub-agy-gemini-"],
    "sub-agy-claude": ["sub-agy-claude-", "sub-agy-gpt-"],
}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class Stop(Exception):
    """要告訴使用者、然後結束。code 是結束碼。"""

    def __init__(self, message, code=1):
        super().__init__(message)
        self.code = code


# ── 可用模型怎麼算（純函式）──

def gateway_names(model_info):
    """/model/info 的回應 → (一般模型, 訂閱模型)。規則同 dashboard/lib/litellm.ts。"""
    rows = model_info if isinstance(model_info, list) else (model_info.get("data") or [])
    names = {(r or {}).get("model_name") or "" for r in rows}
    names = {n for n in names if n and "*" not in n and "/" not in n}
    return sorted(n for n in names if not n.startswith("sub-")), sorted(n for n in names if n.startswith("sub-"))


def expand_subs(subs, sub_names):
    out = list(subs)
    for sub in subs:
        for prefix in SUB_VARIANT_PREFIXES.get(sub, []):
            out += [n for n in sub_names if n.startswith(prefix)]
    return list(dict.fromkeys(out))


def allowed_models(old_models, names, sub_names, subs, vertex, disabled=()):
    """old_models 是 None＝沒有舊金鑰可以照搬。規則同 resyncNonSubModels：只整理，不擴大。停用中的模型不算消失。"""
    entries = [m for m in (old_models or []) if not m.startswith("sub-") and m != VERTEX]
    named = [m for m in entries if "*" not in m and "/" not in m and m != "default"]
    others = [m for m in entries if m not in named]
    if not named:
        base = names + others
    else:
        kept = [m for m in named if m in names or m in disabled]
        base = kept + others if kept else entries
    return list(dict.fromkeys(base + ([VERTEX] if vertex else []) + expand_subs(subs, sub_names)))


# ── 設定 ──

def disabled_names():
    """畫面上停用的模型。前綴要跟 apply-upstream-key.py 的 DISABLED_PREFIX 一致。讀不到設定檔回 None。"""
    try:
        with open(os.path.join(ROOT, "litellm-config.yaml"), encoding="utf-8") as f:
            return re.findall(r"^#~off   - model_name:\s*['\"]?([^'\"\s]+)", f.read(), re.M)
    except OSError:
        return None


# ── 讀 .env ──
# 閘道拿到的值是 docker compose 讀出來的，所以這裡要跟它讀得一樣（規則用 docker compose config 逐項對照過，
# 見 test-apply-upstream-key.py）。少認一種寫法，填好的金鑰就會變成「還沒填」，或被送錯內容而變成「已失效」。
# 這一段在 apply-upstream-key.py、fetch-upstream-models.py、issue-key.py、local-setup.py 裡一字不差。沒有抽成共用檔，
# 是因為主機上常常只更新其中一支，少了共用檔整支就跑不起來。要改就一起改，測試會比對。
ENV_SPACE = r"[\t\v\f\r \x85\xa0]"
ENV_KEY_RE = re.compile(r"(?:export%s+)?([\w.\-\[\]]+)%s*[=:]%s*" % (ENV_SPACE, ENV_SPACE, ENV_SPACE))
ENV_QUOTED_RE = re.compile(r"\"((?:\\.|[^\"\\])*)\"|'((?:\\.|[^'\\])*)'", re.S)
ENV_REF_RE = re.compile(r"\$(?:\$|([a-z_][a-z0-9_]*)|\{([a-z_][a-z0-9_]*)(?:(:?[-+?])|\}))", re.A | re.I)
ENV_ESCAPES = {"n": "\n", "r": "\r", "t": "\t", "$": "$$"}


def env_expand(text, known):
    """展開 $名稱 與 ${名稱}。$$ 是一個 $；$ 後面不是名稱（例如 $1）就原樣留著。環境變數優先於前面讀到的值。"""
    out = []
    pos = 0
    while True:
        m = ENV_REF_RE.search(text, pos)
        if not m:
            return "".join(out) + text[pos:]
        out.append(text[pos:m.start()])
        pos = m.end()
        name, op = m.group(1) or m.group(2), m.group(3)
        if not name:
            out.append("$")
            continue
        value = os.environ.get(name, known.get(name))
        if op:
            # 找到配對的右大括號，中間可以再包一層 ${...}
            depth, end = 1, pos
            while depth and end < len(text):
                depth += {"{": 1, "}": -1}.get(text[end], 0)
                end += 1
            if depth:
                return text   # 少了右大括號：compose 會直接報錯，這裡原樣留著
            is_set = value is not None and (value != "" or op[0] != ":")
            if op[-1] == "+" or (op[-1] == "-" and not is_set):
                value = env_expand(text[pos:end - 1], known) if is_set or op[-1] == "-" else ""
            pos = end
        out.append(value or "")


def env_entries(text):
    """逐筆讀出 (名稱, 值, 起, 迄)。起迄是這一筆在 text 裡的位置，從名稱（或 export）到這一行或右引號為止。

    同一個名稱出現兩次時兩筆都回，compose 用的是後面那一筆。讀不懂的行跳過。
    """
    out = []
    known = {}
    pos = 1 if text.startswith("\ufeff") else 0
    while pos < len(text):
        if text[pos].isspace():
            pos += 1
            continue
        eol = text.find("\n", pos)
        eol = len(text) if eol < 0 else eol
        m = None if text[pos] == "#" else ENV_KEY_RE.match(text, pos)
        if not m:
            pos = eol
            continue
        q = ENV_QUOTED_RE.match(text, m.end())
        if not q:
            # 行尾註解的 # 前面要有半形空格才算，Tab 不算
            value = env_expand(text[m.end():eol].split(" #", 1)[0].rstrip(), known)
            end = m.start() + len(text[m.start():eol].rstrip("\r"))
        elif q.group(2) is not None:
            value = q.group(2).replace("\\'", "'")
            end = q.end()
        else:
            value = env_expand(re.sub(r"\\([nrt$\"\\])", lambda e: ENV_ESCAPES.get(e.group(1), e.group(1)), q.group(1)), known)
            end = q.end()
        known[m.group(1)] = value
        out.append((m.group(1), value, m.start(), end))
        pos = end
    return out
# ── 讀 .env 結束 ──


def read_env():
    with open(os.path.join(ROOT, ".env"), "rb") as f:
        return {k: v for k, v, _s, _e in env_entries(f.read().decode("utf-8", "surrogateescape"))}


def docker(*args):
    r = subprocess.run(["docker", *args], cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, encoding="utf-8", creationflags=NO_WINDOW)
    return r.stdout.strip() if r.returncode == 0 else ""


def container(service):
    found = docker("ps", "-q", "--filter", "label=com.docker.compose.project.working_dir=" + ROOT,
                   "--filter", "label=com.docker.compose.service=" + service)
    return found.splitlines()[0] if found else ""


# ── 資料庫 ──

class Db:
    def __init__(self):
        self.container = os.environ.get("COSTSCALE_DB_CONTAINER") or container("db")
        if not self.container:
            raise Stop("找不到正在執行的資料庫容器，什麼都沒有變動。")
        self.cmd = ["docker", "exec", "-i", self.container, "psql", "-X", "-q", "-tA", "-v", "ON_ERROR_STOP=1",
                    "-U", os.environ.get("COSTSCALE_DB_USER", "costscale"),
                    "-d", os.environ.get("COSTSCALE_DB_NAME", "costscale")]
        self.lock_proc = None

    def query(self, sql, **params):
        """回傳第一列的 JSON，沒有任何列時是 None。參數在 SQL 裡寫成 :'名稱'，由 psql 加引號。"""
        args = [a for k, v in params.items() for a in ("-v", "%s=%s" % (k, v))]
        r = subprocess.run(self.cmd + args, input=sql, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           encoding="utf-8", timeout=30, creationflags=NO_WINDOW)
        if r.returncode != 0:
            raise RuntimeError(r.stderr.strip()[:300])
        out = r.stdout.strip()
        return json.loads(out.splitlines()[0]) if out else None

    def lock(self, name):
        """跟儀表板搶同一把鎖。鎖跟著這條連線走，程式怎麼結束都會放開。"""
        p = subprocess.Popen(self.cmd + ["-v", "name=costscale-key:" + name], stdin=subprocess.PIPE,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, encoding="utf-8",
                             creationflags=NO_WINDOW)
        self.lock_proc = p
        timer = threading.Timer(20, p.kill)
        timer.start()
        try:
            p.stdin.write("BEGIN;\nSET LOCAL lock_timeout = '5s';\n"
                          "SELECT pg_advisory_xact_lock(hashtextextended(:'name', 0));\n\\echo @@locked\n")
            p.stdin.flush()
            for line in p.stdout:
                if line.strip() == "@@locked":
                    return
        finally:
            timer.cancel()
        raise Stop("等不到這個軟體的鎖：儀表板可能正在處理它的金鑰，或資料庫沒有回應。什麼都沒有變動，請過一分鐘再試。")

    def still_locked(self):
        return self.lock_proc is not None and self.lock_proc.poll() is None

    def unlock(self):
        p = self.lock_proc
        if p is None:
            return
        try:
            p.stdin.close()
            p.wait(timeout=5)
        except Exception:
            p.kill()


KEY_JSON = """SELECT json_build_object('token', token, 'alias', key_alias, 'models', models, 'aliases', aliases,
  'max_budget', max_budget) FROM "LiteLLM_VerificationToken" """


# ── 閘道 ──

class GatewayError(Exception):
    """status 是 None＝沒有回應，閘道有沒有處理不得而知。"""

    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


class Gateway:
    def __init__(self, env):
        self.key = env.get("LITELLM_MASTER_KEY", "")
        self.url = os.environ.get("COSTSCALE_GATEWAY_URL", "")
        if not self.url:
            cid = container("litellm")
            port = docker("port", cid, "4000/tcp") if cid else ""
            if not port:
                raise Stop("找不到正在執行的閘道容器，什麼都沒有變動。")
            self.url = "http://" + port.splitlines()[0]

    def call(self, path, body=None):
        req = urllib.request.Request(
            self.url + path, method="GET" if body is None else "POST",
            data=None if body is None else json.dumps(body).encode(),
            headers={"Authorization": "Bearer " + self.key, "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise GatewayError("HTTP %d %s" % (e.code, e.read().decode("utf-8", "replace")[:300]), e.code)
        except (OSError, ValueError) as e:
            raise GatewayError("沒有正常回應：%s" % e)


# ── 流程 ──

def issue(name, description, force, db, gw):
    """回傳 (金鑰, 要告訴使用者的話)。"""
    app = db.query("""SELECT json_build_object('id', a.id, 'status', a.status, 'vkey', a.vkey_id,
        'retired', COALESCE(a.retired_vkey_ids, '{}'), 'limit', a.hard_limit_usd, 'vertex', a.vertex_passthrough,
        'subs', ARRAY(SELECT s.sub_model FROM costscale.app_subscriptions s WHERE s.app_id = a.id ORDER BY 1))
        FROM costscale.apps a WHERE a.name = :'name'""", name=name)
    if app and app["status"] != "active":
        raise Stop("「%s」已經封存，不能再發金鑰。請換一個名稱。" % name, 3)
    old_id = (app or {}).get("vkey") or ""
    if old_id and not force:
        raise Stop("「%s」已經有金鑰了（末四碼 ...%s）。\n金鑰無法重新取回；要重發請加 --force，舊鑰會被撤銷。"
                   % (name, old_id[-4:]), 2)
    app = app or {"id": None, "retired": [], "limit": None, "vertex": False, "subs": []}

    old = db.query(KEY_JSON + "WHERE token = :'t'", t=old_id) if old_id else None
    if db.query(KEY_JSON + "WHERE key_alias = :'name' AND token <> :'t' LIMIT 1", name=name, t=old_id):
        raise Stop("閘道上有另一把金鑰也叫「%s」，名稱不能重複，什麼都沒有變動。\n"
                   "請到儀表板的「軟體」頁操作，那裡會判斷它能不能清掉。" % name)

    limit = app["limit"]
    spent = 0
    if limit is not None:
        # 本月（台北）花費要連舊金鑰一起算，否則換一次金鑰，上限就重新算起。
        spent = db.query("""SELECT to_json(COALESCE(SUM("spend"), 0)::float8) FROM "LiteLLM_SpendLogs"
            WHERE "api_key" IN (SELECT json_array_elements_text(:'keys'::json))
              AND "startTime" >= date_trunc('month', now() AT TIME ZONE 'Asia/Taipei')
                                 AT TIME ZONE 'Asia/Taipei' AT TIME ZONE 'UTC'""",
                         keys=json.dumps([k for k in [old_id] + app["retired"] if k]))

    try:
        names, sub_names = gateway_names(gw.call("/model/info"))
    except GatewayError as e:
        raise Stop("讀不到閘道的模型清單，什麼都沒有變動。原因：%s" % e)
    disabled = disabled_names()
    models = allowed_models(old["models"] if old else None, names, sub_names, app["subs"], app["vertex"],
                            # 讀不到時一個都不拿掉，留著不存在的名稱沒有害處
                            (old["models"] if old else []) if disabled is None else disabled)
    # 空清單在閘道的意思是「全部放行」，絕對不能送出去
    if not models:
        raise Stop("閘道上沒有任何模型可以開放，什麼都沒有變動。")

    retired_alias = "%s-retired-%d-%s" % (name, datetime.datetime.now().timestamp() * 1000, secrets.token_hex(4))
    issue_id = secrets.token_hex(16)
    find_new = lambda: db.query(KEY_JSON + "WHERE metadata->>'costscale_issue_id' = :'i'", i=issue_id)

    def give_up(reason, silent=False):
        """收回新金鑰、舊金鑰改回原名，再照實際情況回報。silent＝閘道沒有回應，說不定晚幾秒才做完。"""
        notes = []
        try:
            left = find_new()
            if silent and not left:
                time.sleep(3)
                left = find_new()
            if left:
                gw.call("/key/delete", {"keys": [left["token"]]})
            elif silent:
                notes.append("閘道沒有回應，晚一點才發出金鑰的話，下次操作時會自動清掉。")
        except Exception:
            notes.append("這次產生的新金鑰沒有確認收回。過兩分鐘到儀表板對這個軟體再操作一次，會自動清掉。")
        if old:
            try:
                gw.call("/key/update", {"key": old_id, "key_alias": old["alias"] or name})
            except Exception:
                notes.append("舊金鑰在閘道上的名稱停在「%s」，不影響使用。" % retired_alias)
            notes.append("舊金鑰沒有撤銷，照常可用。")
        raise Stop("沒有發出新金鑰：%s\n%s" % (reason, "".join(notes)))

    try:
        if old:
            gw.call("/key/update", {"key": old_id, "key_alias": retired_alias})
        body = {
            "key_alias": name,
            "models": models,
            "aliases": (old or {}).get("aliases") or {},
            "metadata": {
                "app": name, "rotatedFrom": old_id or None, "costscale_issue_id": issue_id,
                "costscale_issued_at": db.query("SELECT to_json(clock_timestamp())"), "costscale_seed_spend": spent,
            },
        }
        if limit is not None:
            body.update(max_budget=float(limit), budget_duration="1mo")
        if spent:
            body["spend"] = spent
        new_key = gw.call("/key/generate", body).get("key")
        found = find_new()
        if not new_key or not found:
            give_up("閘道沒有回傳可以用的金鑰。")
        same_limit = found["max_budget"] is None if limit is None else (
            found["max_budget"] is not None and abs(found["max_budget"] - float(limit)) < 0.00005)
        if set(found["models"] or []) != set(models) or not same_limit:
            give_up("限制沒有完整套上新金鑰。")
        if not db.still_locked():
            give_up("跟資料庫的連線中途斷了。")
        params = {"name": name, "new": found["token"], "old": old_id, "descr": description}
        # 新舊寫在同一句：舊金鑰沒記進 retired_vkey_ids 的話，換鑰前的花費會對不回這個軟體，而且沒有任何錯誤訊息。
        if app["id"] is None:
            saved = db.query("""INSERT INTO costscale.apps (name, description, vkey_id, status, acl_synced_at)
                VALUES (:'name', NULLIF(:'descr', ''), :'new', 'active', now()) RETURNING to_json(id)""", **params)
        else:
            saved = db.query("""UPDATE costscale.apps SET vkey_id = :'new', acl_synced_at = now(), acl_error = NULL,
                  description = COALESCE(NULLIF(:'descr', ''), description),
                  retired_vkey_ids = CASE WHEN :'old' = '' OR :'old' = ANY(retired_vkey_ids) THEN retired_vkey_ids
                                          ELSE array_append(retired_vkey_ids, :'old') END
                WHERE name = :'name' AND status = 'active' AND COALESCE(vkey_id, '') = :'old'
                RETURNING to_json(id)""", **params)
        if saved is None:
            give_up("這個軟體在這段時間被另一次操作改過了。")
    except GatewayError as e:
        give_up("閘道%s" % e, silent=e.status is None or e.status >= 500)
    except (RuntimeError, subprocess.TimeoutExpired) as e:
        # 斷線時可能其實寫進去了：那就不能把正在用的新金鑰刪掉
        try:
            now = db.query("SELECT to_json(COALESCE(vkey_id, '')) FROM costscale.apps WHERE name = :'name'", name=name)
            now_new = find_new()
        except Exception:
            raise Stop("資料庫沒有回應，不確定有沒有發成功。請到儀表板的「軟體」頁看「%s」，再按一次「重新簽發金鑰」。" % name)
        if not (now_new and now == now_new["token"]):
            give_up("寫不進資料庫（%s）。" % e)

    notes = ["已套上可用模型 %d 個%s。" % (len(models), "，跟舊金鑰一樣" if old else "")]
    if limit is not None:
        notes.append("每月硬上限 US$%s，本月已花的 US$%.4f 有帶過來。" % (limit, spent))
    if old_id and not old:
        notes.append("舊金鑰早就不在閘道上，查不到它原本能用哪些模型，所以用預設清單。請到儀表板重新設定可用模型。")
    if not app["subs"]:
        notes.append("訂閱通道（sub-*）沒有開放，要開放請到儀表板的「軟體」頁。")
    # 最後才撤舊的。撤不掉只是多留一把，順序反過來會變成兩把都沒有。
    if old:
        try:
            gw.call("/key/delete", {"keys": [old_id]})
            notes.append("舊金鑰已撤銷，歷史用量仍算在「%s」。" % name)
        except GatewayError as e:
            notes.append("！舊金鑰沒有確認撤銷（%s），在閘道上的名稱是 %s，請人工確認。" % (e, retired_alias))
    return new_key, notes


def public_gateway(env, gw):
    """顯示用的對外網址。讀不到就顯示本機的。"""
    # 舊版寫進 .env 的名字是 GATEWAY_PUBLIC_URL
    url = env.get("PUBLIC_GATEWAY_URL") or env.get("GATEWAY_PUBLIC_URL") or ""
    if not url:
        cid = container("dashboard")
        url = docker("exec", cid, "printenv", "PUBLIC_GATEWAY_URL") if cid else ""
    return (url or gw.url).rstrip("/")


def main(argv):
    if not 1 <= len(argv) <= 2:
        raise Stop(USAGE)
    name, second = argv[0], argv[1] if len(argv) == 2 else ""
    force = second == "--force"
    if not re.fullmatch(r"[a-zA-Z0-9._-]{1,60}", name) or name.startswith("-"):
        raise Stop("錯誤：軟體名稱只能用英數與 . _ -，長度 1 到 60，不能用 - 開頭。\n" + USAGE)
    env = read_env()
    db, gw = Db(), Gateway(env)
    try:
        db.lock(name)
        key, notes = issue(name, "" if force else second, force, db, gw)
    except RuntimeError as e:
        raise Stop("讀不到資料庫，什麼都沒有變動。原因：%s" % e)
    finally:
        db.unlock()
    url, line = public_gateway(env, gw), "=" * 52
    print("\n".join([
        "", line, " 軟體：" + name, " 虛擬金鑰（只顯示這一次，請立刻存好）：", "", "   " + key, "",
        " 用法：", "   Gemini 原生：" + url, "   OpenAI 相容：" + url + "/v1", "",
        " 可用模型（即時查詢）：", "   curl -s -H 'Authorization: Bearer 你的金鑰' %s/v1/models" % url, line, "",
        "已登記進儀表板的「軟體」清單，用量會算在「%s」名下。" % name, *notes]))


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    try:
        main(sys.argv[1:])
    except Stop as e:
        print(e, file=sys.stderr)
        sys.exit(e.code)
