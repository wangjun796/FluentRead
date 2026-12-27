import json, sys, time, base64
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf

def main():
    targets = vf.http_json('/json')
    opts = [t for t in targets if t['type'] == 'page' and 'options.html' in t['url']]
    cdp = vf.CDP(opts[0]['webSocketDebuggerUrl'])
    js = r"""(() => {
      const btns = Array.from(document.querySelectorAll('.service-catalog button'));
      const sf = btns.find(b => (b.textContent||'').includes('SiliconFlow'));
      if (!sf) return 'NO_SF_BTN:' + btns.length;
      sf.click();
      return 'CLICKED ' + String(sf.className).slice(0,60);
    })()"""
    print(cdp.eval(js))
    time.sleep(2)
    js2 = r"""(() => {
      const out = {};
      const main = document.querySelector('.settings-page-panel');
      // right detail column: find element after .service-groups
      const groups = document.querySelector('.service-groups');
      out.siblings = groups ? Array.from(groups.parentElement.children).map(c=>c.tagName+'.'+String(c.className).slice(0,50)) : [];
      out.text = (main?main.innerText:'').slice(0,700);
      return JSON.stringify(out, null, 1);
    })()"""
    print(str(cdp.eval(js2))[:3500])
    shot = cdp.send('Page.captureScreenshot', format='png')
    open('/workspace/.scratch/options_sf2.png','wb').write(base64.b64decode(shot['data']))
    print('SHOT_SAVED')
    cdp.ws.close()

main()
