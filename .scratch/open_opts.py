import sys, time
sys.path.insert(0, '/workspace/client/shell/tools')
import verify_figures as vf

targets = vf.http_json('/json')
doc = next(t for t in targets if t['type'] == 'page')
cdp = vf.CDP(doc['webSocketDebuggerUrl'])
base = doc['url'].split('document.html')[0]
print(cdp.eval(f"(() => {{ window.open('{base}options.html#settings-services'); return 'OPENED'; }})()"))
cdp.ws.close()
time.sleep(5)
