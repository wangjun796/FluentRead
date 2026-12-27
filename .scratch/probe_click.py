import sys, time, base64
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf

targets = vf.http_json('/json')
opts = [t for t in targets if t['type'] == 'page' and 'options.html' in t['url']]
cdp = vf.CDP(opts[0]['webSocketDebuggerUrl'])
js = r"""(() => {
  const catalog = document.querySelector('.service-catalog');
  const items = catalog ? catalog.querySelectorAll('.library-select') : [];
  const info = Array.from(items).map(b => ({
    txt: (b.textContent||'').trim().slice(0,30),
    grp: (() => { const r = b.closest('[class*="group"]'); return r ? String(r.className).slice(0,40)+'|'+(r.textContent||'').trim().slice(0,20) : 'NONE'; })()
  }));
  return JSON.stringify(info);
})()"""
print('items:', cdp.eval(js))
js2 = r"""(() => {
  const btns = Array.from(document.querySelectorAll('.service-catalog button.library-select'));
  const sf = btns.find(b => (b.textContent||'').includes('SiliconFlow'));
  if (!sf) return 'NO_SF';
  sf.click();
  return 'CLICKED';
})()"""
print(cdp.eval(js2))
time.sleep(2)
shot = cdp.send('Page.captureScreenshot', format='png')
open('/workspace/.scratch/options_sf3.png','wb').write(base64.b64decode(shot['data']))
print('SHOT_SAVED')
cdp.ws.close()
