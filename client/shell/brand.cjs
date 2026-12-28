// 桌面壳品牌与主题定制：以注入方式改造插件文档页（不修改插件源码）。
// 1) 去页脚（让语言更近/开源项目） 2) 品牌改名换图标 3) 靛蓝配色 4) 修复“设置”打不开（Electron 无 chrome.tabs.create）
const BRAND = 'TranslateDoc';
// 需要替换掉的旧品牌字样（文本节点 / title 全量替换）
const OLD_NAMES = ['流畅阅读', 'FluentRead', 'FluentDoc'];

const THEME_CSS = `
:root {
  --brand: #6366f1 !important;
  --brand-strong: #818cf8 !important;
  --brand-soft: rgba(99, 102, 241, .16) !important;
  --fr-color-brand-action: #4f46e5 !important;
  --fr-color-brand-action-hover: #6366f1 !important;
  --fr-color-brand-action-gradient: linear-gradient(135deg, #6366f1, #4338ca) !important;
  --fr-color-brand-action-gradient-hover: linear-gradient(135deg, #818cf8, #4f46e5) !important;
  --fr-shadow-brand-action: 0 4px 14px rgba(79, 70, 229, .24) !important;
  --fr-shadow-brand-action-hover: 0 5px 16px rgba(79, 70, 229, .32) !important;
}
/* 品牌区/工具栏的扩展图标一律隐藏（用户要求去掉图标，且 data-URI 图标在部分环境渲染为破图占位符） */
img[src*="/icon/"] { display: none !important; }
/* 去掉“加入学习材料/更新学习位置”按钮（用户要求） */
.material-save-button { display: none !important; }
/* 桌面简化版（用户要求去掉截图红框控件）：阅读/校订切换、原版排版、批注、智能高亮、翻译设置、听读同步、源语言与术语库 */
.reader-toolbar .reader-tabs,
.pdf-presentation-control,
.pdf-annotations,
.pdf-information-highlight,
.toolbar-settings-toggle,
.read-along-trigger,
.document-settings-button { display: none !important; }
/* 离线版：设置页服务目录只保留自定义服务（custom/custom:/custom-script:），
   内置外部服务一律隐藏（属性匹配，不依赖文案，作为 JS 文本过滤的兜底）。 */
.library-item:has(.library-select:not([data-service-value^="custom"])) { display: none !important; }
.directory-section:not(:has(.library-select[data-service-value^="custom"])) { display: none !important; }
`;

const BRAND_JS = `(() => {
  if (window.__fluentdocShell) {
    // 已初始化过：仅重跑一次应用（Vue 可能晚渲染）
    if (window.__fluentdocApply) window.__fluentdocApply();
    return;
  }
  window.__fluentdocShell = true;
  var BRAND = '${BRAND}';
  var IS_OPTIONS = location.pathname.indexOf('options.html') >= 0;
  function applyBrand() {
    // 所有扩展图标（品牌区“A中”图标等）直接隐藏，不再替换为 data-URI 图标
    // （部分环境渲染为破图占位符）。阅读器工具栏“返回首页”按钮只有一枚图标，
    // 隐藏后补一个纯文本“‹”字形，保证返回入口仍可见可点。
    var imgs = document.querySelectorAll('img[src*="/icon/"]');
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      var homeBtn = img.closest ? img.closest('.taskbar-home-button') : null;
      img.style.setProperty('display', 'none', 'important');
      if (homeBtn && !homeBtn.querySelector('.fd-home-glyph')) {
        // 内联 SVG 箭头（非 img/data-URI，不受扩展页 CSP 影响）：圆润的“←”
        var glyph = document.createElement('span');
        glyph.className = 'fd-home-glyph';
        glyph.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;color:inherit';
        var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', '17');
        svg.setAttribute('height', '17');
        svg.setAttribute('aria-hidden', 'true');
        svg.innerHTML = '<path d="M19.5 12H5m0 0 6.2-6.2M5 12l6.2 6.2" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>';
        glyph.appendChild(svg);
        homeBtn.appendChild(glyph);
      }
    }
    var brand = document.querySelector('.document-brand');
    if (!brand) {
      var heads = document.querySelectorAll('[class*="brand"] strong, [class*="brand"] h1, [class*="brand"] b, header strong, header h1');
      for (var j = 0; j < heads.length; j++) {
        var ht = (heads[j].textContent || '').trim();
        if (ht === '流畅阅读' || ht === 'FluentRead' || ht === 'FluentDoc') { brand = heads[j].parentElement; break; }
      }
    }
    if (brand) brand.setAttribute('aria-label', BRAND + ' 文档翻译');
  }
  function applyOptionsSimplify() {
    // 设置页只保留“自定义模型服务商”配置：隐藏左侧导航与其它服务分组
    if (!IS_OPTIONS) return;
    if (!document.getElementById('fd-options-style')) {
      var style = document.createElement('style');
      style.id = 'fd-options-style';
      style.textContent = '.sidebar, .mobile-settings-navigation { display: none !important; }';
      document.head.appendChild(style);
    }
    if (location.hash !== '#settings-services') {
      var link = document.querySelector('a[href="#settings-services"], [data-section="settings-services"]');
      if (link) { link.click(); } else { location.hash = '#settings-services'; }
    }
    // 服务分区顶部页签（机器翻译/云服务厂商/模型服务商/聚合平台与接口/自定义服务）：
    // 只留“自定义服务”，并自动进入。
    var CUSTOM = '自定义服务';
    var sub = document.querySelector('.settings-subnavigation, .service-group-navigation');
    if (sub) {
      var btns = sub.querySelectorAll('button');
      for (var k = 0; k < btns.length; k++) {
        var tt = (btns[k].textContent || '').trim();
        if (tt.indexOf(CUSTOM) === 0) {
          btns[k].style.setProperty('display', '', 'important');
          if (!btns[k].__fdCustomClicked && tt === CUSTOM) { btns[k].__fdCustomClicked = true; btns[k].click(); }
        } else {
          btns[k].style.setProperty('display', 'none', 'important');
        }
      }
    }
    // 左侧服务目录：隐藏搜索框与“自定义服务”以外的分组（内置服务商不展示）。
    var search = document.querySelector('.catalog-search');
    if (search) search.style.setProperty('display', 'none', 'important');
    var groups = document.querySelectorAll('.service-groups > *');
    for (var g = 0; g < groups.length; g++) {
      var gt = (groups[g].textContent || '').trim();
      groups[g].style.setProperty('display', gt.indexOf(CUSTOM) === 0 ? '' : 'none', 'important');
    }
    // 自动选中第一个自定义服务，右侧直接呈现其模型/接口配置。
    // 注意：library-select 的 closest('[class*="group"]') 会命中公共容器
    // .service-groups，必须按 .service-groups 的直接子节点（分组）文本判定。
    var gwrap = document.querySelector('.service-groups');
    if (gwrap) {
      var kids = gwrap.children;
      for (var g2 = 0; g2 < kids.length; g2++) {
        if ((kids[g2].textContent || '').trim().indexOf(CUSTOM) !== 0) continue;
        var pick = kids[g2].querySelector('.library-select');
        if (pick && !pick.__fdAutoPicked) { pick.__fdAutoPicked = true; pick.click(); }
        break;
      }
    }
  }
  function applyFooter() {
    var nodes = document.querySelectorAll('span, a, div, p');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.childElementCount > 0 || !node.parentElement || node === document.body) continue;
      var text = node.textContent || '';
      if (text.indexOf('让语言更近') >= 0 || text.indexOf('让世界更大') >= 0 || text.indexOf('开源项目') >= 0) {
        node.remove();
      }
    }
  }
  function applySettings() {
    // Electron 未实现 chrome.tabs.create：document 页“设置”按钮点击后无响应。
    // 捕获点击改用 window.open（壳的 setWindowOpenHandler 会开子窗口）。
    try {
      if (window.chrome && !window.chrome.tabs) {
        Object.defineProperty(window.chrome, 'tabs', {
          value: { create: function (options) { window.open((options && options.url) || ''); return Promise.resolve({}); } },
          configurable: true,
        });
      }
    } catch (e) { /* 只读则忽略，按钮捕获逻辑兜底 */ }
    document.addEventListener('click', function (event) {
      var el = event.target && event.target.closest ? event.target.closest('button, a, [role="button"]') : null;
      if (!el) return;
      var label = (el.textContent || '').trim();
      if (label !== '设置' && label !== 'Settings') return;
      event.preventDefault();
      event.stopPropagation();
      // 简化版设置：一律直达“翻译服务（模型配置）”分区
      window.open(chrome.runtime.getURL('options.html') + '#settings-services');
    }, true);
  }
  function applyText() {
    // 兜底：把页面里所有旧品牌字样（流畅阅读/FluentRead/FluentDoc，含按钮、
    // 下拉项、说明文字、title）替换为壳品牌 TranslateDoc
    var OLD = ${JSON.stringify(OLD_NAMES)};
    function swap(str) {
      for (var i = 0; i < OLD.length; i++) {
        if (str.indexOf(OLD[i]) >= 0) str = str.split(OLD[i]).join(BRAND);
      }
      return str;
    }
    if (document.title && document.title !== swap(document.title)) document.title = swap(document.title);
    if (!document.body) return;
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue && OLD.some(function (w) { return node.nodeValue.indexOf(w) >= 0; })) {
        node.nodeValue = swap(node.nodeValue);
      }
    }
  }
  var fdBackBusy = false;
  function fdPauseThenBack(btn) {
    // 翻译中“返回”被插件禁用（防丢数据）：先替用户点“暂停”，待批次停止后
    // 再触发原生返回流程（弹出“打开另一份文档?”确认框）。
    if (fdBackBusy) return;
    fdBackBusy = true;
    var pause = Array.from(document.querySelectorAll('button')).find(function (b) {
      return (b.textContent || '').trim() === '暂停' && !b.disabled;
    });
    if (pause) pause.click();
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (!btn.isConnected || !btn.disabled) {
        clearInterval(timer);
        fdBackBusy = false;
        var proxy = document.querySelector('.fd-home-proxy');
        if (proxy) proxy.remove();
        if (btn.isConnected) btn.click();
        return;
      }
      if (tries > 80) { clearInterval(timer); fdBackBusy = false; }
    }, 250);
  }
  function applyHomeGuard() {
    // 覆盖层代理：不篡改 Vue 维护的 disabled 属性，只在按钮禁用期间挡住点击，
    // 转为“暂停→返回”流程；按钮可用时移除代理，走插件原生行为。
    var btn = document.querySelector('.taskbar-home-button');
    var proxy = document.querySelector('.fd-home-proxy');
    if (!btn || !btn.disabled) { if (proxy) proxy.remove(); return; }
    var rect = btn.getBoundingClientRect();
    if (rect.width <= 0) return;
    if (!proxy) {
      proxy = document.createElement('div');
      proxy.className = 'fd-home-proxy';
      proxy.title = '返回首页（翻译中：将先暂停）';
      proxy.addEventListener('click', function () { fdPauseThenBack(btn); });
      document.body.appendChild(proxy);
    }
    proxy.style.cssText = 'position:fixed;z-index:2147483000;cursor:pointer;border-radius:8px;' +
      'left:' + rect.left + 'px;top:' + rect.top + 'px;width:' + rect.width + 'px;height:' + rect.height + 'px';
  }
  function applyBatchGuard() {
    // 桌面端默认开启“多段合并翻译”（batch-default-on 版本）：合批让模型一次看到
    // 多段上下文，译文更连贯。历史 profile 可能存有旧版守护写入的“关闭”状态，
    // 这里在未手动动过复选框时强制勾选回来（isTrusted 区分用户点击），
    // 用户仍可随时手动关闭，本会话内不再干预。
    // 注意：图表翻译开关与批量翻译共用 .document-batch-translation 样式类，
    // 必须排除 .document-figure-translation / data-testid，否则会把图表开关误改。
    var inputs = document.querySelectorAll(
      '.document-batch-translation:not(.document-figure-translation) input[type="checkbox"]');
    for (var j = 0; j < inputs.length; j++) {
      var inp = inputs[j];
      if (!inp.__fdGuardBound) {
        inp.__fdGuardBound = true;
        inp.addEventListener('click', function (e) { if (e.isTrusted) this.__fdUserTouched = true; }, true);
      }
      if (inp.__fdUserTouched || inp.checked) continue;
      // 翻译进行中该复选框被 disabled（点不动）：临时解禁点击后再还原，
      // Vue v-model 经原生事件同步，任务随即改走合批请求。
      var wasDisabled = inp.disabled;
      if (wasDisabled) inp.disabled = false;
      inp.click();
      if (wasDisabled) inp.disabled = true;
    }
  }
  // 内置外部服务显示名目录（与 src/core/config/catalog/options.ts 中文原文对齐）。
  // 离线版：运行主机不能连外网，翻译服务下拉一律隐藏内置服务，只留自定义服务。
  var BUILTIN_SERVICE_LABELS = new Set([
    '机器翻译', '云服务厂商', 'AI翻译', '免费翻译服务组合', 'B站翻译', 'MyMemory', '微软翻译',
    '谷歌翻译', 'DeepL', 'DeepLX', '小牛翻译', '有道翻译', '浏览器内置翻译', '本地模型翻译',
    '腾讯云翻译', '谷歌云翻译', 'Azure 翻译', '阿里云机器翻译', '百度翻译', '火山引擎翻译',
    'DeepSeek', '千问/Qwen', '字节豆包', '月之暗面/Kimi', '智谱/GLM', '腾讯混元模型',
    '腾讯混元翻译', '文心一言', 'MiniMax', '小米 MiMo', '阶跃星辰', 'OpenAI', 'ChatGPT 套餐',
    'Gemini', 'Claude', 'Grok (X.AI)', '硅基流动', 'New API', '无问芯穹', 'OpenRouter', 'Groq',
    'Azure', 'Mistral AI', 'Cohere', 'Cerebras', 'Together AI', 'Fireworks AI', 'DeepInfra',
    'Perplexity', 'Runcrate', 'CloudGPU', 'Cheaper Inference', 'cheapaimodel', 'Ollama',
    'Rapid-MLX',
  ]);
  function isBuiltinServiceLabel(text) {
    if (!text) return false;
    if (BUILTIN_SERVICE_LABELS.has(text)) return true;
    // “跟随默认 · 某服务”：默认服务多为内置免费组合，离线环境同样不可用
    if (text.indexOf('跟随默认') === 0) return true;
    // 官方免费试用类服务（如 “Ours 大模型翻译（免费试用）”）
    if (text.indexOf('免费试用') >= 0) return true;
    return false;
  }
  function applyServiceGuard() {
    // 各“翻译服务”下拉（ElSelect popper 挂到 .document-app / .document-settings-dialog，
    // li.el-select-dropdown__item 无 data-value，只能按精确文本匹配）。
    // 目标语言/模型下拉的选项名不会命中内置服务名，不受影响。
    var items = document.querySelectorAll('.el-select-dropdown__item');
    for (var i = 0; i < items.length; i++) {
      var li = items[i];
      var hidden = isBuiltinServiceLabel((li.textContent || '').trim());
      li.style.setProperty('display', hidden ? 'none' : '', 'important');
    }
  }
  // ===== 默认自定义服务播种（离线局域网模型，用户指定）=====
  // 主进程启动时开一个隐藏 options 窗口，由这里走插件自己的
  // “＋自定义服务”对话框（data-testid 稳定）填入配置并设为默认。
  // 幂等：目录里已有同名服务即跳过；用户删除后下次启动会再补回。
  var SEED_PROVIDER = {
    name: '局域网 Qwen4-35B',
    endpoint: 'http://192.9.100.141:30113/v1',
    apiKey: 'dummy',
    model: 'qwen4-35b-4npu',
  };
  function fdSeedFill(testid, value) {
    var el = document.querySelector('[data-testid="' + testid + '"]');
    if (!el) return false;
    var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  function fdSeedFinish(state) {
    window.__fdSeedState = state;
    if (window.__fdSeedTimer) { clearInterval(window.__fdSeedTimer); window.__fdSeedTimer = 0; }
  }
  function applyProviderSeed() {
    if (!IS_OPTIONS) return;
    if (window.__fdSeedState === 'done' || window.__fdSeedState === 'skip' || window.__fdSeedState === 'error') return;
    if (!window.__fdSeedTimer) {
      window.__fdSeedState = 'pending';
      window.__fdSeedStep = 0;
      window.__fdSeedT0 = Date.now();
      window.__fdSeedTimer = setInterval(applyProviderSeed, 700);
      return;
    }
    if (Date.now() - window.__fdSeedT0 > 120000) { fdSeedFinish('error'); return; }
    var bodyText = document.body ? document.body.innerText : '';
    var step = window.__fdSeedStep;
    if (step === 0) {
      if (bodyText.indexOf(SEED_PROVIDER.name) >= 0) { fdSeedFinish('skip'); return; }
      var add = document.querySelector('[data-testid="custom-service-add"]');
      if (add) { add.click(); window.__fdSeedStep = 1; }
      return;
    }
    if (step === 1) {
      if (!document.querySelector('[data-testid="custom-service-dialog"]')) return;
      var typeBtn = document.querySelector('[data-testid="custom-service-type-interface"]');
      if (typeBtn) typeBtn.click();
      window.__fdSeedStep = 2;
      return;
    }
    if (step === 2) {
      var ok = fdSeedFill('custom-service-name', SEED_PROVIDER.name)
        && fdSeedFill('custom-service-endpoint', SEED_PROVIDER.endpoint)
        && fdSeedFill('custom-service-api-key', SEED_PROVIDER.apiKey)
        && fdSeedFill('custom-service-model', SEED_PROVIDER.model);
      if (ok) window.__fdSeedStep = 3;
      return;
    }
    if (step === 3) {
      var save = document.querySelector('[data-testid="custom-service-save"]');
      if (save) { save.click(); window.__fdSeedStep = 4; }
      return;
    }
    if (step === 4) {
      if (document.querySelector('[data-testid="custom-service-dialog"]')) return;
      if (bodyText.indexOf(SEED_PROVIDER.name) < 0) return;
      // 设为全局默认服务：文档页“跟随默认”即指向局域网模型
      var def = document.querySelector('[data-set-default-service-button]');
      if (def) def.click();
      fdSeedFinish('done');
    }
  }
  function applyAll() { applyBrand(); applyFooter(); applyText(); applyOptionsSimplify(); applyBatchGuard(); applyHomeGuard(); applyServiceGuard(); applyProviderSeed(); }
  var timer = 0;
  new MutationObserver(function () {
    clearTimeout(timer);
    timer = setTimeout(applyAll, 120);
  }).observe(document.documentElement, { childList: true, subtree: true });
  window.__fluentdocApply = applyAll;
  applyAll();
  applySettings();
})()`;

module.exports = { BRAND, OLD_NAMES, THEME_CSS, BRAND_JS };
