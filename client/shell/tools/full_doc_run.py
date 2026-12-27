# 全文双语版 E2E（0.2.12 验证）：配置→导入→OCR→全文翻译→插图重译→导出双语 PDF。
# 前置：应用已以 --remote-debugging-port=9241 启动；PDF 在 /workspace/.scratch/original.pdf。
# 要点：
#  - 翻译范围保持默认“全部页面”（范围控件在 OCR/准备期 disabled，勿点自定义）
#  - 断言 document-translate-images-toggle 勾选（0.2.12 守护修复回归）
#  - 正文完成后插图自动重译；10 分钟无动静则点“翻译全部插图”兜底
import base64
import glob
import json
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify_figures as vf

vf.CDP_HTTP = "http://127.0.0.1:9241"
PDF = "/workspace/.scratch/original.pdf"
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
    if not doc:
        raise RuntimeError("document.html target missing")
    dc = vf.CDP(doc["webSocketDebuggerUrl"])
    dc.send("Runtime.enable")
    try:
        dc.send("DOM.enable")
    except Exception:
        pass
    try:
        dc.send("Browser.setDownloadBehavior", behavior="allow", downloadPath=DL_DIR)
    except Exception:
        pass
    return dc


def read_status(dc):
    return dc.eval("""(() => {
      const c = document.querySelector('[data-testid="document-translation-count"]');
      const status = document.querySelector('.document-status');
      const badge = document.querySelector('[data-testid="download-figure-badge"]');
      return {count: c ? c.textContent.trim() : null,
              status: status ? status.textContent.trim().slice(0,200) : null,
              badge: badge ? badge.textContent.trim() : null};
    })()""")


def wait_api(dc, max_wait=6 * 3600):
    """SiliconFlow 推理端点可能整体挂起；等待恢复并点继续翻译。"""
    import subprocess
    end = time.time() + max_wait
    while time.time() < end:
        r = subprocess.run(
            ["curl", "-s", "-m", "25", "-X", "POST",
             "-H", "Content-Type: application/json",
             "-H", f"Authorization: Bearer {vf.API_KEY}",
             "-d", '{"model":"deepseek-ai/DeepSeek-V4.1-Flash","messages":[{"role":"user","content":"hi"}],"max_tokens":10}',
             vf.ENDPOINT], capture_output=True, text=True)
        try:
            if json.loads(r.stdout).get("choices"):
                log("API UP")
                st = read_status(dc)
                if st.get("status") and ("中断" in st["status"] or "重试" in st["status"]):
                    log("resume -> " + str(dc.eval(vf.js_click_selector('[data-testid="translate-split-primary"]'))))
                return True
        except Exception:
            pass
        log("API down, retry in 180s")
        time.sleep(180)
    return False


def main():
    os.makedirs(DL_DIR, exist_ok=True)
    for f in glob.glob(f"{DL_DIR}/*"):
        os.remove(f)
    log("=== full run start ===")
    for _ in range(90):
        try:
            if vf.find_target(vf.http_json("/json"), "document.html"):
                break
        except Exception:
            pass
        time.sleep(2)
    dc = attach()

    if not vf.setup_provider(dc):
        log("FAIL provider")
        return 1
    dc = attach()
    if not vf.select_service(dc):
        log("FAIL service select")
        return 1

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
        log("FAIL file input")
        return 1
    dc.send("DOM.setFileInputFiles", files=[PDF], nodeId=node_id)
    log("PDF set")
    end = time.time() + 120
    entered = False
    while time.time() < end and not entered:
        state = dc.eval("""(() => {
          if (document.querySelector('[data-testid="landing-import-confirm"]')) return 'CONFIRM';
          if (document.querySelector('[data-testid="translate-split-primary"], .document-status')) return 'WORKSPACE';
          return 'WAIT';
        })()""")
        if state == "CONFIRM":
            log("confirm -> " + str(dc.eval(vf.js_click_selector('[data-testid="landing-confirm-translate"]'))))
            entered = True
        elif state == "WORKSPACE":
            log("workspace entered")
            entered = True
        else:
            time.sleep(1)
    if not entered:
        log("FAIL import: " + str(dc.eval("document.body.innerText.slice(0,400)")))
        return 1

    # ---- 等 OCR/准备完成（范围控件解禁），保持“全部页面” ----
    if not vf.wait_eval(dc, """(() => {
      const g = document.querySelector('[data-testid="pdf-translation-scope"] [role="radiogroup"]');
      return g && g.getAttribute('aria-disabled') !== 'true' ? 'ENABLED' : 'DISABLED';
    })()""", "ENABLED", 2400, 10):
        log("WARN scope still disabled after 40min; continue anyway")
    dti = dc.eval("""(() => { const t=document.querySelector('[data-testid="document-translate-images-toggle"] input'); return t ? (t.checked ? 'CHECKED' : 'UNCHECKED') : 'MISSING'; })()""")
    log(f"ASSERT dti={dti}")
    if dti != "CHECKED":
        log("FAIL dti regression (0.2.12 guard bug back)")
        return 3

    # ---- 确保开始翻译 ----
    st = read_status(dc)
    if st.get("status") and not any(k in st["status"] for k in ("正在翻译", "正在识别", "翻译于", "完成")):
        log("start -> " + str(dc.eval(vf.js_click_selector('[data-testid="translate-split-primary"]'))))

    # ---- 轮询：正文→插图；中断则等 API 恢复续翻 ----
    last = None
    body_done_at = None
    figs_seen = False
    fig_button_clicked = False
    api_waited = 0
    hard_deadline = time.time() + 8 * 3600
    while time.time() < hard_deadline:
        try:
            dc.drain(1)
            st = read_status(dc)
        except Exception as e:
            log("reconnect: " + str(e)[:120])
            time.sleep(5)
            try:
                dc = attach()
            except Exception as e2:
                log("attach fail: " + str(e2)[:120])
                time.sleep(10)
            continue
        sig = json.dumps(st, ensure_ascii=False)
        if sig != last:
            log("POLL " + sig)
            last = sig
        status = st.get("status") or ""
        if "正在翻译插图" in status:
            figs_seen = True
        if st.get("badge"):
            log("figure badge -> export")
            break
        if "翻译中断" in status or "等待自动重试" in status:
            m = int((st.get("count") or "").split("/")[0].split()[-1] if "/" in (st.get("count") or "") else 0)
            if m == 0:
                log("translation stalled at 0; waiting API")
                t0 = time.time()
                if not wait_api(dc):
                    log("FAIL api never recovered")
                    return 4
                api_waited += time.time() - t0
                hard_deadline += time.time() - t0
                continue
        if "翻译于" in status and body_done_at is None:
            body_done_at = time.time()
            log("body done at " + time.strftime("%H:%M:%S"))
        if body_done_at and not figs_seen and not st.get("badge"):
            if time.time() - body_done_at - api_waited > 600 and not fig_button_clicked:
                log("figure fallback click -> " + str(dc.eval("""(() => {
                  const btns = Array.from(document.querySelectorAll('button, [role="button"], [data-testid^="pdf-figures"]'));
                  const hit = btns.find(b => /翻译全部插图/.test(b.textContent||''));
                  if (!hit) return 'NO_BUTTON'; hit.click(); return 'CLICKED:' + hit.textContent.trim().slice(0,40);
                })()""")))
                fig_button_clicked = True
            if time.time() - body_done_at - api_waited > 2400:
                log("NOTE: 40min no figure progress, export anyway")
                break
        time.sleep(10)

    # ---- 导出双语 ----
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
    shot = dc.send("Page.captureScreenshot", format="png")
    with open("/workspace/.scratch/final_state.png", "wb") as f:
        f.write(base64.b64decode(shot["data"]))
    log("FULL_RUN_DONE")
    return 0


if __name__ == "__main__":
    sys.exit(main())
