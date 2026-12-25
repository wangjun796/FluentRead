// 桌面壳品牌与主题定制：以注入方式改造插件文档页（不修改插件源码）。
// 1) 去页脚（让语言更近/开源项目） 2) 品牌改名换图标 3) 靛蓝配色 4) 修复“设置”打不开（Electron 无 chrome.tabs.create）
const BRAND = 'FluentDoc';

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
`;

const BRAND_JS = `(() => {
  if (window.__fluentdocShell) {
    // 已初始化过：仅重跑一次应用（Vue 可能晚渲染）
    if (window.__fluentdocApply) window.__fluentdocApply();
    return;
  }
  window.__fluentdocShell = true;
  var BRAND = '${BRAND}';
  var ICON_SVG = '<svg class="fd-brand-icon" viewBox="0 0 48 48" width="26" height="26" aria-hidden="true">' +
    '<defs><linearGradient id="fdg" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="#818cf8"/><stop offset="1" stop-color="#4338ca"/></linearGradient></defs>' +
    '<rect x="4" y="4" width="40" height="40" rx="12" fill="url(#fdg)"/>' +
    '<path d="M15 16h18M15 24h12M15 32h18" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/></svg>';
  function applyBrand() {
    var brand = document.querySelector('.document-brand');
    if (!brand) {
      var heads = document.querySelectorAll('[class*="brand"] strong, [class*="brand"] h1, [class*="brand"] b, header strong, header h1');
      for (var i = 0; i < heads.length; i++) {
        if ((heads[i].textContent || '').trim() === '流畅阅读') { brand = heads[i].parentElement; break; }
      }
    }
    if (brand) {
      var strong = brand.querySelector('strong') || [...brand.children].find((x) => (x.textContent || '').trim() === '流畅阅读');
      if (strong && strong.textContent !== BRAND) strong.textContent = BRAND;
      brand.setAttribute('aria-label', BRAND + ' 文档翻译');
      var media = brand.querySelector('img, svg, picture, [class*="logo"], [class*="icon"]');
      if (media && !media.classList.contains('fd-brand-icon')) {
        var holder = brand.querySelector('.fd-brand-icon-wrap');
        if (!holder) {
          holder = document.createElement('span');
          holder.className = 'fd-brand-icon-wrap';
          holder.innerHTML = ICON_SVG;
          holder.style.cssText = 'display:inline-flex;align-items:center;margin-right:8px';
          brand.insertBefore(holder, brand.firstChild);
        }
        media.style.display = 'none';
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
      var hash = label === 'Settings' ? '#settings-general' : (el.dataset && el.dataset.settingsHash) || '#settings-general';
      window.open(chrome.runtime.getURL('options.html') + hash);
    }, true);
  }
  function applyText() {
    // 兜底：把页面里所有“流畅阅读”字样（按钮/下拉项等）替换为壳品牌
    if (document.title && document.title.indexOf('流畅阅读') >= 0) {
      document.title = document.title.split('流畅阅读').join(BRAND);
    }
    if (!document.body) return;
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue && node.nodeValue.indexOf('流畅阅读') >= 0) {
        node.nodeValue = node.nodeValue.split('流畅阅读').join(BRAND);
      }
    }
  }
  function applyAll() { applyBrand(); applyFooter(); applyText(); }
  var timer = 0;
  new MutationObserver(function () {
    clearTimeout(timer);
    timer = setTimeout(applyAll, 120);
  }).observe(document.documentElement, { childList: true, subtree: true });
  window.__fluentdocApply = applyAll;
  applyAll();
  applySettings();
})()`;

module.exports = { BRAND, THEME_CSS, BRAND_JS };
