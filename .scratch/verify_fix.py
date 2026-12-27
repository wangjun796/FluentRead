import sys, time, base64
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf

targets = vf.http_json('/json')
doc = next(t for t in targets if t['type'] == 'page' and 'document.html' in t['url'])
cdp = vf.CDP(doc['webSocketDebuggerUrl'])
# 1) delete figure cache db (fresh redraw with new font policy), keep translations
print('delcache:', cdp.eval("(() => new Promise(r => { const q = indexedDB.deleteDatabase('fluentread-pdf-figure-cache'); q.onsuccess = q.onerror = q.onblocked = () => r('DONE'); setTimeout(() => r('TIMEOUT'), 5000); })())"))
# 2) open recent original.pdf
js = r"""(() => {
  if (document.querySelector('.document-taskbar')) return 'ALREADY';
  const b = Array.from(document.querySelectorAll('button, [role="button"]')).find(x => (x.textContent||'').includes('original.pdf'));
  if (!b) return 'NO_ITEM';
  b.click(); return 'CLICKED';
})()"""
print('open:', cdp.eval(js))
print('workspace:', vf.wait_eval(cdp, "(() => !!document.querySelector('.document-taskbar'))()", True, timeout=60))
time.sleep(6)
# 3) trigger translate-all-figures (toolbar shows 翻译全部插图)
jsf = r"""(() => {
  const b = Array.from(document.querySelectorAll('button')).find(x => /翻译全部插图|插图/.test((x.textContent||'')) && !x.disabled);
  if (!b) return 'NO_FIG_BTN:' + Array.from(document.querySelectorAll('button')).map(x=>x.textContent.trim().slice(0,12)).filter(t=>t.includes('插图')).join('|');
  b.click(); return 'FIG_STARTED';
})()"""
print('figures:', cdp.eval(jsf))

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
    cdp.eval(js)
    time.sleep(5)
    d = cdp.send('Page.captureScreenshot', format='png')
    open(f'/workspace/.scratch/fix_p{page}.png', 'wb').write(base64.b64decode(d['data']))
    print('saved', page)

goto(1)
goto(5)
goto(6)
cdp.ws.close()
