import json, sys, time, base64
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf
import urllib.request

def close_all_options():
    for t in vf.http_json('/json'):
        if t['type'] == 'page' and 'options.html' in t['url']:
            try:
                urllib.request.urlopen(f"http://127.0.0.1:9241/json/close/{t['id']}", timeout=5)
            except Exception as e:
                print('close fail', e)

def main():
    close_all_options()
    time.sleep(1)
    targets = vf.http_json('/json')
    doc = next(t for t in targets if t['type'] == 'page')
    base = doc['url'].split('document.html')[0]
    cdp = vf.CDP(doc['webSocketDebuggerUrl'])
    cdp.eval(f"(() => {{ window.open('{base}options.html#settings-services'); return 'OPENED'; }})()")
    cdp.ws.close()
    time.sleep(6)
    targets = vf.http_json('/json')
    opts = [t for t in targets if t['type'] == 'page' and 'options.html' in t['url']]
    print('targets:', [t['url'][:90] for t in targets])
    if not opts:
        print('NO_OPTIONS_TARGET'); return
    cdp = vf.CDP(opts[0]['webSocketDebuggerUrl'])
    js = r"""(() => {
      const out = {};
      const pick = (sel) => Array.from(document.querySelectorAll(sel)).map(e => ({
        tag: e.tagName, cls: String(e.className).slice(0,90), txt: (e.textContent||'').trim().slice(0,50),
        href: e.getAttribute('href')||''
      }));
      out.tabs = pick('[role="tab"], [class*="tablist"] *, nav button');
      out.h = Array.from(document.querySelectorAll('h1,h2,h3,h4')).map(e=>e.textContent.trim().slice(0,60));
      out.btns = pick('button').slice(0,50);
      out.providerish = pick('[class*="provider"],[class*="service"],[class*="custom"]').slice(0,40);
      out.hash = location.hash;
      return JSON.stringify(out, null, 1);
    })()"""
    print(str(cdp.eval(js))[:9000])
    shot = cdp.send('Page.captureScreenshot', format='png')
    open('/workspace/.scratch/options_before.png','wb').write(base64.b64decode(shot['data']))
    print('SHOT_SAVED')
    cdp.ws.close()

main()
