#!/usr/bin/env python3
"""套用「新增上游金鑰」的請求（2026-09-07）。由主機端 cron 每分鐘跑一次。

為什麼是這個架構
---------------
儀表板是對外的網頁應用。要讓它自己改 .env、改 litellm-config.yaml、重啟容器，
最直接的做法是把 docker socket 掛進去——**那等於讓一個對外的網頁應用可以
控制整台機器上所有容器**，代價不成比例。

所以改成：儀表板只寫一個「待套用」檔到 spool 目錄（它唯一多拿到的權限），
主機端這支腳本每分鐘檢查、套用、重啟、驗證、失敗回滾。
儀表板永遠碰不到 docker，也碰不到 .env 本身。

為什麼用文字插入而不是 YAML 讀寫
-------------------------------
`litellm-config.yaml` 裡有大量的說明註解，那些註解是這個專案最有價值的資產之一
（為什麼某個模型走 Vertex、為什麼 rpm 設成這個數字、踩過什麼坑）。
**任何 YAML 函式庫做 load→dump 都會把註解整份丟掉。**
所以這裡在目標 model_name 的最後一筆之後做**純文字插入**，其餘一個字都不動。

契約
----
spool 目錄： /opt/costscale/spool/upstream-keys/
  <id>.json         儀表板寫，權限 600，含明文金鑰，**套用後立刻刪除**
  <id>.status.json  本腳本寫，權限 644，不含金鑰，儀表板讀它顯示結果

請求格式：
  {"id","provider","modelName","envVar","key","backendModel","rpm","pricingType"}

狀態格式：
  {"id","state":"applied|failed","message","at","envVar","modelName"}
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime

# COSTSCALE_ROOT 讓這支能拿「正式檔案的副本」在別的目錄測，不必碰正式機。
# 沒設就是正式路徑。測試時另外設 COSTSCALE_NO_RESTART=1 就不會真的動容器。
ROOT = os.environ.get("COSTSCALE_ROOT", "/opt/costscale")
NO_RESTART = os.environ.get("COSTSCALE_NO_RESTART") == "1"
SPOOL = os.path.join(ROOT, "spool", "upstream-keys")
ENV_PATH = os.path.join(ROOT, ".env")
CFG_PATH = os.path.join(ROOT, "litellm-config.yaml")
COMPOSE = ["docker", "compose", "-f", os.path.join(ROOT, "docker-compose.yml"),
           "-f", os.path.join(ROOT, "docker-compose.vps.yml")]
# **是 4400 不是 4000。** docker-compose.vps.yml 把閘道發佈在 127.0.0.1:4400；
# 主機的 4000 不一定是閘道，也會是別的網站（單頁式網站任何 GET 都回 200 HTML）。
# 2026-09-07 到 09-10 這裡寫的是 4000，於是「重啟後驗證、失敗就回滾」
# 一直在檢查 app-a，**從來沒有真正驗過閘道**——9/7 的回滾測試用的是
# COSTSCALE_FORCE_FAIL，所以沒抓到。2026-09-10 做硬上限的端到端時，
# POST 打到 4000 回「Cannot POST」才發現。
# 可用 COSTSCALE_GATEWAY_URL 覆寫（賣給別人時埠不一定一樣）。
GATEWAY = os.environ.get("COSTSCALE_GATEWAY_URL", "http://127.0.0.1:4400")
HEALTH = GATEWAY + "/health/liveliness"
LOG = os.path.join(ROOT, "spool", "apply-upstream-key.log")

ENV_VAR_RE = re.compile(r"^[A-Z][A-Z0-9_]{2,60}$")
PROVIDERS = {
    # provider → litellm 的 model 前綴
    "gemini": "gemini/",
    "openai": "openai/",
    "anthropic": "anthropic/",
    "groq": "groq/",
    "openrouter": "openrouter/",
}


def log(msg):
    line = "%s %s" % (datetime.now().strftime("%Y-%m-%d %H:%M:%S"), msg)
    try:
        os.makedirs(os.path.dirname(LOG), exist_ok=True)
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass
    print(line)


def write_status(req_id, state, message, extra=None):
    p = os.path.join(SPOOL, req_id + ".status.json")
    d = {"id": req_id, "state": state, "message": message,
         "at": datetime.now().astimezone().isoformat()}
    if extra:
        d.update(extra)
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False)
    os.replace(tmp, p)
    os.chmod(p, 0o644)


def stamp():
    return datetime.now().strftime("%Y%m%d-%H%M%S")


def backup(path):
    b = "%s.bak-%s" % (path, stamp())
    shutil.copy2(path, b)
    return b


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
    """整份 .env。不是 UTF-8 的位元組原樣留著，寫回去時一個都不會變。"""
    with open(ENV_PATH, "rb") as f:
        return f.read().decode("utf-8", "surrogateescape")


def env_newline(text):
    return "\r\n" if text.count("\r\n") * 2 > text.count("\n") else "\n"


def env_pairs():
    """回「設定檔真的有引用」的那些環境變數的 變數名→值。只在記憶體用。

    **不要用「值長什麼樣」來判斷是不是金鑰。** 第一版寫死
    `AIza`／`sk-`／`gsk_` 開頭，結果 2026-09 之後新建的 Google 金鑰是
    `AQ.A` 開頭（AI Studio 換過格式），整批被漏掉、尾碼表上看不到。
    改成從 `litellm-config.yaml` 反查 `os.environ/XXX`——
    **閘道要用哪些變數，設定檔自己就寫著，不必猜。**
    """
    wanted = set()
    try:
        with open(CFG_PATH, encoding="utf-8") as f:
            wanted = set(re.findall(r"os\.environ/([A-Z][A-Z0-9_]*)", f.read()))
    except Exception:
        pass
    # 沒填的（含只有空白的）不列，儀表板看到缺了就知道是沒填
    return {k: v for k, v in env_pairs_all().items() if k in wanted and v.strip()}


def env_has(name):
    return any(k == name for k, _v, _s, _e in env_entries(read_env()))


def next_free(name):
    """`GEMINI_FREE_KEY_6` 已存在時，算出下一個沒被用的編號。
    失敗訊息只說「已存在」等於把人丟在原地——要告訴他改用哪一個。"""
    m = re.match(r"^(.*?)(\d+)$", name)
    if not m:
        return None
    prefix, n = m.group(1), int(m.group(2))
    for i in range(n + 1, n + 50):
        if not env_has("%s%d" % (prefix, i)):
            return "%s%d" % (prefix, i)
    return None


def write_tails():
    """把每一把金鑰的尾 4 碼寫給儀表板看。

    為什麼要有這個：儀表板沒有掛 `.env`（刻意的），所以它只知道變數名、
    不知道那把金鑰長什麼樣。使用者的回饋是
    「每一組金鑰都沒有出現尾碼，也不知道哪支是哪支，他說失敗我也沒辦法知道要換哪支」——
    要去 Google 後台停用一把，得先認得出是哪一把，而人認的是尾碼。

    只寫**尾 4 碼**，不是完整值。檔名以 `_` 開頭，套用迴圈會跳過它。
    """
    try:
        tails = {k: v[-4:] for k, v in env_pairs().items()}
        p = os.path.join(SPOOL, "_tails.json")
        tmp = p + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"tails": tails, "at": datetime.now().astimezone().isoformat()}, f)
        os.replace(tmp, p)
        os.chmod(p, 0o644)
    except Exception as e:
        log("寫 _tails.json 失敗：%s" % e)


def is_boundary(lines, i):
    """這一行是不是上一筆條目的結尾：下一個同層條目、頂層的鍵，或後面那一段的標題註解。

    註解要往下看：`  # ══ Vertex AI ══` 屬於後面那一段；但註解底下還接著縮排更深的內容時，
    它只是夾在條目中間的備註。當成結尾的話，條目會被切成兩半，後半段會接到前一筆去（2026-12-23）。
    """
    ln = lines[i]
    if re.match(r"^  - ", ln) or re.match(r"^[^\s#]", ln):
        return True
    if not re.match(r"^ {0,3}#", ln):
        return False
    for nxt in lines[i + 1:]:
        if nxt.strip() and not nxt.lstrip().startswith("#"):
            return not re.match(r"^ {4}", nxt)
    return True


def find_last_entry_of_group(lines, model_name):
    """回傳該 model_name 最後一筆條目的結束行索引（不含），找不到回 None。

    條目的樣子（兩格縮排的 `- model_name:` 開頭，直到下一個同層 `-` 或非縮排行）。
    """
    starts = []
    for i, ln in enumerate(lines):
        if re.match(r"^  - model_name:\s*['\"]?%s['\"]?\s*$" % re.escape(model_name), ln.rstrip()):
            starts.append(i)
    if not starts:
        return None
    last = starts[-1]
    j = last + 1
    while j < len(lines):
        ln = lines[j]
        if ln.strip() == "":
            j += 1
            continue
        # 註解也要當邊界，少了這一條，移除時會把後面那段的標題一起刪掉。
        if is_boundary(lines, j):
            break
        j += 1
    # 把結尾的空行留在下一塊
    while j - 1 > last and lines[j - 1].strip() == "":
        j -= 1
    return j


def build_entry(req):
    """組出要插入的 YAML 片段。縮排與既有條目一致（兩格）。"""
    out = []
    out.append("  - model_name: %s\n" % req["modelName"])
    out.append("    litellm_params:\n")
    out.append("      model: %s\n" % req["backendModel"])
    out.append("      api_key: os.environ/%s\n" % req["envVar"])
    if req.get("rpm"):
        out.append("      rpm: %d\n" % int(req["rpm"]))
    if req.get("pricingType"):
        out.append("    model_info:\n")
        out.append("      pricing_type: %s\n" % req["pricingType"])
    return out


def model_name_of(lines, start):
    m = re.match(r"^  - model_name:\s*['\"]?([^'\"\s]+)", lines[start])
    return m.group(1) if m else None


def find_entries_by_env(lines, env_var):
    """找出所有掛著「api_key: os.environ/<env_var>」的條目，回 [(起, 迄), ...]。

    一筆條目從 `  - model_name:` 開始，到下一個同層 `  - ` 或頂層行之前結束。
    **一定要回全部、不能只回第一筆。** 實測 `GROQ_KEY_1` 同時掛在 `groq-fast`
    與 `groq-large` 兩筆底下——只刪第一筆的話，另一筆會繼續指著一個已經被
    註解掉的環境變數，LiteLLM 拿到空金鑰，變成間歇性 401。

    **不用 YAML 讀寫**，理由同插入那一段：註解不能掉。
    """
    target = "os.environ/%s" % env_var
    hits = []
    for i, ln in enumerate(lines):
        s = ln.strip()
        # 註解掉的行（含停用的模型）不算。算進去的話，往上找開頭會找到前一筆還在用的，刪錯。
        if s.startswith("#"):
            continue
        if "api_key" in s and s.endswith(target):
            hits.append(i)

    spans = []
    for hit in hits:
        start = hit
        while start >= 0 and not re.match(r"^  - model_name:", lines[start]):
            start -= 1
        if start < 0:
            continue
        end = hit + 1
        while end < len(lines):
            ln = lines[end]
            if ln.strip() == "":
                end += 1
                continue
            if is_boundary(lines, end):
                break
            end += 1
        # 把緊鄰的空行一起帶走，不要留下越刪越多的空白
        while end - 1 > start and lines[end - 1].strip() == "":
            end -= 1
        # 名字要在「起點往前擴去吃空行」之前先取，
        # 擴完之後 lines[start] 是空白行，取出來會是 None。
        name = model_name_of(lines, start)
        while start - 1 >= 0 and lines[start - 1].strip() == "":
            start -= 1
        spans.append((start, end, name or "?"))
    return spans


def count_group(lines, model_name):
    return sum(1 for ln in lines
               if re.match(r"^  - model_name:\s*['\"]?%s['\"]?\s*$" % re.escape(model_name),
                           ln.rstrip()))


def comment_out_env(name):
    """把 `.env` 裡設定 NAME 的每一行改成註解，**不是刪掉**。其他行、換行格式都不動。

    為什麼保留值：移除是為了讓閘道不要再用這把金鑰，不是為了銷毀它。
    留著（註解掉、檔案權限照舊）代表按錯了還救得回來——
    真正要作廢是去供應商後台停用，那件事這支腳本做不到也不該做。
    同一個名稱寫了兩次就兩筆都要處理：只動一筆的話，另一筆會繼續生效。
    回傳有沒有真的動到。
    """
    text = read_env()
    nl = env_newline(text)
    spans = [(s, e) for k, _v, s, e in env_entries(text) if k == name]
    for start, end in reversed(spans):
        before = text[text.rfind("\n", 0, start) + 1:start].strip("\ufeff \t")
        after = text[end:].split("\n", 1)[0].strip()
        text = "".join([
            text[:start],
            nl if before else "",       # 同一行前面還有別的設定
            "# [%s 由儀表板移除] " % stamp(),
            text[start:end].replace("\n", "\n# "),   # 引號裡可以換行，每一行都要變成註解
            nl if after and not after.startswith("#") else "",
            text[end:],
        ])
    if spans:
        write_env(text.encode("utf-8", "surrogateescape"), "wb")
    return bool(spans)


def write_env(data, mode):
    """原地寫入，擁有者不變；權限照舊，只收掉「其他人」的部分。"""
    with open(ENV_PATH, mode) as f:
        f.write(data)
    os.chmod(ENV_PATH, os.stat(ENV_PATH).st_mode & 0o770)


def append_env(provider, name, key):
    nl = env_newline(read_env())
    # .env 裡的 $ 是引用變數，金鑰本身有 $ 時要寫成 $$ 才讀得回原樣
    write_env(nl.join(["", "# %s 由儀表板新增（%s）" % (provider, stamp()), "%s=%s" % (name, key.replace("$", "$$")), ""])
              .encode("utf-8"), "ab")


def gateway_ok(timeout_s=90):
    """等閘道活過來。"""
    # 測試用的縫：回滾路徑是這支腳本最危險也最需要驗的一段，
    # 但要在正式機上真的驗它，得先把閘道弄壞——那是不能接受的代價。
    # 這個旗標讓「套用之後閘道沒活過來」可以在副本上重現，不必動正式機。
    if os.environ.get("COSTSCALE_FORCE_FAIL") == "1":
        return False
    if NO_RESTART:
        return True
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        # 只看狀態碼不夠：佔著這個埠的若是別的服務（見 HEALTH 的註解），
        # 它一樣回 200。LiteLLM 的存活端點回的是 "I'm alive!"，要看到它才算。
        r = subprocess.run(["curl", "-s", "-m", "5", "-w", "\n%{http_code}", HEALTH],
                           capture_output=True, text=True)
        body, _, code = r.stdout.rpartition("\n")
        if code.strip() == "200" and "alive" in body.lower():
            return True
        time.sleep(3)
    return False


def restart_gateway():
    """讓閘道重新載入設定。

    **必須是 --force-recreate，不能只有 up -d**（2026-09-21 踩到，L-253）。
    `docker compose up -d` 只比對「服務定義」有沒有變；設定檔是 bind mount，
    改了它不算服務定義變動，於是 compose 回 up-to-date、容器動都沒動，
    新設定完全沒生效。

    實際後果：使用者在畫面上把 gemini-studio-paid 換成 3.5-flash，
    套用後的驗證發現閘道仍指向 2.5-flash，於是整批回滾——
    他看到的是「改完切頁回來又恢復了」。

    新增／移除金鑰那兩條路徑不會踩到，因為它們同時改 .env（環境變數屬於服務定義），
    所以 compose 本來就會重建。但那是巧合，不是設計——一個永遠正確的方法
    勝過兩個要挑對的方法。代價是每次多幾秒停機，而介面本來就警告過會重啟。
    """
    if NO_RESTART:
        log("（測試模式）略過重啟閘道")
        return
    subprocess.run(COMPOSE + ["up", "-d", "--force-recreate", "litellm"], cwd=ROOT,
                   capture_output=True, text=True, timeout=300)


BACKEND_RE = re.compile(r"^[a-z][a-z0-9_]*/[A-Za-z0-9._\-/:]+$")

CATALOG_PROVIDER = {
    "vertex_ai": "vertex", "gemini": "gemini", "groq": "groq", "openrouter": "openrouter",
    "openai": "openai", "anthropic": "anthropic", "deepseek": "deepseek", "xai": "xai",
}


def find_entries_by_group(lines, model_name):
    """該 model_name 的所有條目 [(起, 迄)]。邊界規則與 find_entries_by_env 相同。"""
    spans = []
    pat = r"^  - model_name:\s*['\"]?%s['\"]?\s*$" % re.escape(model_name)
    for i, ln in enumerate(lines):
        if not re.match(pat, ln.rstrip()):
            continue
        end = i + 1
        while end < len(lines):
            x = lines[end]
            if x.strip() == "":
                end += 1
                continue
            if is_boundary(lines, end):
                break
            end += 1
        spans.append((i, end))
    return spans


def env_pairs_all():
    """整份 .env 的 變數名→值。只在記憶體用，不寫出去。讀不到時是空的。"""
    try:
        return {k: v for k, v, _s, _e in env_entries(read_env())}
    except Exception:
        return {}


def catalog_has(backend):
    """新目標在供應商型錄裡存不存在。型錄抓不到回 None（不擋，但要講）。

    型錄是 fetch-upstream-models.py 每 6 小時寫的 _models.json。
    有它就擋得掉打錯字這種最常見的失誤——指到一個不存在的型號，
    設定檔看起來完全正常，要等有人真的呼叫才會 404。
    """
    try:
        with open(os.path.join(SPOOL, "_models.json"), encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return None
    head, _, rest = backend.partition("/")
    prov = CATALOG_PROVIDER.get(head)
    if not prov:
        return None
    p = data.get("providers", {}).get(prov)
    if not p:
        return None
    models = p.get("models", [])
    return rest in models or backend in models


def gateway_backend_of(model_name):
    """閘道現在真的把這個部署名打到哪一支。問不到回 None。

    **這一步不能省**（2026-09-21 的教訓）：改完設定檔重啟，只看健康檢查 200
    是不夠的。那天我以為三項修改都上線了，實際上容器根本沒被重建、
    閘道還在跑舊設定，而所有冒煙測試在舊設定下也會過。
    要驗的是「改動本身生效了嗎」，不是「服務還活著嗎」。
    """
    if NO_RESTART:
        return None
    key = env_pairs_all().get("LITELLM_MASTER_KEY")
    if not key:
        return None
    r = subprocess.run(["curl", "-s", "-m", "10", GATEWAY + "/model/info",
                        "-H", "Authorization: Bearer " + key],
                       capture_output=True, text=True)
    try:
        data = json.loads(r.stdout)
    except Exception:
        return None
    for m in data.get("data", []):
        if m.get("model_name") == model_name:
            return (m.get("litellm_params") or {}).get("model")
    return None


def find_model_list_end(lines):
    """`model_list:` 這個區段在第幾行結束（不含）。找不到回 None。

    規則：從 `model_list:` 往下走，遇到**頂層的鍵**（行首非空白、非註解、含冒號）就停。
    最後把結尾的空行與緊鄰的註解留給下一段——那些註解通常是下一段的標題，
    不是前一筆部署的尾巴（移除功能也踩過同一個邊界問題）。
    """
    start = None
    for i, ln in enumerate(lines):
        if re.match(r"^model_list:\s*$", ln.rstrip()):
            start = i
            break
    if start is None:
        return None
    end = len(lines)
    for j in range(start + 1, len(lines)):
        ln = lines[j]
        if re.match(r"^[A-Za-z_][A-Za-z0-9_]*:", ln):
            end = j
            break
    while end - 1 > start and (lines[end - 1].strip() == "" or re.match(r"^ {0,3}#", lines[end - 1])):
        end -= 1
    return end


def build_new_group(req):
    """全新的模型組。與 build_entry 的差別只有多一行說明，讓人知道這是誰加的。"""
    out = ["\n",
           "  # %s 由儀表板新增的模型組\n" % stamp()]
    out += build_entry(req)
    return out


def set_price_lines(lines, spans, in_cost, out_cost):
    """把每一筆條目的 model_info 補上（或移除）自訂單價。

    為什麼是每百萬換算成每 token：LiteLLM 的欄位是 input_cost_per_token，
    但人看到的價目表都是「每百萬」。換算放在最靠近使用者的那一層做過一次就好，
    存進設定檔的是 LiteLLM 認得的形式。
    """
    out = list(lines)
    for start, end in sorted(spans, reverse=True):
        block = out[start:end]
        # 先把舊的兩行拿掉，再決定要不要寫新的
        block = [b for b in block
                 if not re.match(r"^\s+(input|output)_cost_per_token:\s", b)]
        if in_cost is None:
            out[start:end] = block
            continue
        has_info = any(re.match(r"^\s+model_info:\s*$", b) for b in block)
        if has_info:
            for k, b in enumerate(block):
                if re.match(r"^\s+model_info:\s*$", b):
                    block.insert(k + 1, "      input_cost_per_token: %s\n" % in_cost)
                    block.insert(k + 2, "      output_cost_per_token: %s\n" % out_cost)
                    break
        else:
            block.append("    model_info:\n")
            block.append("      input_cost_per_token: %s\n" % in_cost)
            block.append("      output_cost_per_token: %s\n" % out_cost)
        out[start:end] = block
    return out


def process_price(req_id, req):
    """替某個部署填自訂單價（2026-09-21）。

    起因：「C6 沒看到可以填價格的地方」。
    LiteLLM 內建的價目表涵蓋大多數公開模型，但**自架模型與剛出的型號沒有**，
    那時花費會記成 0——對一個以「看得到花多少錢」為賣點的東西，記 0 比記錯更糟，
    因為它看起來很正常。

    單價傳進來是「每百萬 token 的美元」，寫進設定檔時換算成 LiteLLM 的每 token。
    傳 null 代表清掉自訂單價，回去用 LiteLLM 內建的。
    """
    model_name = (req.get("modelName") or "").strip()
    if not model_name or "*" in model_name:
        write_status(req_id, "failed", "部署名不合法：%s" % model_name)
        return

    def parse(v):
        if v is None or v == "":
            return None
        f = float(v)
        if f < 0:
            raise ValueError("單價不能是負數")
        return f

    try:
        in_m = parse(req.get("inputPerMTok"))
        out_m = parse(req.get("outputPerMTok"))
    except Exception as e:
        write_status(req_id, "failed", "單價不合法：%s" % e, {"modelName": model_name})
        return
    if (in_m is None) != (out_m is None):
        write_status(req_id, "failed",
                     "輸入與輸出單價要嘛都填、要嘛都不填。只填一邊會讓另一邊悄悄用內建價目，"
                     "兩者混用算出來的數字沒有意義。", {"modelName": model_name})
        return

    with open(CFG_PATH, encoding="utf-8") as f:
        lines = f.readlines()
    spans = find_entries_by_group(lines, model_name)
    if not spans:
        write_status(req_id, "failed", "設定檔裡沒有叫 %s 的部署。" % model_name,
                     {"modelName": model_name})
        return

    in_cost = None if in_m is None else repr(in_m / 1_000_000)
    out_cost = None if out_m is None else repr(out_m / 1_000_000)

    cfg_bak = backup(CFG_PATH)
    log("[%s] 設單價 %s：每百萬 %s／%s（%d 處）備份：%s"
        % (req_id, model_name, in_m, out_m, len(spans), os.path.basename(cfg_bak)))

    try:
        new_lines = set_price_lines(lines, spans, in_cost, out_cost)
        with open(CFG_PATH, "w", encoding="utf-8") as f:
            f.writelines(new_lines)

        try:
            import yaml  # noqa
            with open(CFG_PATH, encoding="utf-8") as f:
                doc = yaml.safe_load(f)
            hit = [m for m in (doc.get("model_list") or []) if m.get("model_name") == model_name]
            if len(hit) != len(spans):
                raise ValueError("改完之後 %s 的條目數不對（%d ≠ %d）" % (model_name, len(hit), len(spans)))
            for m in hit:
                got = (m.get("model_info") or {}).get("input_cost_per_token")
                if in_cost is None and got is not None:
                    raise ValueError("清除失敗，還留著 input_cost_per_token")
                if in_cost is not None and got is None:
                    raise ValueError("寫入失敗，沒有 input_cost_per_token")
        except ImportError:
            log("[%s] 沒有 pyyaml，略過語法預檢" % req_id)

        log("[%s] 重啟閘道…" % req_id)
        restart_gateway()
        if not gateway_ok():
            raise RuntimeError("閘道重啟後 90 秒內沒有回到健康狀態")

        msg = ("已清除 %s 的自訂單價，改用 LiteLLM 內建價目。" % model_name if in_cost is None
               else "已把 %s 的單價設為每百萬 token 輸入 %s、輸出 %s 美元（共 %d 處）。"
                    % (model_name, in_m, out_m, len(spans)))
        write_status(req_id, "applied", msg + "閘道已重啟。", {"modelName": model_name})
        log("[%s] 設單價成功：%s" % (req_id, model_name))

    except Exception as e:
        log("[%s] 設單價失敗，回滾：%s" % (req_id, e))
        try:
            shutil.copy2(cfg_bak, CFG_PATH)
            restart_gateway()
            ok = gateway_ok()
            msg = "設單價失敗已回滾（閘道%s）：%s" % ("已恢復" if ok else "**仍不健康，要人工處理**", e)
        except Exception as e2:
            msg = "設單價失敗且回滾也失敗，要人工處理：%s ／ 回滾錯誤：%s" % (e, e2)
        write_status(req_id, "failed", msg, {"modelName": model_name})


def process_retarget(req_id, req):
    """把某個部署名改成打另一支後端模型（2026-09-21）。

    用途：供應商把模型下架或宣告停用時，在儀表板上換掉，不必 ssh 進來改檔案。

    語意是「這個名字底下的每一筆都改」。像 gemini-flash-free 有五把金鑰輪替，
    五筆指著同一支模型，只改一筆會變成一半新一半舊——那是最難查的狀態：
    有時候成功有時候失敗，而且兩次呼叫的答案品質還不一樣。

    四道擋：名字要存在、新目標格式要對、不能是萬用、不能跟現在一樣。
    另外拿供應商型錄核對新目標存不存在（型錄抓不到就只警告不擋）。
    """
    model_name = (req.get("modelName") or "").strip()
    backend = (req.get("backendModel") or "").strip()
    if not model_name or "*" in model_name:
        write_status(req_id, "failed", "部署名不合法：%s" % model_name)
        return
    if not BACKEND_RE.match(backend) or "*" in backend:
        write_status(req_id, "failed",
                     "新的後端模型要寫成「供應商/型號」，例如 vertex_ai/gemini-3.8-flash，"
                     "而且不能含萬用字元。收到的是：%s" % backend,
                     {"modelName": model_name})
        return

    with open(CFG_PATH, encoding="utf-8") as f:
        lines = f.readlines()
    spans = find_entries_by_group(lines, model_name)
    if not spans:
        write_status(req_id, "failed", "設定檔裡沒有叫 %s 的部署。" % model_name,
                     {"modelName": model_name})
        return

    targets = []   # (行索引, 舊值, 縮排)
    for start, end in spans:
        for i in range(start, end):
            m = re.match(r"^(\s+)model:\s*(\S+)\s*$", lines[i])
            if m:
                targets.append((i, m.group(2), m.group(1)))
                break
    if not targets:
        write_status(req_id, "failed", "%s 的條目裡找不到 model: 那一行。" % model_name,
                     {"modelName": model_name})
        return

    olds = {old for _i, old, _ind in targets}
    if olds == {backend}:
        write_status(req_id, "failed",
                     "%s 本來就已經指向 %s，沒有要改的。" % (model_name, backend),
                     {"modelName": model_name})
        return

    known = catalog_has(backend)
    if known is False:
        write_status(req_id, "failed",
                     "供應商的模型清單裡沒有 %s。打錯字的話設定檔看起來完全正常，"
                     "要等有人真的呼叫才會 404，所以這裡先擋下來。" % backend,
                     {"modelName": model_name})
        return
    note = "（沒有供應商型錄可核對，新目標未經驗證）" if known is None else ""

    cfg_bak = backup(CFG_PATH)
    log("[%s] 換模型 %s：%s → %s（%d 處）備份：%s"
        % (req_id, model_name, "、".join(sorted(olds)), backend, len(targets),
           os.path.basename(cfg_bak)))

    try:
        for i, _old, indent in targets:
            lines[i] = "%smodel: %s\n" % (indent, backend)
        with open(CFG_PATH, "w", encoding="utf-8") as f:
            f.writelines(lines)

        try:
            import yaml  # noqa
            with open(CFG_PATH, encoding="utf-8") as f:
                doc = yaml.safe_load(f)
            hit = [m for m in (doc.get("model_list") or []) if m.get("model_name") == model_name]
            if len(hit) != len(spans):
                raise ValueError("改完之後 %s 的條目數不對（%d ≠ %d）"
                                 % (model_name, len(hit), len(spans)))
            for m in hit:
                if (m.get("litellm_params") or {}).get("model") != backend:
                    raise ValueError("改完之後還有條目沒指向 %s" % backend)
        except ImportError:
            log("[%s] 沒有 pyyaml，略過語法預檢" % req_id)

        log("[%s] 重啟閘道…" % req_id)
        restart_gateway()
        if not gateway_ok():
            raise RuntimeError("閘道重啟後 90 秒內沒有回到健康狀態")

        live = gateway_backend_of(model_name)
        if live is not None and live != backend:
            raise RuntimeError("閘道重啟後 %s 仍然指向 %s，設定沒有生效" % (model_name, live))

        write_status(req_id, "applied",
                     "已把 %s 從 %s 改成 %s（共 %d 處）並重啟閘道，閘道確認已生效。%s"
                     % (model_name, "、".join(sorted(olds)), backend, len(targets), note),
                     {"modelName": model_name, "backendModel": backend})
        log("[%s] 換模型成功：%s → %s" % (req_id, model_name, backend))

    except Exception as e:
        log("[%s] 換模型失敗，回滾：%s" % (req_id, e))
        try:
            shutil.copy2(cfg_bak, CFG_PATH)
            restart_gateway()
            ok = gateway_ok()
            msg = "換模型失敗已回滾（閘道%s）：%s" % ("已恢復" if ok else "**仍不健康，要人工處理**", e)
        except Exception as e2:
            msg = "換模型失敗且回滾也失敗，要人工處理：%s ／ 回滾錯誤：%s" % (e, e2)
        write_status(req_id, "failed", msg, {"modelName": model_name, "backendModel": backend})


# 停用模型時加在每一行最前面。儀表板的 lib/keys-disabled.ts 用同一個字串認。
DISABLED_PREFIX = "#~off "
MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{1,79}$")


def disabled_body(line):
    """停用的行拿掉前綴之後的內容；不是停用的行回 None。空行的前綴會被編輯器去掉行尾空白，也要認。"""
    if line.startswith(DISABLED_PREFIX):
        return line[len(DISABLED_PREFIX):]
    return "\n" if line.rstrip() == DISABLED_PREFIX.rstrip() else None


def find_disabled_blocks(lines, model_name):
    """某個模型被停用的條目 [(起, 迄)]。一筆從停用的「- model_name:」開始，到下一筆或沒有前綴的行為止。"""
    spans = []
    start = None
    for i in range(len(lines) + 1):
        body = disabled_body(lines[i]) if i < len(lines) else None
        head = model_name_of([body], 0) if body is not None else None
        if start is not None and (body is None or head):
            spans.append((start, i))
            start = None
        if head == model_name:
            start = i
    return spans


def gateway_model_names():
    """閘道現在有哪些模型名稱。問不到回 None，不能當成一個都沒有。"""
    if NO_RESTART:
        return None
    key = env_pairs_all().get("LITELLM_MASTER_KEY")
    if not key:
        return None
    r = subprocess.run(["curl", "-s", "-m", "10", GATEWAY + "/model/info",
                        "-H", "Authorization: Bearer " + key],
                       capture_output=True, text=True)
    try:
        data = json.loads(r.stdout)["data"]
    except Exception:
        return None
    return {m.get("model_name") for m in data}


def mentions(node, name):
    """設定的某一段裡，有沒有任何一個鍵或值剛好等於這個名稱。"""
    if isinstance(node, dict):
        return any(k == name or mentions(v, name) for k, v in node.items())
    if isinstance(node, list):
        return any(mentions(v, name) for v in node)
    return node == name


def backends_in(lines, spans):
    """這幾筆條目打的實際模型。"""
    found = re.findall(r"^\s+model:\s*['\"]?([^'\"\s]+)", "".join(
        (disabled_body(ln) or "") if ln.startswith("#") else ln for s, e in spans for ln in lines[s:e]), re.M)
    return set(found)


def split_config(yaml, text, name):
    """設定的內容 → (名稱是 name 的筆數, 其餘全部)。其餘的用來確認沒有動到別人。"""
    doc = yaml.safe_load(text) or {}
    models = doc.get("model_list") or []
    rest = dict(doc, model_list=[m for m in models if m.get("model_name") != name])
    return len(models) - len(rest["model_list"]), rest


def process_toggle(req_id, req, enable):
    """停用或重新啟用一個模型名稱（2026-12-23）。

    停用是把設定檔那幾段逐行加上註解前綴，不刪除，原地留著，所以啟用能一字不差地還原。
    """
    word = "啟用" if enable else "停用"
    name = str(req.get("modelName") or "").strip()
    extra = {"modelName": name}
    if not MODEL_RE.match(name):
        write_status(req_id, "failed", "模型名稱不合法：%s" % name)
        return
    # 沒有它就沒辦法確認「備援有沒有用到」與「有沒有動到別的模型」，寧可不做。
    try:
        import yaml
    except ImportError:
        write_status(req_id, "failed",
                     "主機缺少檢查設定檔的套件，沒有改動。在主機執行 sudo apt install python3-yaml 之後再送一次。", extra)
        return
    with open(CFG_PATH, encoding="utf-8") as f:
        lines = f.readlines()
    try:
        _count, rest = split_config(yaml, "".join(lines), name)
    except Exception as e:
        write_status(req_id, "failed", "設定檔現在就讀不出來，沒有改動：%s" % e, extra)
        return
    live = find_entries_by_group(lines, name)
    off = find_disabled_blocks(lines, name)
    note = ""

    if enable:
        if not off:
            write_status(req_id, "failed", "%s 沒有被停用，不用啟用。" % name, extra)
            return
        # 停用期間有人用同一個名稱開了別的模型：放回來會兩家輪流打，計價也不同。
        if live and not backends_in(lines, off) <= backends_in(lines, live):
            write_status(req_id, "failed",
                         "現在已經有另一個也叫 %s 的模型，實際打的不是同一個。先在「模型」把那一個換成同一個模型，再啟用這一個。" % name, extra)
            return
        # 停用期間移除過的金鑰，啟用後只會一直失敗，所以那幾筆留著不開。
        ready, missing = [], []
        for start, end in off:
            envs = re.findall(r"os\.environ/([A-Z][A-Z0-9_]*)", "".join(lines[start:end]))
            gone = [e for e in envs if not env_has(e)]
            missing += gone
            if not gone:
                ready.append((start, end))
        if not ready:
            write_status(req_id, "failed",
                         "%s 用的金鑰（%s）已經移除，啟用之後打不通。請改用「新增供應商金鑰」建立。"
                         % (name, "、".join(sorted(set(missing)))), extra)
            return
        if missing:
            note = "金鑰 %s 已經移除，沒有放回來。" % "、".join(sorted(set(missing)))
        spans = ready
        want = len(live) + len(ready)
    else:
        if not live:
            write_status(req_id, "failed",
                         "%s 本來就停用了。" % name if off else "設定檔裡沒有叫 %s 的模型。" % name, extra)
            return
        others = [i for i, ln in enumerate(lines)
                  if re.match(r"^  - model_name:", ln) and model_name_of(lines, i) != name]
        if not others:
            write_status(req_id, "failed", "%s 是最後一個模型，停用之後閘道就沒有東西可用了。" % name, extra)
            return
        if any(mentions(rest.get(k), name) for k in ("router_settings", "litellm_settings")):
            write_status(req_id, "failed",
                         "設定檔的 router_settings 或 litellm_settings 還有用到 %s（備援或別名），"
                         "要先在主機上改掉才能停用。" % name, extra)
            return
        # 條目後面的空行不算在內
        spans = []
        for start, end in live:
            while lines[end - 1].strip() == "":
                end -= 1
            spans.append((start, end))
        want = 0

    for start, end in spans:
        for i in range(start, end):
            # 停用時中間的空行也要加，還原時才接得起來
            lines[i] = disabled_body(lines[i]) if enable else DISABLED_PREFIX + lines[i]
    # 寫進去之前先確認：這個模型的筆數對，其他設定一個字都沒變。
    try:
        got, after = split_config(yaml, "".join(lines), name)
        if got != want:
            raise ValueError("筆數不對（%d ≠ %d）" % (got, want))
        if after != rest:
            raise ValueError("會動到別的設定")
    except Exception as e:
        write_status(req_id, "failed",
                     "設定檔裡 %s 那一段的寫法比較特別，沒辦法自動%s，沒有改動。請在主機上手動改。原因：%s" % (name, word, e), extra)
        return

    cfg_bak = backup(CFG_PATH)
    log("[%s] %s模型 %s（%d 筆）備份：%s" % (req_id, word, name, len(spans), os.path.basename(cfg_bak)))
    try:
        with open(CFG_PATH, "w", encoding="utf-8") as f:
            f.writelines(lines)

        log("[%s] 重啟閘道…" % req_id)
        restart_gateway()
        if not gateway_ok():
            raise RuntimeError("閘道重啟後 90 秒內沒有回到健康狀態")
        names = gateway_model_names()
        if names is not None and (name in names) != enable:
            raise RuntimeError("閘道重啟後設定沒有生效")

        write_status(req_id, "applied", "已%s %s 並重啟閘道。%s" % (word, name, note), extra)
        log("[%s] %s成功：%s" % (req_id, word, name))
    except Exception as e:
        log("[%s] %s失敗，回滾：%s" % (req_id, word, e))
        try:
            shutil.copy2(cfg_bak, CFG_PATH)
            restart_gateway()
            ok = gateway_ok()
            msg = "%s失敗已回滾（閘道%s）：%s" % (word, "已恢復" if ok else "**仍不健康，要人工處理**", e)
        except Exception as e2:
            msg = "%s失敗且回滾也失敗，要人工處理：%s ／ 回滾錯誤：%s" % (word, e, e2)
        write_status(req_id, "failed", msg, extra)


def process_remove(req_id, req):
    """把一把金鑰移出輪替：設定檔刪掉那一筆條目，`.env` 那一行改成註解。

    兩道擋：
      1. 設定檔裡找不到這個變數 → 不動任何東西。
      2. 這是該模型組的**最後一筆** → 拒絕。刪掉會讓整個模型名從閘道消失，
         所有指名它的呼叫端當場全掛，那不是「移除一把金鑰」這個動作該有的後果。
    """
    env_var = req.get("envVar", "")
    if not ENV_VAR_RE.match(env_var or ""):
        write_status(req_id, "failed", "環境變數名不合法：%s" % env_var)
        return

    with open(CFG_PATH, encoding="utf-8") as f:
        lines = f.readlines()
    spans = find_entries_by_env(lines, env_var)
    if not spans:
        parked = any((disabled_body(ln) or "").strip() == "api_key: os.environ/%s" % env_var for ln in lines)
        write_status(req_id, "failed",
                     ("%s 只用在已停用的模型，不能在畫面上移除，現在也沒有軟體用得到它。要作廢，請到供應商後台停用這把金鑰。" if parked
                      else "設定檔裡沒有掛 %s 的條目，沒有東西可以移除。") % env_var,
                     {"envVar": env_var})
        return

    # 這把金鑰掛在哪幾個模型組、各要拿掉幾筆
    groups = {}
    for _start, _end, g in spans:
        groups[g] = groups.get(g, 0) + 1
    # 任何一組會被清空就整批拒絕。少一個模型的後果遠大於少一把金鑰。
    for g, n in groups.items():
        if count_group(lines, g) <= n:
            write_status(req_id, "failed",
                         "%s 是模型組 %s 的最後一把，移掉的話這個模型會整個從閘道消失，"
                         "所有指名它的呼叫端會立刻失敗。先新增一把再回來移這把。"
                         % (env_var, g),
                         {"envVar": env_var, "modelName": g})
            return
    model_name = "、".join(sorted(groups))

    env_bak = backup(ENV_PATH)
    cfg_bak = backup(CFG_PATH)
    log("[%s] 移除 %s（%s）備份：%s / %s"
        % (req_id, env_var, model_name, os.path.basename(env_bak), os.path.basename(cfg_bak)))

    try:
        # 由後往前刪，否則刪了前面那一段之後，後面那一段的索引就不對了
        kept = list(lines)
        for start, end, _g in sorted(spans, reverse=True):
            kept = kept[:start] + kept[end:]
        with open(CFG_PATH, "w", encoding="utf-8") as f:
            f.writelines(kept)
        try:
            import yaml  # noqa
            with open(CFG_PATH, encoding="utf-8") as f:
                doc = yaml.safe_load(f)
            names = [m.get("model_name") for m in (doc.get("model_list") or [])]
            for g in groups:
                if g not in names:
                    raise ValueError("刪除之後 %s 整組不見了" % g)
            for m in (doc.get("model_list") or []):
                if "os.environ/%s" % env_var in str(m):
                    raise ValueError("刪除之後 %s 還在設定檔裡" % env_var)
        except ImportError:
            log("[%s] 沒有 pyyaml，略過語法預檢" % req_id)

        commented = comment_out_env(env_var)

        log("[%s] 重啟閘道…" % req_id)
        restart_gateway()
        if not gateway_ok():
            raise RuntimeError("閘道重啟後 90 秒內沒有回到健康狀態")

        write_status(req_id, "applied",
                     "已把 %s 移出 %s（共 %d 筆）並重啟閘道。%s"
                     % (env_var, model_name, len(spans),
                        ".env 那一行已改成註解（值留著，按錯救得回來）。"
                        if commented else ".env 裡本來就沒有這個變數。"),
                     {"envVar": env_var, "modelName": model_name})
        log("[%s] 移除成功：%s" % (req_id, env_var))

    except Exception as e:
        log("[%s] 移除失敗，回滾：%s" % (req_id, e))
        try:
            shutil.copy2(env_bak, ENV_PATH)
            os.chmod(ENV_PATH, 0o600)
            shutil.copy2(cfg_bak, CFG_PATH)
            restart_gateway()
            ok = gateway_ok()
            msg = "移除失敗已回滾（閘道%s）：%s" % ("已恢復" if ok else "**仍不健康，要人工處理**", e)
        except Exception as e2:
            msg = "移除失敗且回滾也失敗，要人工處理：%s ／ 回滾錯誤：%s" % (e, e2)
        write_status(req_id, "failed", msg, {"envVar": env_var, "modelName": model_name})


def process(req_path):
    req_id = os.path.basename(req_path)[:-5]
    try:
        with open(req_path, encoding="utf-8") as f:
            req = json.load(f)
    except FileNotFoundError:
        # 別人先取走了（或被人工清掉）。這不是錯誤，也不該留下一筆看起來很嚇人的失敗紀錄。
        return
    except Exception as e:
        write_status(req_id, "failed", "請求檔讀不到或不是合法 JSON：%s" % e)
        try:
            os.remove(req_path)
        except FileNotFoundError:
            pass
        return

    # 設單價走另一條路：它不碰 .env，只改設定檔的 model_info。
    if req.get("op") == "price":
        try:
            process_price(req_id, req)
        finally:
            try:
                os.remove(req_path)
            except Exception:
                pass
        return

    # 換模型走另一條路：它不碰 .env，只改設定檔裡的 model: 那一行。
    if req.get("op") == "retarget":
        try:
            process_retarget(req_id, req)
        finally:
            try:
                os.remove(req_path)
            except Exception:
                pass
        return

    # 停用與啟用模型：只在設定檔加上或拿掉註解前綴。
    if req.get("op") in ("disable", "enable"):
        try:
            process_toggle(req_id, req, req["op"] == "enable")
        except Exception as e:
            # 沒寫狀態的話，畫面上這筆請求會無聲消失
            write_status(req_id, "failed", "沒有完成，請看主機的紀錄：%s" % e, {"modelName": str(req.get("modelName") or "")})
        finally:
            try:
                os.remove(req_path)
            except Exception:
                pass
        return

    # 移除走另一條路：它不需要 provider／金鑰，擋的條件也完全不同。
    if req.get("op") == "remove":
        try:
            process_remove(req_id, req)
        finally:
            try:
                os.remove(req_path)
            except Exception:
                pass
        return

    # ── 驗證 ──────────────────────────────────────────────────────────
    for k in ("provider", "modelName", "envVar", "key", "backendModel"):
        if not req.get(k):
            write_status(req_id, "failed", "缺少欄位 %s" % k)
            os.remove(req_path)
            return
    if req["provider"] not in PROVIDERS:
        write_status(req_id, "failed", "不支援的供應商：%s" % req["provider"])
        os.remove(req_path)
        return
    if not ENV_VAR_RE.match(req["envVar"]):
        write_status(req_id, "failed", "環境變數名不合法：%s" % req["envVar"])
        os.remove(req_path)
        return
    if env_has(req["envVar"]):
        nf = next_free(req["envVar"])
        tip = ("　下一個沒被用的是 %s，把環境變數名改成它再送一次。" % nf) if nf else ""
        write_status(req_id, "failed",
                     "%s 已經存在於 .env，不覆蓋。%s" % (req["envVar"], tip),
                     {"envVar": req["envVar"], "modelName": req["modelName"]})
        os.remove(req_path)
        return
    if "\n" in req["key"] or "\r" in req["key"] or not req["key"].strip():
        write_status(req_id, "failed", "金鑰含換行或是空的")
        os.remove(req_path)
        return
    if req["key"][0] in "<\"'" or req["key"][-1] in ">\"'":
        write_status(req_id, "failed", "金鑰前後有角括號或引號，只貼值本身")
        os.remove(req_path)
        return

    with open(CFG_PATH, encoding="utf-8") as f:
        lines = f.readlines()
    end = find_last_entry_of_group(lines, req["modelName"])
    new_group = False
    if end is None and find_disabled_blocks(lines, req["modelName"]):
        write_status(req_id, "failed",
                     "%s 是已停用的模型。先在「已停用的模型」按「啟用」，再新增金鑰。" % req["modelName"],
                     {"envVar": req["envVar"], "modelName": req["modelName"]})
        os.remove(req_path)
        return
    if end is None:
        # 開一個新的模型組。
        # 要明確帶 newGroup 才做——打錯既有模型組的名字而默默開一個新的，
        # 結果是那把金鑰永遠不會被輪替到，而且畫面上看起來一切正常。
        if not req.get("newGroup"):
            write_status(req_id, "failed",
                         "設定檔裡找不到模型組 %s。要開新的模型組請在介面上選「新的模型組」。"
                         % req["modelName"])
            os.remove(req_path)
            return
        known = catalog_has(req["backendModel"])
        if known is False:
            write_status(req_id, "failed",
                         "供應商的模型清單裡沒有 %s。打錯字的話設定檔看起來完全正常，"
                         "要等有人真的呼叫才會 404，所以這裡先擋下來。" % req["backendModel"])
            os.remove(req_path)
            return
        end = find_model_list_end(lines)
        if end is None:
            write_status(req_id, "failed", "設定檔裡找不到 model_list: 區段，不敢亂插。")
            os.remove(req_path)
            return
        new_group = True

    # ── 備份 ──────────────────────────────────────────────────────────
    env_bak = backup(ENV_PATH)
    cfg_bak = backup(CFG_PATH)
    log("[%s] 備份：%s / %s" % (req_id, os.path.basename(env_bak), os.path.basename(cfg_bak)))

    try:
        # .env 追加
        append_env(req["provider"], req["envVar"], req["key"])

        # config 插入
        new_lines = (lines[:end] + (build_new_group(req) if new_group else ["\n"] + build_entry(req))
                     + lines[end:])
        with open(CFG_PATH, "w", encoding="utf-8") as f:
            f.writelines(new_lines)

        # YAML 語法先自己驗一次，壞掉就不要驚動閘道
        try:
            import yaml  # noqa
            with open(CFG_PATH, encoding="utf-8") as f:
                doc = yaml.safe_load(f)
            names = [m.get("model_name") for m in (doc.get("model_list") or [])]
            if names.count(req["modelName"]) < 2 and req["modelName"] not in names:
                raise ValueError("插入之後在 model_list 裡找不到 %s" % req["modelName"])
        except ImportError:
            log("[%s] 沒有 pyyaml，略過語法預檢" % req_id)

        log("[%s] 重啟閘道…" % req_id)
        restart_gateway()
        if not gateway_ok():
            raise RuntimeError("閘道重啟後 90 秒內沒有回到健康狀態")

        write_status(req_id, "applied",
                     "已加入 %s 並重啟閘道" % req["modelName"],
                     {"envVar": req["envVar"], "modelName": req["modelName"]})
        log("[%s] 成功：%s → %s" % (req_id, req["envVar"], req["modelName"]))

    except Exception as e:
        log("[%s] 失敗，回滾：%s" % (req_id, e))
        try:
            shutil.copy2(env_bak, ENV_PATH)
            os.chmod(ENV_PATH, 0o600)
            shutil.copy2(cfg_bak, CFG_PATH)
            restart_gateway()
            ok = gateway_ok()
            msg = "套用失敗已回滾（閘道%s）：%s" % ("已恢復" if ok else "**仍不健康，要人工處理**", e)
        except Exception as e2:
            msg = "套用失敗且回滾也失敗，要人工處理：%s ／ 回滾錯誤：%s" % (e, e2)
        write_status(req_id, "failed", msg,
                     {"envVar": req["envVar"], "modelName": req["modelName"]})
    finally:
        # 請求檔含明文金鑰，無論成敗都要刪掉
        try:
            os.remove(req_path)
        except Exception:
            pass


LOCK_PATH = os.path.join(ROOT, "spool", "apply-upstream-key.lock")


def acquire_lock():
    """同一時間只准一個實例在跑。拿不到就回 None，呼叫端直接結束。

    **這不是保險，是必要條件**（2026-09-21 踩到，代價是一次靜默的回滾）：

    cron 每 60 秒跑一次，而一次套用要 50～80 秒（大半在等閘道重啟），
    所以兩個實例重疊是常態不是例外。重疊的後果不是「慢一點」而是**改動被吃掉**：
    每次套用前會備份設定檔、失敗時還原。A 實例套用成功把檔案改成新的，
    B 實例手上拿的是 A 動手前的備份，B 因為別的原因失敗就把整個檔案還原回去——
    A 的成功被默默抹掉，而狀態檔上兩筆都寫著各自的結果，看起來都「正常」。

    實際症狀：畫面說「gemini-flash-free 本來就已經指向 3.8-flash」，
    設定檔裡卻是 2.5-flash。兩句話都是真的，只是中間隔了一次回滾。

    用 O_EXCL 建檔當鎖：這個動作在檔案系統層是原子的，不需要額外套件。
    鎖裡寫 pid 與時間，卡住時看得出是誰。超過 20 分鐘的鎖視為殘留（行程被 kill 了）。
    """
    stale_after = 20 * 60
    try:
        if os.path.exists(LOCK_PATH) and time.time() - os.path.getmtime(LOCK_PATH) > stale_after:
            log("發現殘留的鎖（超過 %d 分鐘），接手" % (stale_after // 60))
            os.remove(LOCK_PATH)
    except Exception:
        pass
    try:
        fd = os.open(LOCK_PATH, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
    except FileExistsError:
        return None
    os.write(fd, ("pid=%d at=%s\n" % (os.getpid(), datetime.now().isoformat())).encode())
    os.close(fd)
    return LOCK_PATH


def release_lock():
    try:
        os.remove(LOCK_PATH)
    except Exception:
        pass


def main():
    if not os.path.isdir(SPOOL):
        return
    if acquire_lock() is None:
        # 安靜地退場。上一輪還在跑，下一分鐘的 cron 會接手，沒有東西會遺失。
        return
    try:
        # 底線開頭的是給儀表板讀的資料檔（_tails.json），不是請求。
        pend = sorted(p for p in os.listdir(SPOOL)
                      if p.endswith(".json")
                      and not p.endswith(".status.json")
                      and not p.startswith("_"))
        for name in pend:
            p = os.path.join(SPOOL, name)
            # 檔案可能在列表之後被清掉（例如人工介入）。不存在就跳過，
            # 不要讓整輪因為一個不見的檔案而中斷——後面還在排隊的會一起被卡住。
            if not os.path.exists(p):
                continue
            process(p)
        # 每輪都刷新尾碼表，這樣手動改過 .env 之後儀表板也跟得上。
        write_tails()
    finally:
        release_lock()


if __name__ == "__main__":
    main()
