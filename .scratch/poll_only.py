# 正文已完成，轮询插图→badge→导出双语→落盘 FINAL。中断自动点重试。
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
LOG = "/workspace/.scratch/full_run.log"


def log(msg):
    line = f"{time.strftime('%m-%d %H:%M:%S')} {msg}"
    print(line, flush=True)
    with open(LOG, "a") as f:
        f.write(line + "\n")


def attach():
    doc = vf.find_target(vf.http_json("/json"), "document.html")
    dc = vf.CDP(doc["webSocketDebuggerUrl"])
    dc.send("Runtime.enable")
    try:
        dc.send("Browser.setDownloadBehavior", behavior="allow", downloadPath=DL_DIR)
    except Exception:
        pass
    return dc


def main():
    dc = attach()
    last = None
    hard_deadline = time.time() + 3 * 3600
    while time.time() < hard_deadline:
        try:
            dc.drain(1)
            st = dc.eval("""(() => {
              const status = document.querySelector('.document-status');
              const badge = document.querySelector('[data-testid="download-figure-badge"]');
              return {status: status ? status.textContent.trim().slice(0,200) : null,
                      badge: badge ? badge.textContent.trim() : null};
            })()""")
        except Exception as e:
            log("reconnect: " + str(e)[:120])
            time.sleep(5)
            try:
                dc = attach()
            except Exception:
                time.sleep(10)
            continue
        sig = json.dumps(st, ensure_ascii=False)
        if sig != last:
            log("POLL " + sig)
            last = sig
        if st.get("badge"):
            log("badge -> export")
            break
        status = st.get("status") or ""
        if "中断" in status:
            r = dc.eval("""(() => { const b=Array.from(document.querySelectorAll('button')).find(x=>/重试|继续翻译/.test(x.textContent||'')); if(!b) return 'NO'; b.click(); return 'OK:'+b.textContent.trim().slice(0,12);})()""")
            log("auto resume -> " + str(r))
        time.sleep(10)

    log("export -> " + str(dc.eval(vf.js_click_selector('[data-testid="download-split-primary"]'))))
    out_file = None
    end = time.time() + 360
    while time.time() < end:
        time.sleep(2)
        files = [f for f in glob.glob(f"{DL_DIR}/*") if not f.endswith(".crdownload")]
        if files:
            out_file = max(files, key=os.path.getmtime)
            break
    if not out_file:
        log("FAIL no download")
        return 2
    prev = -1
    while True:
        size = os.path.getsize(out_file)
        if size == prev:
            break
        prev = size
        time.sleep(1)
    shutil.copy(out_file, FINAL)
    log(f"DOWNLOADED {out_file} {os.path.getsize(out_file)} -> {FINAL}")
    import base64
    shot = dc.send("Page.captureScreenshot", format="png")
    with open("/workspace/.scratch/final_state.png", "wb") as f:
        f.write(base64.b64decode(shot["data"]))
    log("POLL_ONLY_DONE")
    return 0


if __name__ == "__main__":
    sys.exit(main())
