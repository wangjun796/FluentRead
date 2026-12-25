import json, sys, time, urllib.request
import websocket

def cdp(ws, mid, method, params=None):
    ws.send(json.dumps({'id': mid, 'method': method, 'params': params or {}}))
    while True:
        msg = json.loads(ws.recv())
        if msg.get('id') == mid:
            if 'error' in msg:
                raise RuntimeError(f"{method}: {msg['error']}")
            return msg.get('result', {})

def evaluate(ws, mid, expression):
    r = cdp(ws, mid, 'Runtime.evaluate', {
        'expression': expression, 'returnByValue': True, 'awaitPromise': True})
    return r.get('result', {}).get('value')

def main():
    for attempt in range(30):
        try:
            targets = json.load(urllib.request.urlopen('http://127.0.0.1:9228/json', timeout=2))
            break
        except Exception:
            time.sleep(1)
    else:
        print('NO_DEBUG_PORT'); sys.exit(1)

    pages = [t for t in targets if t.get('type') == 'page']
    print('TARGETS', [(t['title'][:24], t['url'][:60]) for t in pages])
    doc = next((t for t in pages if 'document.html' in t['url']), None)
    if not doc:
        print('NO_DOC_PAGE'); sys.exit(1)

    ws = websocket.create_connection(doc['webSocketDebuggerUrl'], timeout=15)
    cdp(ws, 0, 'Page.enable')
    # 等待注入重试窗口（600/1800/3500ms）
    ok = False
    for _ in range(10):
        time.sleep(2)
        report = evaluate(ws, 1, '''JSON.stringify({
            brand: (document.querySelector(".document-brand strong")||{}).textContent || "",
            brandHeads: [...document.querySelectorAll("strong,h1")].map(x=>x.textContent.trim()).filter(t=>t.includes("流畅")).length,
            footerGone: !document.body.innerText.includes("让语言更近") && !document.body.innerText.includes("开源项目"),
            brandVar: getComputedStyle(document.documentElement).getPropertyValue("--brand").trim(),
            newIcon: Boolean(document.querySelector(".fd-brand-icon")),
            title: document.title
        })''')
        r = json.loads(report)
        if r['brandVar'] == '#6366f1' and r['brand'] == 'TranslateDoc' and r['footerGone']:
            ok = True
            break
    print('DOC ' + report)
    # 触发设置点击，验证子窗口注入
    evaluate(ws, 2, '''(() => {
        const el = [...document.querySelectorAll("button,a,[role=button]")].find(x => (x.textContent||"").trim() === "设置");
        if (el) el.click();
        return Boolean(el);
    })()''')
    time.sleep(8)
    targets = json.load(urllib.request.urlopen('http://127.0.0.1:9228/json', timeout=3))
    opt = next((t for t in targets if t.get('type') == 'page' and 'options.html' in t['url']), None)
    if not opt:
        print('NO_OPTIONS_CHILD'); sys.exit(1)
    wso = websocket.create_connection(opt['webSocketDebuggerUrl'], timeout=15)
    cdp(wso, 0, 'Page.enable')
    for _ in range(8):
        time.sleep(2)
        oreport = evaluate(wso, 1, '''JSON.stringify({
            hasFlunchang: document.body.innerText.includes("流畅阅读"),
            footerGone: !document.body.innerText.includes("让语言更近"),
            brandVar: getComputedStyle(document.documentElement).getPropertyValue("--brand").trim()
        })''')
        ro = json.loads(oreport)
        if ro['brandVar'] == '#6366f1' and not ro['hasFlunchang'] and ro['footerGone']:
            break
    print('OPTIONS ' + oreport)
    shot = cdp(wso, 9, 'Page.captureScreenshot', {'format': 'png'})
    import base64
    open('/tmp/verify-options.png', 'wb').write(base64.b64decode(shot['data']))
    shot = cdp(ws, 10, 'Page.captureScreenshot', {'format': 'png'})
    open('/tmp/verify-doc.png', 'wb').write(base64.b64decode(shot['data']))
    ws.close(); wso.close()
    print('VERIFY_' + ('OK' if ok and not ro['hasFlunchang'] else 'FAIL'))
    sys.exit(0 if (ok and not ro['hasFlunchang']) else 2)

main()
