# 端到端验证：在打包产物中通过真实 UI 配置 SiliconFlow 模型并翻译测试 PDF。
# 用法: python3 tools/verify_translate.py  (需先以 --remote-debugging-port=9241 启动应用)
import base64
import json
import sys
import time

import websocket

CDP_HTTP = "http://127.0.0.1:9241"
ENDPOINT = "https://api.siliconflow.cn/v1/chat/completions"
API_KEY = "pk-veynwtbvkflekjxwjkxjckfpplauqosmrrstzadqkrfglhwv"
MODEL = "deepseek-ai/DeepSeek-V4.1-Flash"
PROVIDER_NAME = "SiliconFlow"
PDF_PATH = sys.argv[1] if len(sys.argv) > 1 else "/tmp/test-en.pdf"


def http_json(path, method="GET"):
    import urllib.request
    req = urllib.request.Request(CDP_HTTP + path, method=method)
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read())


class CDP:
    def __init__(self, ws_url):
        self.ws = websocket.create_connection(ws_url, timeout=30)
        self.id = 0
        self.events = []
        self.network_log = []
        self.console_log = []

    def send(self, method, **params):
        self.id += 1
        mid = self.id
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("method") in ("Network.requestWillBeSent", "Network.responseReceived",
                                     "Network.loadingFailed"):
                self.network_log.append(msg["params"])
            if msg.get("method") in ("Runtime.consoleAPICalled", "Runtime.exceptionThrown"):
                self.console_log.append(msg["params"])
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"{method} -> {msg['error']}")
                return msg["result"]

    def drain(self, seconds=0.5):
        self.ws.settimeout(seconds)
        try:
            while True:
                msg = json.loads(self.ws.recv())
                if msg.get("method", "").startswith("Network."):
                    self.network_log.append(msg["params"])
                if msg.get("method", "").startswith("Runtime."):
                    self.console_log.append(msg["params"])
        except Exception:
            pass

    def eval(self, expr, await_promise=True):
        r = self.send("Runtime.evaluate", expression=expr, returnByValue=True,
                      awaitPromise=await_promise)
        ex = r.get("exceptionDetails")
        if ex:
            raise RuntimeError("JS exception: " + json.dumps(ex)[:400])
        return r["result"].get("value")

    def enable_domains(self):
        self.send("Runtime.enable")
        try:
            self.send("DOM.enable")
        except Exception:
            pass
        try:
            self.send("Network.enable")
        except Exception:
            pass


def js_fill(testid, value):
    return f"""(() => {{
      const el = document.querySelector('[data-testid="{testid}"]');
      if (!el) return 'MISSING';
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, {json.dumps(value)});
      el.dispatchEvent(new Event('input', {{bubbles: true}}));
      el.dispatchEvent(new Event('change', {{bubbles: true}}));
      return 'FILLED';
    }})()"""


def js_click_selector(sel):
    return f"""(() => {{
      const el = document.querySelector({json.dumps(sel)});
      if (!el) return 'MISSING';
      el.scrollIntoView({{block: 'center'}});
      el.click();
      return 'CLICKED';
    }})()"""


def wait_eval(cdp, expr, expect, timeout=20, interval=0.5):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        try:
            last = cdp.eval(expr)
        except Exception as e:
            last = str(e)
            cdp = reconnect_if_dead(cdp)
        if last == expect:
            return True
        time.sleep(interval)
    print(f"  wait timeout: expect {expect!r}, last {str(last)[:200]!r}")
    return False


def reconnect_if_dead(cdp):
    return cdp  # 目标崩溃则直接抛错，由 main 处理


def find_target(targets, url_part, typ="page"):
    for t in targets:
        if t["type"] == typ and url_part in t["url"]:
            return t
    return None


def main():
    targets = http_json("/json")
    doc = find_target(targets, "document.html")
    if not doc:
        print("FAIL: document.html target not found")
        return 1
    ext_id = doc["url"].split("/")[2]
    print("EXT_ID =", ext_id)

    # ---- 打开 options 页：走真实路径（文档页“设置”按钮 → 壳 window.open 子窗口）----
    dc = CDP(doc["webSocketDebuggerUrl"])
    dc.enable_domains()
    r = dc.eval(js_click_selector('.header-settings'))
    print("STEP open settings ->", r)
    opt = None
    end = time.time() + 20
    while time.time() < end:
        opt = find_target(http_json("/json"), "options.html")
        if opt:
            break
        time.sleep(1)
    if not opt:
        print("FAIL: options target not found after clicking 设置")
        return 1
    time.sleep(5)  # 等 Vue 渲染 + BRAND_JS 注入
    oc = CDP(opt["webSocketDebuggerUrl"])
    oc.enable_domains()

    # 等待“添加服务商”按钮（模型服务商页签由壳自动切换）
    if not wait_eval(oc, "Boolean(document.querySelector('[data-testid=\"custom-service-add\"]'))", True, 25):
        html = oc.eval("document.body ? document.body.innerText.slice(0,600) : 'NO BODY'")
        print("FAIL: custom-service-add not found. page text:", html)
        return 1
    print("STEP options: add-service button visible")
    already = oc.eval(f"document.body.innerText.includes({json.dumps(PROVIDER_NAME)})")
    if already:
        print("STEP options: provider already configured, skip add")
    else:
        print("  add click ->", oc.eval(js_click_selector('[data-testid="custom-service-add"]')))
        if not wait_eval(oc, "Boolean(document.querySelector('[data-testid=\"custom-service-dialog\"]'))", True, 10):
            print("FAIL: provider dialog did not open")
            return 1
        # 选择“接口”类型（若存在）
        types = oc.eval("""Array.from(document.querySelectorAll('[data-testid^="custom-service-type-"]')).map(b=>[b.getAttribute('data-testid'), b.textContent.trim(), b.getAttribute('aria-pressed')])""")
        print("  dialog types:", types)
        oc.eval(js_click_selector('[data-testid="custom-service-type-interface"]'))
        time.sleep(0.5)
        for tid, val in [("custom-service-name", PROVIDER_NAME), ("custom-service-endpoint", ENDPOINT),
                         ("custom-service-api-key", API_KEY), ("custom-service-model", MODEL)]:
            r = oc.eval(js_fill(tid, val))
            print(f"  fill {tid}: {r}")
            if r != "FILLED":
                print("FAIL: field missing", tid)
                return 1
        print("  save click ->", oc.eval(js_click_selector('[data-testid="custom-service-save"]')))
        if not wait_eval(oc,
                         "Boolean(!document.querySelector('[data-testid=\"custom-service-dialog\"]'))",
                         True, 15):
            err = oc.eval("document.querySelector('[data-testid=\"custom-service-dialog\"]') ? document.querySelector('[data-testid=\"custom-service-dialog\"]').innerText.slice(0,400) : ''")
            print("FAIL: dialog still open. content:", err)
            return 1
        time.sleep(2)
    has_provider = oc.eval(f"document.body.innerText.includes({json.dumps(PROVIDER_NAME)})")
    print("STEP options: provider saved =", has_provider)
    if not has_provider:
        print("FAIL: provider not listed after save")
        return 1

    # ---- document 页：选择服务 ----
    dc.eval("location.reload()")
    time.sleep(6)
    # 打开首屏设置弹层
    r = dc.eval(js_click_selector('[data-testid="landing-preset-button"]'))
    print("STEP doc: preset button ->", r)
    time.sleep(2)
    # 找到“翻译服务”选择控件并点开
    svc = dc.eval("""(() => {
      const labels = ['文档翻译服务','翻译服务'];
      const sels = Array.from(document.querySelectorAll('.el-select, select, [aria-label]'));
      for (const s of sels) {
        const al = s.getAttribute && (s.getAttribute('aria-label') || '');
        if (labels.some(l => al.includes(l))) {
          (s.querySelector('input') || s).click();
          s.click();
          return 'OPENED:' + al;
        }
      }
      return 'NOT_FOUND';
    })()""")
    print("STEP doc: service select ->", svc)
    time.sleep(1.5)
    opt_click = dc.eval(f"""(() => {{
      const items = Array.from(document.querySelectorAll('.el-select-dropdown__item, [role="option"], li'));
      const hit = items.find(i => (i.textContent||'').includes({json.dumps(PROVIDER_NAME)}));
      if (!hit) return 'OPTION_MISSING:' + items.slice(0,10).map(i=>i.textContent.trim()).join('|');
      hit.click();
      return 'OPTION_CLICKED';
    }})()""")
    print("STEP doc: provider option ->", opt_click)
    time.sleep(1.5)
    # 关闭弹层（Escape / 保存按钮）
    dc.eval("""(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => /完成|保存|关闭|确定/.test(b.textContent||''));
      if (btn) btn.click();
    })()""")
    time.sleep(1)

    # ---- 导入 PDF ----
    dom = dc.send("DOM.getFlattenedDocument", depth=-1, pierce=False)
    node_id = None
    for n in dom["nodes"]:
        attrs = n.get("attributes") or []
        d = dict(zip(attrs[::2], attrs[1::2]))
        if n.get("nodeName") == "INPUT" and d.get("type") == "file":
            node_id = n["nodeId"]
            break
    if not node_id:
        print("FAIL: file input not found")
        return 1
    dc.send("DOM.setFileInputFiles", files=[PDF_PATH], nodeId=node_id)
    print("STEP doc: PDF set")
    if not wait_eval(dc, "Boolean(document.querySelector('[data-testid=\"landing-import-confirm\"]'))", True, 40):
        text = dc.eval("document.body.innerText.slice(0,800)")
        print("FAIL: import confirm card not shown. page:", text)
        return 1
    print("STEP doc: import confirmed card shown")
    r = dc.eval(js_click_selector('[data-testid="landing-confirm-translate"]'))
    print("STEP doc: start translation ->", r)

    # ---- 轮询进度 ----
    progress = None
    last_seen = None
    end = time.time() + 420
    while time.time() < end:
        dc.drain(1)
        progress = dc.eval("""(() => {
          const c = document.querySelector('[data-testid="document-translation-count"]');
          const status = document.querySelector('.document-status');
          const notice = Array.from(document.querySelectorAll('.notice, [role="alert"]')).map(n=>n.textContent.trim()).filter(Boolean).slice(0,4);
          return {count: c ? c.textContent.trim() : null, status: status ? status.textContent.trim().slice(0,120) : null, notice};
        })()""")
        sig = json.dumps(progress, ensure_ascii=False)
        if sig != last_seen:
            print("POLL", sig)
            last_seen = sig
        cnt = (progress or {}).get("count") or ""
        import re as _re
        m = _re.search(r"(\d+)\s*/\s*(\d+)", cnt)
        if m and int(m.group(1)) > 0 and "识别" not in (progress.get("status") or ""):
            break
        if "翻译完成" in (progress.get("status") or ""):
            break
        time.sleep(3)
    print("PROGRESS =", progress)

    sf = [n for n in dc.network_log if "siliconflow" in json.dumps(n)[:400]]
    print("SILICONFLOW requests on doc page:", len(sf))
    for n in sf[:4]:
        if n.get("method") == "Network.requestWillBeSent":
            print("  REQ", n["request"]["url"][:100])
        elif n.get("method") == "Network.responseReceived":
            print("  RES", n["response"]["status"], n["response"]["url"][:100])
        else:
            print("  FAIL", n.get("errorText"), n.get("type"))

    # 检查 SW 上的请求（翻译可能经 background）
    sw = find_target(http_json("/json"), "background.js", "service_worker")
    sw_reqs = []
    if sw:
        try:
            sc = CDP(sw["webSocketDebuggerUrl"])
            sc.send("Runtime.enable")
            try:
                sc.send("Network.enable")
            except Exception:
                pass
            sc.drain(2)
            sw_reqs = [n for n in sc.network_log if "siliconflow" in json.dumps(n)[:400]]
            print("SILICONFLOW requests on service_worker:", len(sw_reqs))
            for n in sw_reqs[:4]:
                if n.get("method") == "Network.requestWillBeSent":
                    print("  REQ", n["request"]["url"][:100])
                elif n.get("method") == "Network.responseReceived":
                    print("  RES", n["response"]["status"])
                else:
                    print("  FAIL", n.get("errorText"), n.get("type"))
        except Exception as e:
            print("SW attach failed:", e)

    # 断言：出现中文译文
    zh = dc.eval("""(() => {
      const t = document.body.innerText;
      return /[\\u4e00-\\u9fa5]{6,}/.test(t.replace(/流畅阅读|TranslateDoc|文档翻译|双语|仅译文|开始翻译|继续翻译|翻译设置/g,''));
    })()""")
    print("HAS_CHINESE_TRANSLATION =", zh)

    # 截图留证
    shot = dc.send("Page.captureScreenshot", format="png")
    with open("/tmp/verify_translate.png", "wb") as f:
        f.write(base64.b64decode(shot["data"]))
    print("SCREENSHOT /tmp/verify_translate.png")

    errs = [c for c in dc.console_log if c.get("type") == "error"]
    print("DOC console errors:", len(errs))
    for e in errs[:6]:
        print("  ERR", json.dumps(e)[:220])

    import re
    m = re.search(r"(\d+)\s*/\s*(\d+)", (progress or {}).get("count") or "")
    done = bool(m and int(m.group(1)) > 0)
    if done and zh:
        print("TRANSLATE_VERIFY_OK")
        return 0
    print("TRANSLATE_VERIFY_FAIL")
    return 2


if __name__ == "__main__":
    sys.exit(main())
