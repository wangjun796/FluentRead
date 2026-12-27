import sys, time, base64
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf

def shot_to(cdp, path):
    d = cdp.send('Page.captureScreenshot', format='png')
    open(path, 'wb').write(base64.b64decode(d['data']))
    print('saved', path)

def main():
    targets = vf.http_json('/json')
    doc = next(t for t in targets if t['type'] == 'page' and 'document.html' in t['url'])
    cdp = vf.CDP(doc['webSocketDebuggerUrl'])
    cdp.send('Runtime.enable')
    cdp.send('DOM.enable')
    cdp.send('Page.enable')
    # find the file input node
    root = cdp.send('DOM.getDocument')['root']
    # simpler: query selector
    q = cdp.send('DOM.querySelector', nodeId=root['nodeId'], selector='input[type="file"]')
    nid = q['nodeId']
    print('file input nodeId', nid)
    cdp.send('DOM.setFileInputFiles', files=['/workspace/.scratch/mini.pdf'], nodeId=nid)
    # wait for workspace
    ok = vf.wait_eval(cdp, "(() => !!document.querySelector('.document-taskbar'))()", True, timeout=40)
    print('workspace:', ok)
    time.sleep(3)
    # check visibility of red-box controls
    js = r"""(() => {
      const sels = ['.reader-tabs', '.pdf-presentation-control', '.pdf-annotations', '.pdf-information-highlight', '.toolbar-settings-toggle', '.read-along-trigger', '.document-settings-button', '.material-save-button'];
      const out = {};
      for (const s of sels) {
        const els = document.querySelectorAll(s);
        out[s] = Array.from(els).map(e => getComputedStyle(e).display);
      }
      out.kept = {};
      for (const s of ['.taskbar-home-button', '.reader-controls-slot', '.taskbar-actions']) {
        const e = document.querySelector(s);
        out.kept[s] = e ? getComputedStyle(e).display : 'ABSENT';
      }
      return JSON.stringify(out);
    })()"""
    print('doc visibility:', cdp.eval(js))
    shot_to(cdp, '/workspace/.scratch/doc_toolbar_after.png')
    cdp.ws.close()

    # options page
    import urllib.parse
    base = doc['url'].split('document.html')[0]
    cdp2 = vf.CDP(doc['webSocketDebuggerUrl'])
    cdp2.eval(f"(() => {{ window.open('{base}options.html#settings-services'); return 1; }})()")
    cdp2.ws.close()
    time.sleep(6)
    targets = vf.http_json('/json')
    opts = [t for t in targets if t['type'] == 'page' and 'options.html' in t['url']]
    cdp3 = vf.CDP(opts[-1]['webSocketDebuggerUrl'])
    js3 = r"""(() => {
      const out = {};
      const sub = document.querySelector('.settings-subnavigation');
      out.subnav = sub ? Array.from(sub.querySelectorAll('button')).map(b => b.textContent.trim().slice(0,10) + ':' + getComputedStyle(b).display) : 'NONE';
      const gw = document.querySelector('.service-groups');
      out.groups = gw ? Array.from(gw.children).map(g => (g.textContent||'').trim().slice(0,8) + ':' + getComputedStyle(g).display) : 'NONE';
      out.detail = (document.querySelector('.settings-page-panel') || document.body).innerText.slice(0, 300);
      return JSON.stringify(out, null, 1);
    })()"""
    print('options:', str(cdp3.eval(js3))[:2500])
    shot_to(cdp3, '/workspace/.scratch/options_after.png')
    cdp3.ws.close()

main()
