import sys, time, base64
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf

targets = vf.http_json('/json')
doc = next(t for t in targets if t['type'] == 'page' and 'document.html' in t['url'])
cdp = vf.CDP(doc['webSocketDebuggerUrl'])
js = r"""(() => {
  const b = Array.from(document.querySelectorAll('button')).find(x => (x.textContent||'').trim() === '仅进入阅读');
  if (!b) return 'NO_BTN';
  b.click(); return 'CLICKED';
})()"""
print(cdp.eval(js))
ok = vf.wait_eval(cdp, "(() => !!document.querySelector('.document-taskbar'))()", True, timeout=30)
print('workspace:', ok)
time.sleep(4)
js2 = r"""(() => {
  const sels = ['.reader-tabs', '.pdf-presentation-control', '.pdf-annotations', '.pdf-information-highlight', '.toolbar-settings-toggle', '.read-along-trigger', '.document-settings-button', '.material-save-button'];
  const out = {};
  for (const s of sels) {
    const els = document.querySelectorAll(s);
    out[s] = Array.from(els).map(e => getComputedStyle(e).display);
  }
  out.kept = {};
  for (const s of ['.taskbar-home-button', '.reader-controls-slot', '.taskbar-actions', '.pdf-page-control', '.pdf-zoom-control', '.pdf-search']) {
    const e = document.querySelector(s);
    out.kept[s] = e ? getComputedStyle(e).display : 'ABSENT';
  }
  return JSON.stringify(out);
})()"""
print('doc visibility:', cdp.eval(js2))
d = cdp.send('Page.captureScreenshot', format='png')
open('/workspace/.scratch/doc_toolbar_after2.png', 'wb').write(base64.b64decode(d['data']))
print('SHOT_SAVED')
cdp.ws.close()
