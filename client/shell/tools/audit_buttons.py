# 全按钮功能审计：遍历 landing/reader/options 各页可见按钮，逐个点击并验证：
# 页面存活、无新增未捕获异常、弹层可关闭。跳过破坏性/流程性按钮。
# 用法: python3 tools/audit_buttons.py [port]
import base64
import json
import re
import sys
import time

import websocket

PORT = sys.argv[1] if len(sys.argv) > 1 else "9241"
CDP_HTTP = f"http://127.0.0.1:{PORT}"
SKIP = re.compile(r"删除|清空|清除|恢复默认|重置|退出登录|导出全部|重新识别|重新翻译|开始翻译|继续翻译|暂停|重试|更新学习|加入学习")


def http_json(path, method="GET"):
    import urllib.request
    req = urllib.request.Request(CDP_HTTP + path, method=method)
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read())


class Page:
    def __init__(self, target):
        self.ws = websocket.create_connection(target["webSocketDebuggerUrl"], timeout=30)
        self.n = 0
        self.exceptions = []
        self.send("Runtime.enable")
        self.send("Page.enable")

    def send(self, method, **params):
        self.n += 1
        self.ws.send(json.dumps({"id": self.n, "method": method, "params": params}))
        return self.n

    def wait(self, mid, timeout=25):
        self.ws.settimeout(timeout)
        while True:
            m = json.loads(self.ws.recv())
            if m.get("method") == "Runtime.exceptionThrown":
                d = m["params"]["exceptionDetails"]
                self.exceptions.append((d.get("text", ""), str(d.get("exception", {}).get("description", ""))[:160]))
            if m.get("id") == mid:
                return m

    def eval(self, expr, timeout=25):
        mid = self.send("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
        m = self.wait(mid, timeout)
        if "error" in m:
            return {"__cdperr": m["error"].get("message")}
        r = m.get("result", {}).get("result", {})
        if r.get("type") == "object" and "value" in r:
            return r["value"]
        return r.get("value", m.get("result", {}))

    def alive(self):
        try:
            self.eval("1+1", timeout=8)
            return True
        except Exception:
            return False


LIST_BUTTONS = """(() => {
  const seen = new Set();
  const out = [];
  for (const b of document.querySelectorAll('button, [role="button"]')) {
    if (!b.isConnected) continue;
    const r = b.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const label = (b.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 24);
    const tid = b.getAttribute('data-testid') || '';
    const cls = b.className && b.className.toString ? b.className.toString().split(' ')[0] : '';
    const key = label + '|' + tid + '|' + cls;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({label, tid, cls, disabled: !!b.disabled, key});
  }
  return JSON.stringify(out);
})()"""

CLICK_KEY = """((key) => {
  const seen = new Set();
  for (const b of document.querySelectorAll('button, [role="button"]')) {
    if (!b.isConnected) continue;
    const r = b.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const label = (b.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 24);
    const tid = b.getAttribute('data-testid') || '';
    const cls = b.className && b.className.toString ? b.className.toString().split(' ')[0] : '';
    const k = label + '|' + tid + '|' + cls;
    if (k !== key) continue;
    b.scrollIntoView({block: 'center'});
    b.click();
    return true;
  }
  return false;
})"""

CLEANUP = """(() => {
  let closed = 0;
  for (const d of document.querySelectorAll('dialog')) {
    if (!d.open) continue;
    const b = Array.from(d.querySelectorAll('button')).find(x => /^(返回|取消|关闭|稍后|知道了|保持|留在)/.test((x.textContent || '').trim()));
    if (b) { b.click(); closed++; }
    else if (typeof d.close === 'function') { d.close(); closed++; }
  }
  return closed;
})()"""


def audit_page(name, page):
    print(f"\n===== AUDIT {name} =====")
    buttons = json.loads(page.eval(LIST_BUTTONS) or "[]")
    results = []
    for btn in buttons:
        key = btn["key"]
        if SKIP.search(btn["label"] or "") or SKIP.search(btn["tid"] or ""):
            results.append((btn["label"] or btn["tid"], "SKIP")); continue
        if btn["disabled"]:
            results.append((btn["label"] or btn["tid"], "SKIP(disabled)")); continue
        before = len(page.exceptions)
        clicked = page.eval(f"({CLICK_KEY})({json.dumps(key)})")
        time.sleep(1.4)
        page.eval(CLEANUP)
        time.sleep(0.4)
        if not page.alive():
            results.append((btn["label"] or btn["tid"], "FAIL(page dead)")); break
        new_ex = page.exceptions[before:]
        status = "OK" if not new_ex else "ERR: " + new_ex[0][1][:80]
        results.append((btn["label"] or btn["tid"], status))
    for label, status in results:
        print(f"  [{status:>14}] {label}")
    return results


def main():
    targets = http_json("/json")
    doc = [t for t in targets if "document.html" in t["url"]][0]
    page = Page(doc)

    # landing 审计
    page.eval("(() => { const b=document.querySelector('.taskbar-home-button'); if (b) b.click(); })()")
    time.sleep(1.5)
    page.eval("""(() => {
      const d = Array.from(document.querySelectorAll('dialog')).find(x=>x.open);
      if (d) { const b=Array.from(d.querySelectorAll('button')).find(x=>/返回/.test(x.textContent||'')); if(b) b.click(); }
    })()""")
    time.sleep(1)
    on_landing = bool(page.eval("Boolean(document.querySelector('.document-brand'))"))
    if on_landing:
        audit_page("LANDING", page)
    else:
        print("(reader 状态，跳过 landing 审计)")

    # reader 审计：重新打开最近文档
    page.eval("""(() => {
      const item = document.querySelector('.recent-item, [data-testid="recent-open"], .history-item button, .document-history button');
      if (item) { item.click(); return 'opened'; }
      return 'none';
    })()""")
    time.sleep(6)
    in_reader = page.eval("Boolean(document.querySelector('.taskbar-home-button'))")
    if in_reader:
        audit_page("READER", page)
    else:
        print("无法进入 reader（最近列表未找到入口），请手动打开文档后再审计")

    # options 子窗口审计
    targets = http_json("/json")
    opt = [t for t in targets if "options.html" in t["url"]]
    if not opt:
        page.eval("(() => { const b=document.querySelector('.header-settings') || Array.from(document.querySelectorAll('button')).find(x=>(x.textContent||'').trim()==='设置'); if(b) b.click(); })()")
        time.sleep(6)
        targets = http_json("/json")
        opt = [t for t in targets if "options.html" in t["url"]]
    if opt:
        opage = Page(opt[0])
        audit_page("OPTIONS", opage)
    else:
        print("options 窗口未找到")

    # 截图留证
    shot = page.send("Page.captureScreenshot", format="png")
    m = page.wait(shot, 20)
    with open("/tmp/audit_final.png", "wb") as f:
        f.write(base64.b64decode(m["result"]["data"]))
    print("\nSCREENSHOT /tmp/audit_final.png")
    total_err = len(page.exceptions)
    print("AUDIT_DONE page_exceptions =", total_err)
    return 0


if __name__ == "__main__":
    sys.exit(main())
