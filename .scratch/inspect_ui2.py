import json, sys, time, base64
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf

def main():
    targets = vf.http_json('/json')
    opts = [t for t in targets if t['type'] == 'page' and 'options.html' in t['url']]
    cdp = vf.CDP(opts[0]['webSocketDebuggerUrl'])
    js = r"""(() => {
      // find the tab button 自定义服务 and click it
      const btns = Array.from(document.querySelectorAll('button'));
      const tab = btns.find(b => (b.textContent||'').trim() === '自定义服务');
      if (!tab) return 'NO_TAB';
      tab.click();
      return 'CLICKED';
    })()"""
    print(cdp.eval(js))
    time.sleep(2)
    js2 = r"""(() => {
      const out = {};
      const chain = (el) => { const a=[]; let n=el; for(let i=0;i<6&&n;i++){a.push(n.tagName+'.'+String(n.className).split(' ').slice(0,3).join('.')); n=n.parentElement;} return a; };
      const btns = Array.from(document.querySelectorAll('button'));
      const tab = btns.find(b => (b.textContent||'').trim() === '自定义服务');
      out.tabChain = tab ? chain(tab) : null;
      // visible headings and cards after click
      out.h = Array.from(document.querySelectorAll('h1,h2,h3,h4,strong')).map(e=>e.textContent.trim().slice(0,40)).slice(0,30);
      // left service list container
      const svc = btns.find(b => (b.textContent||'').trim().startsWith('模型服务商'));
      out.svcChain = svc ? chain(svc) : null;
      // main region text
      const main = document.querySelector('main, [class*="content"], [class*="panel"]');
      out.mainCls = main ? String(main.className) : '';
      out.bodyText = (document.body.innerText||'').slice(0, 1200);
      return JSON.stringify(out, null, 1);
    })()"""
    print(str(cdp.eval(js2))[:6000])
    shot = cdp.send('Page.captureScreenshot', format='png')
    open('/workspace/.scratch/options_custom.png','wb').write(base64.b64decode(shot['data']))
    print('SHOT_SAVED')
    cdp.ws.close()

main()
