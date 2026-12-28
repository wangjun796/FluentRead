#!/usr/bin/env python3
"""离线版验证：文档页翻译服务下拉只留自定义服务；设置页目录只留自定义服务分组。"""
import sys, time, json
sys.path.insert(0, '/workspace/client/shell/tools')
from verify_figures import CDP, wait_eval, http_json

def find_page(kw):
    for p in http_json('/json'):
        if p.get('type') == 'page' and kw in (p.get('url') or ''):
            return p['webSocketDebuggerUrl']
    return None

def main():
    # 1) 文档页：进入工作区（点首页最近翻译）
    ws = find_page('document.html')
    assert ws, 'document.html page not found'
    cdp = CDP(ws)
    cdp.send('Runtime.enable')
    # 若还在首页（无工具栏服务选择器），点最近条目进入工作区
    for _ in range(20):
        has = cdp.eval("!!document.querySelector('.toolbar-service')")
        if has:
            break
        cdp.eval("""(() => {
          const btns = Array.from(document.querySelectorAll('button'));
          const hit = btns.find(b => (b.textContent||'').includes('original.pdf') && (b.textContent||'').includes('PDF'));
          if (hit) hit.click();
          setTimeout(() => {
            const ok = Array.from(document.querySelectorAll('button')).find(b =>
              ['打开','继续','确认','是'].includes((b.textContent||'').trim()));
            if (ok) ok.click();
          }, 600);
        })()""")
        time.sleep(2)
    cdp.eval("window.__fluentdocApply && window.__fluentdocApply()")
    time.sleep(0.4)

    # 打开“翻译服务”下拉（工具栏第一个 document-select）
    opened = cdp.eval("""(() => {
      const sel = document.querySelector('.toolbar-service, .document-select');
      if (!sel) return 'no-select';
      const trigger = sel.querySelector('.el-select__wrapper, .select-trigger, input') || sel;
      trigger.dispatchEvent(new MouseEvent('mousedown', {bubbles:true}));
      trigger.click();
      return 'clicked';
    })()""")
    time.sleep(1.2)
    cdp.eval("window.__fluentdocApply && window.__fluentdocApply()")
    time.sleep(0.6)
    items = cdp.eval("""(() => {
      const out = [];
      document.querySelectorAll('.el-select-dropdown').forEach(dd => {
        if (getComputedStyle(dd).display === 'none') return;
        dd.querySelectorAll('.el-select-dropdown__item').forEach(li => {
          out.push({t: (li.textContent||'').trim(),
                    vis: getComputedStyle(li).display !== 'none'});
        });
      });
      return JSON.stringify(out);
    })()""")
    arr = json.loads(items)
    visible = [i['t'] for i in arr if i['vis']]
    hidden = [i['t'] for i in arr if not i['vis']]
    print('DROPDOWN_VISIBLE=', visible)
    print('DROPDOWN_HIDDEN_COUNT=', len(hidden))
    bad = [t for t in visible if t in ('微软翻译','谷歌翻译','免费翻译服务组合','DeepSeek','硅基流动','Ollama','ChatGPT 套餐','千问/Qwen') or t.startswith('跟随默认') or '免费试用' in t]
    assert opened == 'clicked', opened
    assert not bad, f'builtin still visible: {bad}'
    assert visible, 'no visible options at all'

    # 2) 设置页
    ws2 = find_page('options.html')
    if not ws2:
        base = cdp.eval('chrome.runtime.getURL("options.html")')
        cdp.eval('window.open(' + json.dumps(base + '#settings-services') + ')')
        time.sleep(5)
        ws2 = find_page('options.html')
    assert ws2, 'options page not found'
    c2 = CDP(ws2)
    c2.send('Runtime.enable')
    for _ in range(15):
        n = c2.eval("document.querySelectorAll('.library-select').length")
        if n: break
        time.sleep(1)
    c2.eval("window.__fluentdocApply && window.__fluentdocApply()")
    time.sleep(0.8)
    rail = c2.eval("""(() => {
      const out = [];
      document.querySelectorAll('.library-select').forEach(b => {
        const it = b.closest('.library-item');
        out.push({v: b.getAttribute('data-service-value'),
                  vis: !!(it && getComputedStyle(it).display !== 'none')});
      });
      return JSON.stringify(out);
    })()""")
    entries = json.loads(rail)
    vis_entries = [e['v'] for e in entries if e['vis']]
    print('RAIL_VISIBLE=', vis_entries)
    assert vis_entries, 'no visible services in rail'
    assert all(str(v).startswith('custom') for v in vis_entries), f'builtin in rail: {vis_entries}'
    editing = c2.eval("document.querySelector('.service-catalog')?.getAttribute('data-editing-service') || ''")
    print('EDITING=', editing)
    assert str(editing).startswith('custom'), f'editing builtin: {editing}'
    print('OFFLINE_VERIFY_OK')

if __name__ == '__main__':
    main()
