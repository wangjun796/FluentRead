# 验证双重绘制修复：开文档→重译全部插图→导出→检查第4页“字符”消失。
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
LOG = "/workspace/.scratch/fix4.log"


def log(msg):
    line = f"{time.strftime('%H:%M:%S')} {msg}"
    print(line, flush=True)
    with open(LOG, "a") as f:
        f.write(line + "\n")


def attach():
    doc = vf.find_target(vf.http_json("/json"), "document.html")
    dc = vf.CDP(doc["webSocketDebuggerUrl"])
    dc.send("Runtime.enable")
    dc.send("Page.enable")
    dc.send("Browser.setDownloadBehavior", behavior="allowAndName", downloadPath=DL_DIR, eventsEnabled=True)
    return dc


def main():
    for f in glob.glob(f"{DL_DIR}/*"):
        try:
            os.remove(f)
        except Exception:
            pass
    dc = attach()
    # 开历史文档
    r = dc.eval("""(() => {
      const li = document.querySelector('.history-list li');
      if (!li) return 'NO_HISTORY';
      const t = li.querySelector('button, a, [role=button]') || li;
      t.click(); li.click(); return 'CLICKED';
    })()""")
    log("open -> " + str(r))
    if not vf.wait_eval(dc, "Boolean(document.querySelector('.document-status'))", True, 120, 3):
        log("FAIL no workspace")
        return 1
    time.sleep(8)
    log("status: " + str(dc.eval("document.querySelector('.document-status') ? document.querySelector('.document-status').innerText.slice(0,120) : ''")))
    # 重译全部插图
    r = dc.eval("""(() => {
      const btns = Array.from(document.querySelectorAll('button, [role="button"], [data-testid^="pdf-figures"]'));
      const hit = btns.find(b => /翻译全部插图/.test(b.textContent||''));
      if (!hit) return 'NO_BUTTON'; hit.click(); return 'CLICKED:' + hit.textContent.trim().slice(0,30);
    })()""")
    log("figures -> " + str(r))
    last = None
    hard = time.time() + 2.5 * 3600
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
        if "正在翻译插图" not in s and "21" in b:
            log("figures done")
            break
        if "中断" in s:
            dc.eval("""(() => { const b=Array.from(document.querySelectorAll('button')).find(x=>/重试|继续翻译/.test(x.textContent||'')); if(b) b.click(); })()""")
        time.sleep(8)
    # 导出双语
    dc.eval(vf.js_click_selector('[data-testid="download-split-primary"]'))
    time.sleep(3)
    dc.eval("""(() => { const d=document.querySelector('.download-dialog'); if(!d) return; const o=Array.from(d.querySelectorAll('button,[role=radio],label')).find(x=>/双语对照/.test(x.textContent||'')); if(o)o.click(); })()""")
    time.sleep(1)
    r = dc.eval("""(() => { const d=document.querySelector('.download-dialog'); if(!d) return 'NO DIALOG'; const b=Array.from(d.querySelectorAll('button')).find(x=>x.textContent.trim()==='下载双语文件'); if(!b) return 'NO BTN'; b.click(); return 'OK'; })()""")
    log("download -> " + str(r))
    guid = None
    out = None
    end = time.time() + 300
    while time.time() < end:
        dc.ws.settimeout(4)
        try:
            while True:
                m = json.loads(dc.ws.recv())
                if m.get("method") == "Page.downloadWillBegin":
                    guid = m["params"]["guid"]
        except Exception:
            pass
        if guid:
            p = f"{DL_DIR}/{guid}"
            if os.path.exists(p) and os.path.getsize(p) > 1000000:
                prev = -1
                while True:
                    s2 = os.path.getsize(p)
                    if s2 == prev:
                        break
                    prev = s2
                    time.sleep(1)
                out = p
                break
        time.sleep(2)
    if not out:
        log("FAIL no pdf")
        return 2
    shutil.copy(out, FINAL)
    shutil.copy(out, f"{DL_DIR}/original.bilingual.pdf")
    log(f"DOWNLOADED {os.path.getsize(out)} -> {FINAL}")
    log("FIX4_DONE")
    return 0


if __name__ == "__main__":
    sys.exit(main())
