import json, sys, time, urllib.request
import websocket

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 9227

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
            targets = json.load(urllib.request.urlopen(f'http://127.0.0.1:{PORT}/json', timeout=2))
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
    ok = False
    for _ in range(10):
        time.sleep(2)
        report = evaluate(ws, 1, '''JSON.stringify({
            brand: (document.querySelector(".document-brand strong")||{}).textContent || "",
            footerGone: !document.body.innerText.includes("让语言更近") && !document.body.innerText.includes("开源项目"),
            brandVar: getComputedStyle(document.documentElement).getPropertyValue("--brand").trim(),
            iconReplaced: [...document.querySelectorAll("img")].some((i) => (i.getAttribute("src")||"").startsWith("data:image/svg")) &&
                          ![...document.querySelectorAll("img")].some((i) => (i.getAttribute("src")||"").includes("/icon/"))
        })''')
        r = json.loads(report)
        if r['brandVar'] == '#6366f1' and r['brand'] == 'TranslateDoc' and r['footerGone'] and r['iconReplaced']:
            ok = True
            break
    print('DOC ' + report)
    # CORS 修复验证：扩展页直接 fetch 局域网模型端点（mock 服务）
    cors = evaluate(ws, 2, '''fetch("http://127.0.0.1:3999/v1/chat/completions", {
        method: "POST", headers: {"Content-Type": "application/json", "Authorization": "Bearer x"},
        body: JSON.stringify({model: "m", messages: [{role: "user", content: "hi"}]})
    }).then((r) => r.json()).then((j) => "FETCH_OK " + j.choices[0].message.content)
      .catch((e) => "FETCH_FAIL " + e.message)''')
    print('CORS ' + str(cors))
    ok = ok and str(cors).startswith('FETCH_OK')
    # 设置按钮 → 子窗口应直达 services 且无侧栏
    evaluate(ws, 3, '''(() => {
        const el = [...document.querySelectorAll("button,a,[role=button]")].find(x => (x.textContent||"").trim() === "设置");
        if (el) el.click();
        return Boolean(el);
    })()''')
    time.sleep(8)
    targets = json.load(urllib.request.urlopen(f'http://127.0.0.1:{PORT}/json', timeout=3))
    opt = next((t for t in targets if t.get('type') == 'page' and 'options.html' in t['url']), None)
    if not opt:
        print('NO_OPTIONS_CHILD'); sys.exit(1)
    wso = websocket.create_connection(opt['webSocketDebuggerUrl'], timeout=15)
    cdp(wso, 0, 'Page.enable')
    for _ in range(8):
        time.sleep(2)
        oreport = evaluate(wso, 1, '''JSON.stringify({
            hash: location.hash,
            sidebarHidden: (() => { const s = document.querySelector(".sidebar"); return s ? getComputedStyle(s).display === "none" : true; })(),
            hasOldName: /流畅阅读|FluentRead|FluentDoc/.test(document.body.innerText),
            footerGone: !document.body.innerText.includes("让语言更近"),
            brandVar: getComputedStyle(document.documentElement).getPropertyValue("--brand").trim()
        })''')
        ro = json.loads(oreport)
        if ro['sidebarHidden'] and not ro['hasOldName']:
            break
    print('OPTIONS ' + oreport)
    ok = ok and ro['sidebarHidden'] and not ro['hasOldName'] and ro['hash'] == '#settings-services'
    import base64
    shot = cdp(ws, 9, 'Page.captureScreenshot', {'format': 'png'})
    open('/tmp/v2-doc.png', 'wb').write(base64.b64decode(shot['data']))
    shot = cdp(wso, 10, 'Page.captureScreenshot', {'format': 'png'})
    open('/tmp/v2-options.png', 'wb').write(base64.b64decode(shot['data']))
    ws.close(); wso.close()
    print('VERIFY_' + ('OK' if ok else 'FAIL'))
    sys.exit(0 if ok else 2)

main()
