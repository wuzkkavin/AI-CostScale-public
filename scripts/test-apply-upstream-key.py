#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
scripts/apply-upstream-key.py 讀寫 .env 的驗證。全部用暫存資料夾裡的假 .env，不碰正式檔案與閘道。
執行：python -I scripts/test-apply-upstream-key.py
（npm test 也會跑到，見 dashboard/tests/apply-upstream-key.test.mjs。）

讀取的預期值不是憑印象寫的：2026-12-27 用 docker compose v5.6.1 的 docker compose config 逐項跑出來。
要重新對照：python -I scripts/test-apply-upstream-key.py --compose（要有 docker，不會啟動任何容器）
"""
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

for stream in (sys.stdout, sys.stderr):
    stream.reconfigure(encoding="utf-8")

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = tempfile.mkdtemp(prefix="apply-key-env-")
os.environ["COSTSCALE_ROOT"] = ROOT
os.environ["COSTSCALE_NO_RESTART"] = "1"
spec = importlib.util.spec_from_file_location("apply_key", os.path.join(HERE, "apply-upstream-key.py"))
ak = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ak)
os.makedirs(ak.SPOOL)

NOT_UTF8 = b"\xa4\xa4\xa4\xe5"   # 用 Big5 存檔的中文
BOM = b"\xef\xbb\xbf"

# (說明, .env 的內容, compose 讀到的 K)。None 代表 compose 沒有讀到 K
READS = [
    ("一般寫法", b"K=v1234\n", "v1234"),
    ("前面加 export", b"export K=v1234\n", "v1234"),
    ("export 後面是 Tab", b"export\tK=v1234\n", "v1234"),
    ("等號兩邊有空格", b"K = v1234\n", "v1234"),
    ("用冒號", b"K: v1234\n", "v1234"),
    ("冒號後面沒有空格", b"K:v1234\n", "v1234"),
    ("export 加冒號", b"export K: v1234\n", "v1234"),
    ("行首縮排", b"  K=v1234\n", "v1234"),
    ("檔頭有 BOM", BOM + b"K=v1234\n", "v1234"),
    ("檔頭有 BOM 又有 export", BOM + b"export K=v1234\n", "v1234"),
    ("前面有不是 UTF-8 的註解", b"# " + NOT_UTF8 + b"\nK=v1234\n", "v1234"),
    ("前面有不是 UTF-8 的值", b"Z=" + NOT_UTF8 + b"\nK=v1234\n", "v1234"),
    ("後面有不是 UTF-8 的註解", b"K=v1234\n# " + NOT_UTF8 + b"\n", "v1234"),
    ("Windows 換行", b"K=v1234\r\nL=w\r\n", "v1234"),
    ("最後一行沒有換行", b"K=v1234", "v1234"),
    ("行尾註解", b"K=v1234 # note\n", "v1234"),
    ("Tab 後面的 # 不算註解", b"K=v1234\t# note\n", "v1234\t# note"),
    ("黏著的 # 不算註解", b"K=v1234#note\n", "v1234#note"),
    ("等號後面直接是 # 也不算註解", b"K= # note\n", "# note"),
    ("雙引號", b'K="v1234"\n', "v1234"),
    ("單引號", b"K='v1234'\n", "v1234"),
    ("冒號加引號", b'K: "v1234"\n', "v1234"),
    ("引號後面有註解", b'K="v1234" # note\nL=w\n', "v1234"),
    ("引號後面緊接註解", b"K='v1234'# note\nL=w\n", "v1234"),
    ("引號裡的 #", b'K="v12 #34"\n', "v12 #34"),
    ("引號只在中間", b'K=ab"cd"\n', 'ab"cd"'),
    ("雙引號的跳脫", b'K="a\\"b\\\\c\\nd\\$e\\qf"\n', 'a"b\\c\nd$e\\qf'),
    ("單引號的跳脫", b"K='a\\'b\\\\c\\nd$L'\nL=w\n", "a'b\\\\c\\nd$L"),
    ("引號裡換行", b'K="line1\nline2"\nL=w\n', "line1\nline2"),
    ("引號裡換行，Windows 換行", b'K="line1\r\nline2"\r\nL=w\r\n', "line1\r\nline2"),
    ("同一行兩筆", b'L="w" K=v1234\n', "v1234"),
    ("值裡有等號", b"K=v12=34==\n", "v12=34=="),
    ("值裡有冒號", b"K=v12: 34\n", "v12: 34"),
    ("引用另一個變數", b"L=w\nK=${L}\n", "w"),
    ("引用沒設定的變數", b"K=v$NOPE\n", "v"),
    ("引用時給預設值", b"K=${NOPE:-dflt}\n", "dflt"),
    ("最後面單獨一個 $", b"K=v1234$\n", "v1234$"),
    ("$$ 是一個 $", b"L=w\nK=v$$L$$\n", "v$L$"),
    ("三個 $ 接名稱", b"L=w\nK=v$$$L\n", "v$w"),
    ("雙引號裡的 $$", b'L=w\nK="v$$L"\n', "v$L"),
    ("單引號裡的 $$ 不動", b"K='v$$L$1'\n", "v$$L$1"),
    ("$ 後面是數字", b"K=v$12$3\n", "v$12$3"),
    ("雙引號裡 $ 後面是數字", b'K="v$12"\n', "v$12"),
    ("$$ 後面是數字", b"K=v$$1\n", "v$1"),
    ("$ 後面是中文", "K=v$值\n".encode("utf-8"), "v$值"),
    ("$ 後面是符號", b"K=v$-$.$/\n", "v$-$.$/"),
    ("跳脫的 $ 接 $名稱", b'L=w\nK="v\\$$L"\n', "v$w"),
    ("名稱後面接中文", "L=w\nK=v$L值\n".encode("utf-8"), "vw值"),
    ("預設值只在沒設定時用", b"E=\nK=v${E-d}${E:-d}\n", "vd"),
    ("有設定才換成別的", b"L=w\nE=\nK=v${L:+a}${E:+b}${E+c}${NOPE+d}\n", "vac"),
    ("一定要有值的寫法", b"L=w\nK=v${L:?x}\n", "vw"),
    ("預設值裡再引用一次", b"L=w\nK=v${NOPE:-${L}}${L:-${NOPE:-z}}\n", "vww"),
    ("值後面有全形空格", "K=v1234　\n".encode("utf-8"), "v1234"),
    ("不斷行空格", "K\u00a0=\u00a0v1234\n".encode("utf-8"), "v1234"),
    ("寫了兩次，後面那次算數", b"K=first\nK=second\n", "second"),
    ("寫了兩次，後面那次留空", b"K=first\nK=\n", ""),
    ("留空", b"K=\nL=w\n", ""),
    ("留空，後面有空格", b"K=   \nL=w\n", ""),
    ("空的雙引號", b'K=""\nL=w\n', ""),
    ("空的單引號", b"K=''\nL=w\n", ""),
    ("引號裡只有空白", b'K="   "\nL=w\n', "   "),
    ("用冒號留空", b"K:\nL=w\n", ""),
    ("只有名稱", b"K\nL=w\n", None),
    ("整行註解", b"#K=v1234\n # K=v\nL=w\n", None),
    ("名稱前面黏著 export", b"exportK=v1234\nL=w\n", None),
    ("單獨一行中文", "說明文字\nK=v1234\n".encode("utf-8"), "v1234"),
]

passed = 0


def ok(name):
    global passed
    passed += 1
    print("  通過  " + name)


def put(data):
    with open(ak.ENV_PATH, "wb") as f:
        f.write(data)


def got():
    with open(ak.ENV_PATH, "rb") as f:
        return f.read()


def unstamp(data):
    return re.sub(rb"\d{8}-\d{6}", b"T", data)


def compose_value(data):
    """docker compose 真的讀到什麼。config 只解析，不會啟動容器。"""
    put(data)
    with open(os.path.join(ROOT, "docker-compose.yml"), "w", encoding="utf-8") as f:
        f.write("services:\n  a:\n    image: x\n    env_file: [.env]\n")
    r = subprocess.run(["docker", "compose", "config", "--format", "json"], cwd=ROOT, capture_output=True,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    assert r.returncode == 0, r.stderr.decode("utf-8", "replace")
    v = (json.loads(r.stdout.decode("utf-8"))["services"]["a"].get("environment") or {}).get("K")
    return v if v is None else v.replace("$$", "$")   # config 的輸出會把 $ 寫成 $$


def test_read():
    wrong = []
    for name, data, want in READS:
        put(data)
        have = ak.env_pairs_all().get("K")
        if have != want:
            wrong.append("%s：讀到 %r，應該是 %r" % (name, have, want))
        elif ak.env_has("K") != (want is not None):
            wrong.append("%s：env_has 不對" % name)
    assert not wrong, "\n".join(wrong)
    ok("讀 .env：%d 種寫法都跟 docker compose 讀到的一樣" % len(READS))


def test_same_block():
    """讀 .env 的那一段在每支腳本裡要一字不差，不然改了一支、另一支會繼續讀錯。"""
    def block(name):
        with open(os.path.join(HERE, name), encoding="utf-8") as f:
            return re.search(r"# ── 讀 \.env ──\n.*?# ── 讀 \.env 結束 ──\n", f.read(), re.S).group(0)
    mine = block("apply-upstream-key.py")
    names = re.findall(r"[\w-]+\.py", mine.split("這一段在", 1)[1].split("\n", 1)[0])
    assert len(names) >= 3 and all(block(n) == mine for n in names), names
    ok("讀 .env 的那一段在 %s 裡一字不差" % "、".join(names))


def test_tails():
    with open(ak.CFG_PATH, "w", encoding="utf-8") as f:
        f.write("".join("  api_key: os.environ/%s\n" % k for k in ("A1", "B1", "C1", "D1", "E1", "F1", "G1")))
    put(BOM + b"A1=aaaa1111\nexport B1=bbbb2222 # x\nC1 = 'cccc3333'\n# " + NOT_UTF8
        + b"\nD1: dddd4444\nE1=\"\"\nF1='  '\nG1=\nOTHER=zzzz9999\n")
    ak.write_tails()
    with open(os.path.join(ak.SPOOL, "_tails.json"), encoding="utf-8") as f:
        tails = json.load(f)["tails"]
    assert tails == {"A1": "1111", "B1": "2222", "C1": "3333", "D1": "4444"}, tails
    ok("尾碼表：填好的都有，沒填的（留空、空引號、只有空白）與設定檔沒用到的都不列")
    os.remove(ak.ENV_PATH)
    assert ak.env_pairs() == {}
    ok("讀不到 .env：尾碼表是空的，不會中斷")


def test_comment_out():
    cases = [
        ("一般寫法", b"A=1\nK=v\nB=2\n", b"A=1\n# [T X] K=v\nB=2\n"),
        ("export", b"A=1\nexport K=v\nB=2\n", b"A=1\n# [T X] export K=v\nB=2\n"),
        ("空格與冒號", b"K = v\nB=2\nK: w\n", b"# [T X] K = v\nB=2\n# [T X] K: w\n"),
        ("BOM 與 Windows 換行", BOM + b"K=v\r\nB=2\r\n", BOM + b"# [T X] K=v\r\nB=2\r\n"),
        ("不是 UTF-8 的行原樣留著", b"# " + NOT_UTF8 + b"\nK=v # " + NOT_UTF8 + b"\n",
         b"# " + NOT_UTF8 + b"\n# [T X] K=v # " + NOT_UTF8 + b"\n"),
        ("引號裡換行", b'K="a\r\nb" # c\r\nB=2\r\n', b'# [T X] K="a\r\n# b" # c\r\nB=2\r\n'),
        ("同一行還有別的設定", b'A="1" K="v" B=2\n', b'A="1" \n# [T X] K="v"\n B=2\n'),
        ("名稱只有前半相同的不動", b"K2=a\nK=v\nXK=b\n", b"K2=a\n# [T X] K=v\nXK=b\n"),
        ("沒有換行結尾", b"A=1\nK=v", b"A=1\n# [T X] K=v"),
    ]
    for name, before, want in cases:
        put(before)
        others = {k: v for k, v in ak.env_pairs_all().items() if k != "K"}
        assert ak.comment_out_env("K") is True, name
        have = unstamp(got())
        assert have == want.replace(b"X]", "由儀表板移除]".encode("utf-8")), (name, have)
        assert ak.env_pairs_all() == others and not ak.env_has("K"), name
    ok("移除：%d 種寫法都只把那一筆變成註解，其他位元組不變" % len(cases))
    put(b"#K=v\r\nA=1\n")
    assert ak.comment_out_env("K") is False and got() == b"#K=v\r\nA=1\n"
    ok("移除：沒有這個變數時檔案不動")


def test_append():
    note = "# groq 由儀表板新增（T）".encode("utf-8")
    cases = [
        ("一般", b"A=1\n", b"A=1\n\n" + note + b"\nK=v1\n"),
        ("最後一行沒有換行", b"A=1", b"A=1\n" + note + b"\nK=v1\n"),
        ("Windows 換行", b"A=1\r\nB=2\r\n", b"A=1\r\nB=2\r\n\r\n" + note + b"\r\nK=v1\r\n"),
        ("有不是 UTF-8 的行", b"# " + NOT_UTF8 + b"\nA=1\n", b"# " + NOT_UTF8 + b"\nA=1\n\n" + note + b"\nK=v1\n"),
    ]
    for name, before, want in cases:
        put(before)
        ak.append_env("groq", "K", "v1")
        assert unstamp(got()) == want, (name, got())
        assert ak.env_pairs_all()["K"] == "v1", name
    put(b"A=1\n")
    ak.append_env("groq", "K", "v$1$$A$")
    assert ak.env_pairs_all()["K"] == "v$1$$A$"
    ok("新增：金鑰裡有 $ 也讀得回原樣")
    ok("新增：沿用原本的換行，原有內容一個位元組都不變")


def test_mode():
    if os.name == "nt":
        print("  略過  檔案權限（Windows 沒有這種權限）")
        return
    for before, want in ((0o600, 0o600), (0o640, 0o640), (0o644, 0o640)):
        for change in (lambda: ak.comment_out_env("K"), lambda: ak.append_env("groq", "N", "v")):
            put(b"K=v\n")
            os.chmod(ak.ENV_PATH, before)
            change()
            assert os.stat(ak.ENV_PATH).st_mode & 0o777 == want, oct(before)
    ok("檔案權限：照舊，只收掉其他人的讀取權")


try:
    if sys.argv[1:] == ["--compose"]:
        bad = [(n, compose_value(d), w) for n, d, w in READS if compose_value(d) != w]
        assert not bad, bad
        ok("docker compose 的讀法跟這裡寫的 %d 項預期值一致" % len(READS))
    else:
        test_read()
        test_same_block()
        test_tails()
        test_comment_out()
        test_append()
        test_mode()
    print("全部通過（%d 項）" % passed)
finally:
    shutil.rmtree(ROOT, ignore_errors=True)
