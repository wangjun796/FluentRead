import json, urllib.request, websocket
targets = json.load(urllib.request.urlopen('http://127.0.0.1:9228/json', timeout=3))
opt = next(t for t in targets if t.get('type') == 'page' and 'options.html' in t['url'])
ws = websocket.create_connection(opt['webSocketDebuggerUrl'], timeout=15)
ws.send(json.dumps({'id': 1, 'method': 'Runtime.evaluate', 'params': {
    'expression': '''JSON.stringify([...document.querySelectorAll("*")].filter((el) =>
        el.childElementCount === 0 && (el.textContent || "").includes("流畅阅读"))
        .map((el) => ({tag: el.tagName, cls: String(el.className).slice(0, 50), text: el.textContent.trim().slice(0, 40),
        parent: el.parentElement ? el.parentElement.tagName + "." + String(el.parentElement.className).slice(0, 40) : ""})))''',
    'returnByValue': True}}))
while True:
    m = json.loads(ws.recv())
    if m.get('id') == 1:
        print(m['result']['result']['value'])
        break
