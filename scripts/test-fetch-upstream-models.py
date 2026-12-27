#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
scripts/fetch-upstream-models.py 讀 .env 的驗證：用假的供應商，金鑰不對就回 400，跟真的一樣。
執行：python -I scripts/test-fetch-upstream-models.py
（npm test 也會跑到，見 dashboard/tests/apply-upstream-key.test.mjs。）
不會連到任何真的供應商，用到的金鑰都是假的。
"""
import contextlib
import importlib.util
import io
import json
import os
import shutil
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

for stream in (sys.stdout, sys.stderr):
    stream.reconfigure(encoding="utf-8")

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = tempfile.mkdtemp(prefix="fetch-models-")
os.environ["COSTSCALE_ROOT"] = ROOT
os.environ["COSTSCALE_VERTEX_SA"] = os.path.join(ROOT, "none.json")
script = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "fetch-upstream-models.py")
spec = importlib.util.spec_from_file_location("fetch_models", script)
fm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fm)

GOOD = "test-good-key-1234"
asked = []


class Provider(BaseHTTPRequestHandler):
    def do_GET(self):
        key = self.headers.get("Authorization", "")[len("Bearer "):]
        asked.append(key)
        good = key == GOOD
        body = json.dumps({"data": [{"id": "demo-model"}]} if good else {"error": "invalid key"}).encode()
        self.send_response(200 if good else 400)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


server = HTTPServer(("127.0.0.1", 0), Provider)
threading.Thread(target=server.serve_forever, daemon=True).start()
fm.FETCHERS = {"openai": lambda k: fm.list_openai_like(k, "http://127.0.0.1:%d/models" % server.server_port)}


def check(data):
    """跑一次，回 (_models.json 裡的 keys, 全部輸出)。"""
    asked.clear()
    with open(fm.ENV_PATH, "wb") as f:
        f.write(data)
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        assert fm.main() == 0
    with open(fm.OUT, encoding="utf-8") as f:
        text = f.read()
    keys = json.loads(text)["keys"]
    keys.pop("VERTEX_SERVICE_ACCOUNT")
    return keys, text + out.getvalue()


try:
    k = GOOD.encode()
    ways = [
        ("一般寫法", b"OPENAI_KEY_1=" + k), ("行尾註解", b"OPENAI_KEY_1=" + k + b" # main"), ("export", b"export OPENAI_KEY_1=" + k),
        ("冒號", b"OPENAI_KEY_1: " + k), ("等號兩邊有空格", b"OPENAI_KEY_1 = " + k), ("引號加註解", b'OPENAI_KEY_1="' + k + b'" # main'),
        ("BOM", b"\xef\xbb\xbfOPENAI_KEY_1=" + k), ("前面有不是 UTF-8 的字", b"# \xa4\xa4\xa4\xe5\nOPENAI_KEY_1=" + k),
        ("Windows 換行", b"OPENAI_KEY_1=" + k + b"\r"), ("寫了兩次，後面那次算數", b"OPENAI_KEY_1=old\nOPENAI_KEY_1=" + k),
        ("引用另一個變數", b"MAIN=" + k + b"\nOPENAI_KEY_1=${MAIN}"),
    ]
    wrong = []
    for name, data in ways:
        try:
            got = check(data + b"\nZ=1\n")[0].get("OPENAI_KEY_1")
            if not got or not got["ok"]:
                wrong.append("%s：%s" % (name, got["error"] if got else "沒有檢查這把金鑰"))
        except Exception as e:
            wrong.append("%s：整支中斷，%s" % (name, type(e).__name__))
    assert not wrong, "\n".join(wrong)
    print("  通過  好的金鑰用 %d 種寫法都檢查通過，不會變成已失效" % len(ways))

    keys, _ = check(b"OPENAI_KEY_1=wrong # x\nOPENAI_KEY_2=" + k + b"\n")
    assert keys["OPENAI_KEY_1"]["error"].startswith("HTTP 400") and keys["OPENAI_KEY_2"]["ok"], keys
    print("  通過  真的錯的金鑰照樣寫 HTTP 400，不影響另一把")

    keys, _ = check(b"OPENAI_KEY_1=\nOPENAI_KEY_2=\"\"\nOPENAI_KEY_3='  '\n#OPENAI_KEY_4=x\n")
    assert keys == {} and asked == [], (keys, asked)
    print("  通過  沒填的（留空、空引號、只有空白、整行註解）不拿去問供應商")

    keys, everything = check(b'OPENAI_KEY_1="secret-part-one\nsecret-part-two"\n')
    assert not keys["OPENAI_KEY_1"]["ok"] and asked == [] and "secret-part" not in everything, everything
    print("  通過  金鑰裡有換行：不送出去，紀錄檔與 _models.json 也不會出現金鑰內容")
    print("全部通過（4 項）")
finally:
    server.shutdown()
    shutil.rmtree(ROOT, ignore_errors=True)
