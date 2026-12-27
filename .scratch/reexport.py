# 重开文档→补译全部插图（新布局代码）→导出双语 PDF。
import glob
import json
import os
import shutil
import sys
import time

sys.path.insert(0, "/workspace/client/shell/tools")
import verify_figures as vf

vf.CDP_HTTP = "http://127.0.0.1:9241"
DL_DIR = "/workspace/.scratch/dl"
FINAL = "/workspace/ocr_translate_test_2412.16119v1.bilingual.pdf"
LOG = "/workspace/.scratch/reexport.log"


def log(msg):
    line = f"{time.strftime('%H:%M:%S')} {msg}"
    print(line, flush=True)
    with open(LOG, "a") as f:
        f.write(line + "\n")


def attach():
    doc = vf.find_target(vf.http_json("/json"), "document.html")
    dc = vf.CDP(doc["webSocketDebuggerUrl"])
    dc.send("Runtime.enable")
    try:
        dc.send("DOM.enable")
    except Exception:
        pass
    try:
        dc.send("Page.enable")
    except Exception:
        pass
    dc.send("Browser.setDownloadBehavior", behavior="allowAndName", downloadPath=DL_DIR, eventsEnabled=True)
    return dc


def main():
    for f in glob.glob(f"{DL_DIR}/*.pdf") + glob.glob(f"{DL_DIR}/[0-9a-f]*-*"):
        try:
            os.remove(f)
        except Exception:
            pass
    dc = attach()
    already = dc.eval("Boolean(document.querySelector('.document-status'))")
    if already:
        log("workspace already open")
        opened = "ALREADY"
    else:
        # 历史列表项点击（.history-list li）
        opened = dc.eval("""(() => {
      const li = document.querySelector('.history-list li');
      if (!li) return 'NO_HISTORY:' + document.body.innerText.slice(0,120);
      const target = li.querySelector('button, a, [role=button]') || li;
      target.click(); li.click();
      return 'CLICKED ' + li.textContent.replace(/\\s+/g,' ').slice(0,30);
    })()""")
    log("history open -> " + str(opened))
    if str(opened).startswith("NO_HISTORY"):
        return 1
    # 等工作台/正文状态
    end = time.time() + 120
    ready = False
    while time.time() < end:
        st = dc.eval("""(() => {
          const status = document.querySelector('.document-status');
          return status ? status.textContent.trim().slice(0,120) : null;
        })()""")
        if st and ("翻译于" in st or "完成" in st or "已翻译" in st):
            log("workspace ready: " + st)
            ready = True
            break
        time.sleep(3)
    if not ready:
        log("FAIL workspace not ready")
        return 1
    # 点“翻译全部插图”
    time.sleep(3)
    r = dc.eval("""(() => {
      const btns = Array.from(document.querySelectorAll('button, [role="button"], [data-testid^="pdf-figures"]'));
      const hit = btns.find(b => /翻译全部插图/.test(b.textContent||''));
      if (!hit) return 'NO_BUTTON:' + btns.map(b=>b.textContent.trim().slice(0,14)).filter(t=>t).slice(0,20).join('|');
      hit.click(); return 'CLICKED:' + hit.textContent.trim().slice(0,30);
    })()""")
    log("figures start -> " + str(r))
    # 轮询插图完成
    last = None
    hard = time.time() + 3 * 3600
    while time.time() < hard:
        try:
            dc.drain(1)
            st = dc.eval("""(() => {
              const status = document.querySelector('.document-status');
              const badge = document.querySelector('[data-testid="download-figure-badge"]');
              return {status: status ? status.textContent.trim().slice(0,160) : null,
                      badge: badge ? badge.textContent.trim() : null};
            })()""")
        except Exception as e:
            log("reconnect: " + str(e)[:100])
            time.sleep(5)
            dc = attach()
            continue
        sig = json.dumps(st, ensure_ascii=False)
        if sig != last:
            log("POLL " + sig)
            last = sig
        s = st.get("status") or ""
        b = st.get("badge") or ""
        if "正在翻译插图" not in s and b and ("21" in b):
            log("figures complete")
            break
        if "正在翻译插图" not in s and b and "0 张" not in b:
            m = s + " " + b
            log("badge present: " + m[:80])
        time.sleep(10)
    # 导出双语 PDF
    dc.eval(vf.js_click_selector('[data-testid="download-split-primary"]'))
    time.sleep(3)
    log("dialog: " + str(dc.eval("document.querySelector('.download-dialog') ? 'OPEN' : 'MISSING'")))
    dc.eval("""(() => { const d=document.querySelector('.download-dialog'); const o=Array.from(d.querySelectorAll('button,[role=radio],label')).find(x=>/双语对照/.test(x.textContent||'')); if(o)o.click(); })()""")
    time.sleep(1)
    dc.eval("""(() => { const d=document.querySelector('.download-dialog'); const b=Array.from(d.querySelectorAll('button')).find(x=>/下载双语文件/.test(x.textContent||'')); b.click(); })()""")
    log("clicked download")
    guid = None
    out = None
    end = time.time() + 300
    while time.time() < end:
        dc.ws.settimeout(5)
        try:
            while True:
                m = json.loads(dc.ws.recv())
                if m.get("method") == "Page.downloadWillBegin":
                    guid = m["params"]["guid"]
                elif m.get("method") == "Page.downloadProgress" and m["params"].get("state") == "completed" and m["params"]["guid"] == guid:
                    p = f"{DL_DIR}/{guid}"
                    if os.path.exists(p):
                        out = p
        except Exception:
            pass
        if out:
            break
        time.sleep(2)
    if not out:
        log("FAIL no pdf")
        return 2
    prev = -1
    while True:
        s = os.path.getsize(out)
        if s == prev:
            break
        prev = s
        time.sleep(1)
    pdf = f"{DL_DIR}/original.bilingual.pdf"
    shutil.copy(out, pdf)
    shutil.copy(out, FINAL)
    log(f"DOWNLOADED {out} {os.path.getsize(out)} -> {FINAL}")
    log("REEXPORT_DONE")
    return 0


if __name__ == "__main__":
    sys.exit(main())
