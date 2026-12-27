import json, sys, time, base64
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf

def main():
    targets = vf.http_json('/json')
    opts = [t for t in targets if t['type'] == 'page' and 'options.html' in t['url']]
    cdp = vf.CDP(opts[0]['webSocketDebuggerUrl'])
    js = r"""(() => {
      const out = {};
      // structure of service catalog list groups
      const groups = Array.from(document.querySelectorAll('.service-catalog [class*="group"]')).slice(0,20);
      out.groupClasses = groups.map(g => ({cls:String(g.className).slice(0,70), txt:(g.textContent||'').trim().slice(0,40)}));
      // click SiliconFlow item
      const items = Array.from(document.querySelectorAll('.service-catalog button, .service-catalog [role="button"], .service-catalog li, .service-catalog [class*="item"]'));
      const sf = items.find(e => (e.textContent||'').includes('SiliconFlow'));
      out.found = !!sf;
      if (sf) { sf.click(); out.clicked = sf.tagName + '.' + String(sf.className).slice(0,60); }
      return JSON.stringify(out, null, 1);
    })()"""
    print(str(cdp.eval(js))[:4000])
    time.sleep(2)
    js2 = r"""(() => {
      const out = {};
      const panel = document.querySelector('.settings-page-panel');
      out.panelText = (panel ? panel.innerText : '').slice(0, 900);
      const heads = Array.from(document.querySelectorAll('h2,h3,[class*="detail"] [class*="title"]')).map(e=>e.textContent.trim().slice(0,40));
      out.heads = heads.slice(0,20);
      return JSON.stringify(out, null, 1);
    })()"""
    print(str(cdp.eval(js2))[:4000])
    shot = cdp.send('Page.captureScreenshot', format='png')
    open('/workspace/.scratch/options_sf.png','wb').write(base64.b64decode(shot['data']))
    print('SHOT_SAVED')
    cdp.ws.close()

main()
