import sys, time, base64
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf

targets = vf.http_json('/json')
doc = next(t for t in targets if t['type'] == 'page' and 'document.html' in t['url'])
cdp = vf.CDP(doc['webSocketDebuggerUrl'])
# open recent original.pdf from landing
js = r"""(() => {
  if (document.querySelector('.document-taskbar')) return 'ALREADY';
  const b = Array.from(document.querySelectorAll('button, [role="button"]')).find(x => (x.textContent||'').includes('original.pdf'));
  if (!b) return 'NO_ITEM';
  b.click(); return 'CLICKED';
})()"""
print('open:', cdp.eval(js))
ok = vf.wait_eval(cdp, "(() => !!document.querySelector('.document-taskbar'))()", True, timeout=60)
print('workspace:', ok)
time.sleep(6)

def goto(page):
    js = f"""(() => {{
      const inp = document.querySelector('.pdf-page-control input, input[type="number"]');
      if (!inp) return 'NO_INPUT';
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, '{page}');
      inp.dispatchEvent(new Event('input', {{bubbles: true}}));
      inp.dispatchEvent(new Event('change', {{bubbles: true}}));
      inp.dispatchEvent(new KeyboardEvent('keydown', {{key: 'Enter', bubbles: true}}));
      return 'JUMPED';
    }})()"""
    print(f'page {page}:', cdp.eval(js))
    time.sleep(5)
    d = cdp.send('Page.captureScreenshot', format='png')
    open(f'/workspace/.scratch/base_p{page}.png', 'wb').write(base64.b64decode(d['data']))
    print('saved', page)

goto(1)
goto(5)
goto(6)
cdp.ws.close()
