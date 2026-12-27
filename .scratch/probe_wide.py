import sys, time, base64
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf

targets = vf.http_json('/json')
opts = [t for t in targets if t['type'] == 'page' and 'options.html' in t['url']]
cdp = vf.CDP(opts[0]['webSocketDebuggerUrl'])
cdp.send('Emulation.setDeviceMetricsOverride', width=2000, height=1250, deviceScaleFactor=1, mobile=False)
time.sleep(2)
js = r"""(() => {
  const out = {viewport: [innerWidth, innerHeight]};
  const sb = document.querySelector('.sidebar');
  out.sidebar = sb ? {disp: getComputedStyle(sb).display, w: sb.getBoundingClientRect().width|0} : 'NONE';
  const btn = Array.from(document.querySelectorAll('button')).find(b => (b.textContent||'').trim() === '通用设置');
  const chain = [];
  let n = btn;
  for (let i = 0; i < 8 && n; i++) { const cs = getComputedStyle(n); chain.push(n.tagName + '.' + String(n.className).trim().replace(/\s+/g,'.').slice(0,60) + ' disp=' + cs.display); n = n.parentElement; }
  out.navChain = chain;
  out.styleTag = !!document.getElementById('fd-options-style');
  return JSON.stringify(out, null, 1);
})()"""
print(str(cdp.eval(js))[:3000])
d = cdp.send('Page.captureScreenshot', format='png')
open('/workspace/.scratch/options_wide2.png','wb').write(base64.b64decode(d['data']))
print('SHOT_SAVED')
cdp.ws.close()
