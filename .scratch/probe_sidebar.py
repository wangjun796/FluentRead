import sys, time, base64, json
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf
import urllib.request

targets = vf.http_json('/json')
opts = [t for t in targets if t['type'] == 'page' and 'options.html' in t['url']]
if not opts:
    doc = next(t for t in targets if t['type'] == 'page')
    cdp0 = vf.CDP(doc['webSocketDebuggerUrl'])
    base = doc['url'].split('document.html')[0]
    cdp0.eval(f"(() => {{ window.open('{base}options.html#settings-services'); return 1; }})()")
    cdp0.ws.close()
    time.sleep(5)
    targets = vf.http_json('/json')
    opts = [t for t in targets if t['type'] == 'page' and 'options.html' in t['url']]
o = opts[0]
print('window size:', o.get('windowId'))
# resize via browser CDP
bws = vf.CDP([t for t in targets if t['type']=='page'][0]['webSocketDebuggerUrl'])
wid = None
# get windowId through Browser.getWindowForTarget
try:
    r = bws.send('Browser.getWindowForTarget', targetId=o['id'])
    wid = r['windowId']
    bws.send('Browser.setWindowBounds', windowId=wid, bounds={'width': 2000, 'height': 1250})
    print('resized', wid)
except Exception as e:
    print('resize fail', e)
bws.ws.close()
time.sleep(3)
cdp = vf.CDP(o['webSocketDebuggerUrl'])
js = r"""(() => {
  const out = {};
  // find the element containing 通用设置/翻译服务 nav group toggles
  const btn = Array.from(document.querySelectorAll('button')).find(b => (b.textContent||'').trim() === '通用设置');
  const chain = [];
  let n = btn;
  for (let i = 0; i < 8 && n; i++) { chain.push(n.tagName + '.' + String(n.className).trim().replace(/\s+/g,'.').slice(0,70)); n = n.parentElement; }
  out.navChain = chain;
  out.viewport = [innerWidth, innerHeight];
  // candidate sidebar containers and their computed display
  for (const s of ['.sidebar', '.settings-navigation', '.settings-sidebar', 'aside', '.nav', '.navigation', '.desktop-settings-navigation', '.settings-nav']) {
    const els = document.querySelectorAll(s);
    if (els.length) out[s] = Array.from(els).slice(0,3).map(e => ({cls:String(e.className).slice(0,60), disp:getComputedStyle(e).display, w: e.getBoundingClientRect().width|0}));
  }
  return JSON.stringify(out, null, 1);
})()"""
print(str(cdp.eval(js))[:4000])
d = cdp.send('Page.captureScreenshot', format='png')
open('/workspace/.scratch/options_wide.png','wb').write(base64.b64decode(d['data']))
print('SHOT_SAVED')
cdp.ws.close()
