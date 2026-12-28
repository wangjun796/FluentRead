import sys, time, base64
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf

targets = vf.http_json('/json')
doc = next(t for t in targets if t['type'] == 'page' and 'document.html' in t['url'])
cdp = vf.CDP(doc['webSocketDebuggerUrl'])

js = r"""(() => {
  const items = Array.from(document.querySelectorAll('li *, [class*="recent"] *, button, a'));
  const hit = items.filter(el => (el.textContent||'').trim().startsWith('original.pdf') && el.childElementCount <= 2);
  if (!hit.length) return 'NOT_FOUND';
  const el = hit[hit.length-1];
  el.click();
  return 'CLICK ' + el.tagName + '.' + el.className;
})()"""
print('open:', str(cdp.eval(js)))
time.sleep(10)

js2 = r"""(() => {
  const labels = Array.from(document.querySelectorAll('.document-batch-translation'));
  return JSON.stringify({
    inWorkspace: !!document.querySelector('.taskbar-home-button'),
    boxes: labels.map(lb => ({cls: lb.className, txt: (lb.textContent||'').trim().slice(0,24), checked: lb.querySelector('input[type=checkbox]')?.checked}))
  });
})()"""
print('state:', str(cdp.eval(js2)))
d = cdp.send('Page.captureScreenshot', format='png')
open('/workspace/.scratch/batch_on_check2.png','wb').write(base64.b64decode(d['data']))
print('SHOT_SAVED')
cdp.ws.close()
