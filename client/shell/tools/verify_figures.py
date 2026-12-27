# 图表翻译端到端复现/验证：
# 打开 original.pdf → 只翻译第 3 页 → 等待正文+插图翻译完成 → 导出双语 PDF → 落盘 /tmp/dl-fig。
# 用法: python3 tools/verify_figures.py [pdf路径] [页码范围]  (需先以 --remote-debugging-port=9241 启动应用)
import base64
import glob
import json
import os
import re
import sys
import time

import websocket

CDP_HTTP = "http://127.0.0.1:9241"
ENDPOINT = "https://api.siliconflow.cn/v1/chat/completions"
API_KEY = "pk-veynwtbvkflekjxwjkxjckfpplauqosmrrstzadqkrfglhwv"
MODEL = "deepseek-ai/DeepSeek-V4.1-Flash"
PROVIDER_NAME = "SiliconFlow"
PDF_PATH = sys.argv[1] if len(sys.argv) > 1 else "/tmp/original.pdf"
PAGE_RANGE = sys.argv[2] if len(sys.argv) > 2 else "3"
DL_DIR = "/tmp/dl-fig"


def http_json(path, method="GET"):
    import urllib.request
    req = urllib.request.Request(CDP_HTTP + path, method=method)
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read())


class CDP:
    def __init__(self, ws_url):
        self.ws = websocket.create_connection(ws_url, timeout=60)
        self.id = 0
        self.network_log = []
        self.console_log = []

    def send(self, method, **params):
        self.id += 1
        mid = self.id
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("method", "").startswith("Network."):
                self.network_log.append(msg["params"])
            if msg.get("method", "").startswith("Runtime."):
                self.console_log.append(msg["params"])
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"{method} -> {msg['error']}")
                return msg["result"]

    def eval(self, expr, await_promise=True):
        r = self.send("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=await_promise)
        ex = r.get("exceptionDetails")
        if ex:
            raise RuntimeError("JS exception: " + json.dumps(ex)[:400])
        return r["result"].get("value")

    def drain(self, seconds=1.0):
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


def js_fill(testid, value):
    return f"""(() => {{
      const el = document.querySelector('[data-testid="{testid}"]');
      if (!el) return 'MISSING';
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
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


def wait_eval(cdp, expr, expect, timeout=30, interval=0.5):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        try:
            last = cdp.eval(expr)
        except Exception as e:
            last = str(e)
        if last == expect:
            return True
        time.sleep(interval)
    print(f"  wait timeout: expect {expect!r}, last {str(last)[:200]!r}")
    return False


def find_target(targets, url_part, typ="page"):
    for t in targets:
        if t["type"] == typ and url_part in t["url"]:
            return t
    return None


def setup_provider(dc):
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
        print("FAIL: options target not found")
        return False
    time.sleep(5)
    oc = CDP(opt["webSocketDebuggerUrl"])
    oc.send("Runtime.enable")
    if not wait_eval(oc, "Boolean(document.querySelector('[data-testid=\"custom-service-add\"]'))", True, 25):
        print("FAIL: add-service button missing:", oc.eval("document.body ? document.body.innerText.slice(0,300) : 'NO BODY'"))
        return False
    if oc.eval(f"document.body.innerText.includes({json.dumps(PROVIDER_NAME)})"):
        print("STEP provider already configured")
        return True
    oc.eval(js_click_selector('[data-testid="custom-service-add"]'))
    if not wait_eval(oc, "Boolean(document.querySelector('[data-testid=\"custom-service-dialog\"]'))", True, 10):
        return False
    oc.eval(js_click_selector('[data-testid="custom-service-type-interface"]'))
    time.sleep(0.5)
    for tid, val in [("custom-service-name", PROVIDER_NAME), ("custom-service-endpoint", ENDPOINT),
                     ("custom-service-api-key", API_KEY), ("custom-service-model", MODEL)]:
        r = oc.eval(js_fill(tid, val))
        if r != "FILLED":
            print("FAIL fill", tid, r)
            return False
    oc.eval(js_click_selector('[data-testid="custom-service-save"]'))
    if not wait_eval(oc, "Boolean(!document.querySelector('[data-testid=\"custom-service-dialog\"]'))", True, 15):
        return False
    time.sleep(2)
    ok = oc.eval(f"document.body.innerText.includes({json.dumps(PROVIDER_NAME)})")
    print("STEP provider saved =", ok)
    return bool(ok)


def select_service(dc):
    dc.eval("location.reload()")
    time.sleep(6)
    r = dc.eval(js_click_selector('[data-testid="landing-preset-button"]'))
    print("STEP preset button ->", r)
    time.sleep(2)
    svc = dc.eval("""(() => {
      const labels = ['文档翻译服务','翻译服务'];
      const sels = Array.from(document.querySelectorAll('.el-select, select, [aria-label]'));
      for (const s of sels) {
        const al = s.getAttribute && (s.getAttribute('aria-label') || '');
        if (labels.some(l => al.includes(l))) { (s.querySelector('input') || s).click(); s.click(); return 'OPENED:' + al; }
      }
      return 'NOT_FOUND';
    })()""")
    print("STEP service select ->", svc)
    time.sleep(1.5)
    opt_click = dc.eval(f"""(() => {{
      const items = Array.from(document.querySelectorAll('.el-select-dropdown__item, [role="option"], li'));
      const hit = items.find(i => (i.textContent||'').includes({json.dumps(PROVIDER_NAME)}));
      if (!hit) return 'OPTION_MISSING';
      hit.click();
      return 'OPTION_CLICKED';
    }})()""")
    print("STEP provider option ->", opt_click)
    time.sleep(1.5)
    dc.eval("""(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => /完成|保存|关闭|确定/.test(b.textContent||''));
      if (btn) btn.click();
    })()""")
    time.sleep(1)
    return opt_click == "OPTION_CLICKED"


def main():
    os.makedirs(DL_DIR, exist_ok=True)
    for f in glob.glob(f"{DL_DIR}/*"):
        os.remove(f)
    targets = http_json("/json")
    doc = find_target(targets, "document.html")
    if not doc:
        print("FAIL: document.html target not found")
        return 1
    dc = CDP(doc["webSocketDebuggerUrl"])
    dc.send("Runtime.enable")
    try:
        dc.send("Network.enable")
    except Exception:
        pass
    try:
        dc.send("Browser.setDownloadBehavior", behavior="allow", downloadPath=DL_DIR)
    except Exception as e:
        print("WARN setDownloadBehavior:", e)

    if not setup_provider(dc):
        return 1
    dc = CDP(find_target(http_json("/json"), "document.html")["webSocketDebuggerUrl"])
    dc.send("Runtime.enable")
    try:
        dc.send("Browser.setDownloadBehavior", behavior="allow", downloadPath=DL_DIR)
    except Exception:
        pass
    if not select_service(dc):
        return 1

    # ---- 导入 PDF ----
    dom = dc.send("DOM.enable")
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
    print("STEP PDF set")
    # 有的状态直接进工作台（无确认卡），有的先出确认卡，两种都兼容
    end = time.time() + 60
    entered = False
    while time.time() < end and not entered:
        state = dc.eval("""(() => {
          if (document.querySelector('[data-testid="landing-import-confirm"]')) return 'CONFIRM';
          if (document.querySelector('[data-testid="translate-split-primary"], .document-settings-button')) return 'WORKSPACE';
          return 'WAIT';
        })()""")
        if state == "CONFIRM":
            print("STEP import confirmed ->", dc.eval(js_click_selector('[data-testid="landing-confirm-translate"]')))
            entered = True
        elif state == "WORKSPACE":
            print("STEP direct workspace (no confirm card)")
            entered = True
        else:
            time.sleep(1)
    if not entered:
        print("FAIL: import confirm missing:", dc.eval("document.body.innerText.slice(0,500)"))
        return 1

    # ---- 进入工作台：设置页码范围 ----
    if not wait_eval(dc, "Boolean(document.querySelector('[data-testid=\"translate-split-menu\"]')) || Boolean(document.querySelector('[data-testid=\"translate-split-primary\"]'))", True, 30):
        print("FAIL: workspace toolbar missing")
        return 1
    time.sleep(2)
    # 直接打开设置弹窗（caret 在开始翻译前可能不存在）
    print("STEP open settings ->", dc.eval("""(() => {
      const b = document.querySelector('.document-settings-button') || Array.from(document.querySelectorAll('button')).find(x=>/翻译设置/.test(x.textContent||''));
      if (!b) return 'MISSING'; b.click(); return 'CLICKED';
    })()"""))
    if not wait_eval(dc, "Boolean(document.querySelector('[data-testid=\"pdf-scope-range-input\"]'))", True, 15):
        print("FAIL: range input missing")
        return 1
    # 切到“自定义页码”分段项
    print("STEP seg ->", dc.eval("""(() => {
      const wrap = document.querySelector('[data-testid="pdf-translation-scope"]');
      const opts = Array.from(wrap.querySelectorAll('button, [role="radio"]'));
      const hit = opts.find(o => /自定义/.test(o.textContent||''));
      if (!hit) return 'MISSING:' + opts.map(o=>o.textContent.trim()).join('|');
      hit.click(); return 'CLICKED:' + hit.textContent.trim();
    })()"""))
    time.sleep(1)
    print("STEP fill range ->", dc.eval(js_fill("pdf-scope-range-input", PAGE_RANGE)))
    time.sleep(1)
    # 回归断言：图表翻译开关必须保持勾选（0.2.12 修复：批量守护曾误点此开关）
    dti = dc.eval("""(() => { const t=document.querySelector('[data-testid="document-translate-images-toggle"] input'); return t ? (t.checked ? 'CHECKED' : 'UNCHECKED') : 'MISSING'; })()""")
    print("ASSERT documentTranslateImages ->", dti)
    if dti != "CHECKED":
        print("FAIL: figure translation toggle not checked (guard regression)")
        return 3
    summary = dc.eval("""(() => {
      const el = document.querySelector('[data-testid="pdf-translation-scope"]');
      return el ? el.innerText.replace(/\\s+/g,' ').slice(0,200) : 'MISSING';
    })()""")
    print("STEP scope summary:", summary)
    # 关闭设置弹层
    dc.eval("""(() => {
      const dlg = document.querySelector('.document-settings-dialog, [role="dialog"]');
      const btn = dlg && Array.from(dlg.querySelectorAll('button')).find(b => /完成|保存|确定|关闭/.test(b.textContent||''));
      if (btn) btn.click(); else document.body.click();
    })()""")
    time.sleep(1)

    # ---- 开始翻译 ----
    print("STEP start ->", dc.eval(js_click_selector('[data-testid="translate-split-primary"]')))

    # ---- 轮询：正文 + 插图 ----
    end = time.time() + 1500
    last = None
    body_done_at = None
    figure_done = False
    while time.time() < end:
        dc.drain(1)
        st = dc.eval("""(() => {
          const c = document.querySelector('[data-testid="document-translation-count"]');
          const status = document.querySelector('.document-status');
          const badge = document.querySelector('[data-testid="download-figure-badge"]');
          const notices = Array.from(document.querySelectorAll('.notice, [role="alert"]')).map(n=>n.textContent.trim()).filter(Boolean).slice(0,5);
          return {count: c ? c.textContent.trim() : null, status: status ? status.textContent.trim().slice(0,160) : null, badge: badge ? badge.textContent.trim() : null, notices};
        })()""")
        sig = json.dumps(st, ensure_ascii=False)
        if sig != last:
            print("POLL", sig, flush=True)
            last = sig
        status = (st or {}).get("status") or ""
        if st.get("badge"):
            figure_done = True
        if ("完成" in status) and figure_done:
            break
        if "完成" in status and body_done_at is None:
            body_done_at = time.time()
        # 正文完成后插图若太久无 badge 视为失败/未跑
        if body_done_at and time.time() - body_done_at > 600:
            print("NOTE: 正文完成后 10 分钟无插图徽章，停止等待")
            break
        time.sleep(3)

    # ---- 状态快照 ----
    snap = dc.eval("""(() => {
      const status = document.querySelector('.document-status');
      const badge = document.querySelector('[data-testid="download-figure-badge"]');
      const toggle = document.querySelector('[data-testid="document-translate-images-toggle"] input');
      const figureBtns = Array.from(document.querySelectorAll('[data-testid^="pdf-figures"]')).map(b=>b.getAttribute('data-testid'));
      return {status: status ? status.textContent.trim().slice(0,200) : null, badge: badge ? badge.textContent.trim() : null, figureBtns};
    })()""")
    print("SNAPSHOT", json.dumps(snap, ensure_ascii=False))

    errs = [c for c in dc.console_log if c.get("type") == "error"]
    print("DOC console errors:", len(errs))
    for e in errs[:10]:
        print("  ERR", json.dumps(e, ensure_ascii=False)[:260])

    # ---- 导出双语 ----
    print("STEP export bilingual ->", dc.eval(js_click_selector('[data-testid="download-split-primary"]')))
    out_file = None
    end = time.time() + 300
    while time.time() < end:
        time.sleep(2)
        files = [f for f in glob.glob(f"{DL_DIR}/*") if not f.endswith(".crdownload")]
        if files:
            out_file = max(files, key=os.path.getmtime)
            break
    if not out_file:
        print("FAIL: no downloaded file in", DL_DIR)
        shot = dc.send("Page.captureScreenshot", format="png")
        with open("/tmp/verify_figures_fail.png", "wb") as f:
            f.write(base64.b64decode(shot["data"]))
        print("screenshot /tmp/verify_figures_fail.png")
        return 2
    # 等待写入稳定
    prev = -1
    while True:
        size = os.path.getsize(out_file)
        if size == prev:
            break
        prev = size
        time.sleep(1)
    print("DOWNLOADED", out_file, os.path.getsize(out_file))
    shot = dc.send("Page.captureScreenshot", format="png")
    with open("/tmp/verify_figures.png", "wb") as f:
        f.write(base64.b64decode(shot["data"]))
    print("SCREENSHOT /tmp/verify_figures.png")
    print("FIGURES_VERIFY_DONE")
    return 0


if __name__ == "__main__":
    sys.exit(main())
