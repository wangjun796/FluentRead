import sys, time, base64, urllib.request
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf

# 等 CDP 就绪
for _ in range(30):
    try:
        targets = vf.http_json('/json'); break
    except Exception:
        time.sleep(2)
else:
    print('NO_CDP'); sys.exit(1)

doc = next((t for t in targets if t['type'] == 'page' and 'document.html' in t['url']), None)
if not doc:
    doc = next(t for t in targets if t['type'] == 'page')
cdp = vf.CDP(doc['webSocketDebuggerUrl'])
cdp.send('Page.enable')
print('url:', doc['url'][:80])

# 打开最近翻译里的 original.pdf（若尚未在工作区）
js_open = r"""(() => {
  if (document.querySelector('.document-batch-translation')) return 'ALREADY_WORKSPACE';
  const cards = Array.from(document.querySelectorAll('button, [role="button"], li, .recent-item, [class*="recent"] *'));
  const hit = cards.find(el => (el.textContent||'').includes('original.pdf') || (el.textContent||'').includes('2412.16119'));
  if (hit) { hit.click(); return 'CLICKED'; }
  return 'NO_RECENT:' + document.body.textContent.slice(0,120);
})()"""
print('open:', str(cdp.eval(js_open)))
time.sleep(8)

js_state = r"""(() => {
  const labels = Array.from(document.querySelectorAll('.document-batch-translation'));
  return JSON.stringify(labels.map(lb => ({
    cls: lb.className,
    text: (lb.textContent||'').trim().slice(0,30),
    checked: lb.querySelector('input[type="checkbox"]')?.checked
  })));
})()"""
print('checkboxes:', str(cdp.eval(js_state)))
d = cdp.send('Page.captureScreenshot', format='png')
open('/workspace/.scratch/batch_on_check.png','wb').write(base64.b64decode(d['data']))
print('SHOT_SAVED')
cdp.ws.close()
