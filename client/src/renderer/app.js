// 渲染进程界面逻辑：主页 / 文档就绪 / 阅读器 / 设置（基本设置 + 自定义模型）。
const api = window.fluentClient;
const $ = (sel) => document.querySelector(sel);

const LANGS = [
  ['zh-CN', '简体中文 / Simplified Chinese'],
  ['zh-TW', '繁體中文 / Traditional Chinese'],
  ['en', 'English / 英语'],
  ['ja', '日本語 / 日语'],
  ['ko', '한국어 / 韩语'],
  ['fr', 'Français / 法语'],
  ['de', 'Deutsch / 德语'],
  ['es', 'Español / 西班牙语'],
  ['ru', 'Русский / 俄语'],
  ['pt', 'Português / 葡萄牙语'],
];
const langLabel = (code) => (LANGS.find(([c]) => c === code) || [code, code])[1];
const langShort = (code) => langLabel(code).split(' / ')[0];

const FORMATS = [
  ['PDF', 'pdf'], ['TXT', 'txt'], ['MD', 'md'], ['EPUB', 'epub'],
  ['DOCX', 'docx'], ['PPTX', 'pptx'], ['XLSX', 'xlsx'], ['HTML', 'html'],
];
const SUPPORTED_EXT = new Set(['pdf', 'txt', 'md', 'markdown']);

const state = {
  settings: null,
  recent: [],
  view: 'home',
  settingsTab: 'basic',
  doc: null,
  translations: [],
  progress: null,
  baseDone: 0,
  jobId: null,
  editingService: null,
  visibleMode: 'bilingual', // original | bilingual | translation
  zoom: 1,
  currentPage: 1,
  pageImages: {}, // 页码 -> file:// PNG（PDF 页面渲染图）
  renderDone: false,
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.add('hidden'), 2600);
}

function activeService() {
  const s = state.settings;
  return s.services.find((x) => x.id === s.activeServiceId) || s.services[0] || null;
}

function scopeKey() {
  const svc = activeService();
  if (!svc) return 'none';
  return `${svc.id}|${svc.model}|${state.settings.basic.targetLang}`;
}

function formatSize(bytes) {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function applyTheme() {
  const theme = state.settings?.basic.theme || 'system';
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

async function saveSettings() {
  await api.settings.save(state.settings);
}

/* ================= 顶栏 ================= */
function renderTopbar() {
  const svc = activeService();
  const pill = $('#service-pill');
  pill.classList.toggle('unconfigured', !svc);
  pill.querySelector('.service-name').textContent = svc ? svc.name : '未配置翻译服务';
  pill.querySelector('.lang-hint').textContent = `自动检测 → ${langShort(state.settings.basic.targetLang)}`;
}

/* ================= 主页 ================= */
function renderHome() {
  const view = $('#view');
  view.innerHTML = `
  <div class="page">
    <div class="home-grid">
      <div class="card home-main">
        <h1>打开文档，开始双语阅读</h1>
        <p class="sub">本地解析，支持批量导入、双语校订与导出。</p>
        <div class="dropzone" id="dropzone">
          <div class="dz-icon">📄</div>
          <div class="dz-title">把文件拖到这里</div>
          <div class="dz-hint">拖放或点击选择文档（支持批量）</div>
          <button class="btn primary" id="btn-pick">选择文件</button>
        </div>
        <div class="divider">或输入在线 PDF 链接</div>
        <div class="url-row">
          <input id="url-input" placeholder="https://arxiv.org/pdf/1706.03762" spellcheck="false">
          <button class="btn" id="btn-open-url">打开 PDF</button>
        </div>
        <div class="formats">
          <span class="label">支持格式</span>
          ${FORMATS.map(([label, ext]) => `<span class="badge ${SUPPORTED_EXT.has(ext) ? '' : 'muted'} ${ext}">${label}</span>`).join('')}
        </div>
        <p class="privacy-note">🛡 文件仅本地解析，仅发送待译文本至所选服务。</p>
      </div>
      <aside class="home-side">
        <div class="card">
          <h3>最近翻译</h3>
          <div id="recent-list"></div>
        </div>
      </aside>
    </div>
  </div>`;

  const dropzone = $('#dropzone');
  dropzone.addEventListener('click', async () => {
    const files = await api.doc.pickFiles();
    for (const f of files) await openByPath(f);
  });
  dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('drag'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
  dropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag');
    const files = [...e.dataTransfer.files].map((f) => f.path).filter(Boolean);
    for (const f of files) await openByPath(f);
  });
  $('#btn-open-url').addEventListener('click', async () => {
    const url = $('#url-input').value.trim();
    if (!url) return toast('请输入 PDF 链接');
    toast('正在下载文档…');
    try {
      const doc = await api.doc.openUrl(url);
      enterOnboarding(doc);
    } catch (error) {
      toast(`打开失败：${error.message}`);
    }
  });
  renderRecent();
}

function renderRecent() {
  const box = $('#recent-list');
  if (!box) return;
  if (!state.recent.length) {
    box.innerHTML = `
      <div class="empty-recent">
        <div class="icon">🕐</div>
        <p>暂无最近翻译</p>
        <small>翻译过的文档会显示在这里，方便随时继续阅读。</small>
      </div>`;
    return;
  }
  box.innerHTML = state.recent.map((r, i) => `
    <div class="recent-item" data-i="${i}">
      <div class="r-icon">${esc((r.name.split('.').pop() || 'DOC').toUpperCase())}</div>
      <div class="r-meta">
        <div class="r-name">${esc(r.name)}</div>
        <div class="r-sub">${r.paragraphCount} 段 · ${timeAgo(r.updatedAt)}</div>
      </div>
      <button class="r-del" data-del="${esc(r.docId)}" title="移除">✕</button>
    </div>`).join('');
  box.querySelectorAll('.recent-item').forEach((el) => {
    el.addEventListener('click', async () => {
      const r = state.recent[Number(el.dataset.i)];
      try {
        const doc = r.kind === 'url' ? await api.doc.openUrl(r.source) : await api.doc.open(r.source);
        enterOnboarding(doc);
      } catch (error) {
        toast(`无法打开：${error.message}`);
      }
    });
  });
  box.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      state.recent = await api.recent.remove(btn.dataset.del);
      renderRecent();
    });
  });
}

function timeAgo(ts) {
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  return new Date(ts).toLocaleDateString();
}

async function openByPath(filePath) {
  try {
    const doc = await api.doc.open(filePath);
    enterOnboarding(doc);
  } catch (error) {
    toast(`解析失败：${error.message}`);
  }
}

/* ================= 文档就绪（onboarding） ================= */
function enterOnboarding(doc) {
  state.doc = doc;
  state.translations = new Array(doc.paragraphs.length).fill('');
  state.progress = null;
  state.jobId = null;
  state.visibleMode = 'bilingual';
  state.currentPage = 1;
  state.view = 'onboarding';
  render();
}

function renderOnboarding() {
  const doc = state.doc;
  const services = state.settings.services;
  const svc = activeService();
  const view = $('#view');
  view.innerHTML = `
  <div class="page">
    <div class="onboard">
      <h1>打开文档，开始双语阅读</h1>
      <p class="sub">本地解析，支持批量导入、双语校订与导出。</p>

      <div class="doc-ready">
        <span class="dr-badge">PDF</span>
        <div class="dr-info">
          <div class="dr-status">文档已就绪</div>
          <div class="dr-name">${esc(doc.name)}</div>
          <div class="dr-meta">${doc.pageCount ? `${doc.pageCount} 页 · ` : ''}${doc.paragraphs.length} 个文本段落${doc.size ? ` · ${formatSize(doc.size)}` : ''}</div>
        </div>
      </div>

      <div class="onboard-controls">
        <label class="ob-field">
          <span>翻译服务</span>
          <select id="ob-service">
            ${services.length ? services.map((s) =>
              `<option value="${esc(s.id)}" ${s.id === svc?.id ? 'selected' : ''}>${esc(s.name)} · ${esc(s.model)}</option>`).join('')
              : '<option value="">未配置服务</option>'}
          </select>
        </label>
        <label class="ob-field">
          <span>目标语言</span>
          <select id="ob-lang">
            ${LANGS.map(([v, n]) => `<option value="${v}" ${state.settings.basic.targetLang === v ? 'selected' : ''}>${n}</option>`).join('')}
          </select>
        </label>
      </div>

      <div class="onboard-actions">
        <button class="btn primary big" id="ob-start">开始翻译</button>
        <button class="btn big" id="ob-read">仅进入阅读</button>
        <div class="ob-links">
          <a id="ob-more">更多设置</a>
          <a id="ob-reselect">重新选择</a>
        </div>
      </div>

      <div class="formats">
        <span class="label">支持格式</span>
        ${FORMATS.map(([label, ext]) => `<span class="badge ${SUPPORTED_EXT.has(ext) ? '' : 'muted'} ${ext}">${label}</span>`).join('')}
      </div>

      <p class="privacy-note">🛡 文件仅本地解析，仅发送待译文本至所选服务。</p>
    </div>
  </div>`;

  $('#ob-service').addEventListener('change', async (e) => {
    if (!e.target.value) { toast('请先在设置中添加服务'); return; }
    state.settings.activeServiceId = e.target.value;
    await saveSettings();
    renderTopbar();
  });
  $('#ob-lang').addEventListener('change', async (e) => {
    state.settings.basic.targetLang = e.target.value;
    await saveSettings();
    renderTopbar();
  });
  $('#ob-start').addEventListener('click', () => enterReader(true));
  $('#ob-read').addEventListener('click', () => enterReader(false));
  $('#ob-more').addEventListener('click', () => { state.view = 'settings'; render(); });
  $('#ob-reselect').addEventListener('click', () => { state.view = 'home'; render(); });
}

/* ================= 文档进入与翻译 ================= */
function isPdfDoc() {
  return Boolean(state.doc && state.doc.pageCount > 0 && /\.pdf$/i.test(state.doc.name || ''));
}

async function enterReader(autoTranslate) {
  const cached = await api.cache.get({ docId: state.doc.docId, scopeKey: scopeKey() });
  if (cached && cached.length === state.doc.paragraphs.length) {
    state.translations = cached;
  } else {
    state.translations = new Array(state.doc.paragraphs.length).fill('');
  }
  state.visibleMode = state.settings.basic.mode || 'bilingual';
  state.pageImages = {};
  state.renderDone = false;
  state.view = 'reader';
  render();
  if (isPdfDoc()) {
    api.doc.renderPages({
      docId: state.doc.docId,
      filePath: state.doc.localPath || state.doc.source,
      scale: 1.6,
    });
  }
  if (autoTranslate) {
    if (!activeService()) { toast('尚未配置翻译服务，请在设置中添加'); return; }
    if (!cached) startTranslation();
  }
}

async function startTranslation() {
  const svc = activeService();
  if (!svc) { state.settingsTab = 'services'; state.view = 'settings'; render(); return; }
  const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  state.jobId = jobId;
  // 代码块段落不翻译：以原文占位跳过请求（覆盖块渲染时按 code 跳过，保留原版式）
  state.doc.paragraphs.forEach((p, i) => {
    if (p.code && !state.translations[i]) state.translations[i] = p.text;
  });
  state.baseDone = state.translations.filter((t) => t && t.trim()).length;
  state.progress = { done: 0, total: state.doc.paragraphs.length };
  updateProgressDom();
  const btn = $('#btn-retranslate');
  if (btn) btn.textContent = '翻译中…';
  let result;
  try {
    result = await api.translate.start({
      jobId,
      service: svc,
      paragraphs: state.doc.paragraphs.map((p) => p.text),
      targetLang: state.settings.basic.targetLang,
      concurrency: state.settings.basic.concurrency,
      docId: state.doc.docId,
      scopeKey: scopeKey(),
      existing: state.translations,
    });
  } catch (error) {
    if (state.jobId !== jobId) return;
    state.jobId = null;
    state.progress = null;
    toast(`翻译失败：${error.message || error}`);
    render();
    return;
  }
  if (state.jobId !== jobId) return;
  state.jobId = null;
  state.progress = null;
  if (!result.ok) {
    toast(`翻译失败：${result.error}`);
    render();
    return;
  }
  state.translations = result.results;
  if (!result.cancelled) {
    state.recent = await api.recent.add({
      docId: state.doc.docId,
      name: state.doc.name,
      source: state.doc.source,
      kind: state.doc.kind,
      pageCount: state.doc.pageCount,
      paragraphCount: state.doc.paragraphs.length,
      updatedAt: Date.now(),
    });
  }
  render();
}

function updateProgressDom() {
  const wrap = $('#progress-wrap');
  if (!wrap) return;
  const p = state.progress;
  wrap.classList.toggle('show', Boolean(p));
  if (!p) return;
  const done = state.baseDone + (p.done || 0);
  const total = p.total || state.doc.paragraphs.length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const fill = wrap.querySelector('.progress-fill');
  if (fill) fill.style.width = `${pct}%`;
  const text = wrap.querySelector('.progress-text');
  if (text) text.innerHTML =
    `<span>${done >= total ? '翻译完成' : '正在翻译'} ${done}/${total} 个文本段落（${pct}%）</span>`;
}

// 增量上屏：某段译文到达时，直接在右页对应位置覆盖
function applyOverlay(index) {
  if (state.view !== 'reader' || !isPdfDoc()) return;
  const p = state.doc.paragraphs[index];
  if (!p || !p.rect) return;
  const pane = document.getElementById(`pane-dst-${p.page}`);
  if (!pane) return;
  const html = overlayHtml(p, index);
  const existing = pane.querySelector(`.ovl[data-idx="${index}"]`);
  if (existing) existing.outerHTML = html;
  else if (html) pane.insertAdjacentHTML('beforeend', html);
  if (html || existing) fitOverlays(pane);
}

/* ================= 阅读器 ================= */
function buildPages() {
  const paragraphs = state.doc.paragraphs;
  const map = new Map();
  if (state.doc.pageCount > 0) {
    paragraphs.forEach((p, index) => {
      const k = p.page || 1;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push({ ...p, index });
    });
    return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([page, items]) => ({ page, items }));
  }
  // 纯文本文件：每 20 段归为一页
  const pages = [];
  for (let i = 0; i < paragraphs.length; i += 20) {
    pages.push({ page: Math.floor(i / 20) + 1, items: paragraphs.slice(i, i + 20).map((p, j) => ({ ...p, index: i + j })) });
  }
  return pages.length ? pages : [{ page: 1, items: [] }];
}

function pageSize(pageNo) {
  const s = (state.doc.pages || []).find((p) => p.page === pageNo);
  return s || { width: 612, height: 792 };
}

// 译文覆盖块：与原文段落同位置；字号先按首行字高估算，再由 fitOverlays 按实际溢出收缩
function overlayHtml(p, index) {
  const t = state.translations[index];
  if (!t || !t.trim() || !p.rect || p.code || t === p.text) return '';
  const size = pageSize(p.page);
  const r = p.rect;
  const left = (r.x / size.width) * 100;
  const top = (r.y / size.height) * 100;
  const width = (Math.max(r.w, 6) / size.width) * 100;
  const height = (r.h / size.height) * 100;
  // 原文居中的段落（标题/封面），译文同样居中
  const center = Math.abs(r.x + r.w / 2 - size.width / 2) < size.width * 0.04;
  const style = `left:${left}%;top:${top}%;width:${width}%;height:${height}%;${center ? 'text-align:center;' : ''}`;
  return `<div class="ovl${p.bold ? ' bold' : ''}" data-idx="${index}" style="${style}">${esc(t)}</div>`;
}

function readerStyle() {
  return state.settings.basic.readerStyle || { fontScale: 1, lineHeight: 1.18, serif: false };
}

// 按覆盖块实际宽高收缩字号（对齐插件 fitPdfBlockText：下限 45%），仍溢出则省略号截断
function fitOverlays(scope) {
  const root = scope || document;
  const rs = readerStyle();
  root.querySelectorAll('.pdf-pane.dst .ovl').forEach((el) => {
    const index = Number(el.dataset.idx);
    const p = state.doc?.paragraphs?.[index];
    if (!p || !p.rect) return;
    const size = pageSize(p.page);
    const pane = el.parentElement;
    const scale = (pane.clientWidth || size.width) / size.width;
    const r = p.rect;
    const base = Math.max((r.fs || r.h) * scale * 0.95 * (rs.fontScale || 1), 6);
    const min = base * 0.45;
    let fs = base;
    el.style.fontSize = `${fs}px`;
    el.style.lineHeight = String(rs.lineHeight || 1.18);
    el.style.fontFamily = rs.serif
      ? 'Georgia, "Times New Roman", "Songti SC", "SimSun", serif'
      : '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif';
    let guard = 0;
    while (el.scrollHeight > el.clientHeight + 1 && fs > min && guard < 16) {
      fs = Math.max(fs * 0.9, min);
      el.style.fontSize = `${fs}px`;
      guard += 1;
    }
    if (el.scrollHeight > el.clientHeight + 1) {
      const clamp = Math.max(1, Math.floor(el.clientHeight / (fs * (rs.lineHeight || 1.18))));
      el.style.display = '-webkit-box';
      el.style.webkitBoxOrient = 'vertical';
      el.style.webkitLineClamp = String(clamp);
      el.style.textOverflow = 'ellipsis';
    }
  });
}

function pdfPaneHtml(pageNo, kind, pg) {
  const size = pageSize(pageNo);
  const img = state.pageImages[pageNo];
  const overlays = kind === 'dst' && pg
    ? pg.items.map((item) => overlayHtml(state.doc.paragraphs[item.index], item.index)).join('')
    : '';
  return `<div class="pdf-pane ${kind}" id="pane-${kind}-${pageNo}" style="aspect-ratio:${size.width}/${size.height};width:${Math.round(state.zoom * 100)}%">
    <img class="pane-bg" ${img ? `src="${img}"` : ''} alt="第 ${pageNo} 页">
    ${img ? '' : `<div class="page-img-placeholder"><span class="spinner"></span>${state.renderDone ? '本页渲染失败' : `正在渲染第 ${pageNo} 页…`}</div>`}
    ${overlays}
  </div>`;
}

function renderPdfSpread(pg, mode) {
  const panes = [];
  if (mode !== 'translation') panes.push(pdfPaneHtml(pg.page, 'src', pg));
  if (mode !== 'original') panes.push(pdfPaneHtml(pg.page, 'dst', pg));
  const caption = mode === 'bilingual' ? '原文 / 译文原地对照' : (mode === 'original' ? '原文' : '译文');
  return `<div class="page-block spread" id="page-${pg.page}" data-page="${pg.page}">
    <div class="page-head">第 ${pg.page} 页 · ${caption}</div>
    <div class="spread-cols ${mode === 'bilingual' ? '' : 'single'}">${panes.join('')}</div>
  </div>`;
}

function renderPageBlock(pg, mode, translating) {
  if (isPdfDoc()) return renderPdfSpread(pg, mode);
  // 非 PDF：文本双栏布局
  return `<div class="page-block" id="page-${pg.page}" data-page="${pg.page}" style="font-size:${state.zoom}em">
    <div class="page-head">第 ${pg.page} 页</div>
    ${pg.items.map((item) => `
      <div class="para-row ${mode !== 'bilingual' ? 'single' : ''}">
        ${mode === 'translation' ? '' : `<div class="col src">${esc(item.text)}</div>`}
        ${mode === 'original' ? '' : `<div class="col dst">${state.translations[item.index] ? esc(state.translations[item.index]) : (translating ? '<span class="skeleton"></span>' : '<span class="untran">待翻译</span>')}</div>`}
      </div>`).join('')}
  </div>`;
}

function renderReader() {
  const doc = state.doc;
  const view = $('#view');
  const mode = state.visibleMode;
  const translating = Boolean(state.progress);
  const rs = readerStyle();
  const pages = buildPages();
  const translatedCount = state.translations.filter((t) => t && t.trim()).length;
  const totalCount = doc.paragraphs.length;
  const statusText = translating || translatedCount > 0
    ? `${translatedCount >= totalCount && !translating ? '翻译完成' : '正在翻译'} ${translatedCount}/${totalCount} 个文本段落（${totalCount ? Math.round(translatedCount / totalCount * 100) : 0}%）`
    : '尚未翻译';

  view.innerHTML = `
  <div class="reader mode-${mode}">
    <div class="reader-toolbar">
      <div class="rt-left">
        <button class="icon-btn" id="btn-back" title="返回">←</button>
        <div class="doc-title" title="${esc(doc.name)}">${esc(doc.name)}</div>
        <div class="status ${translating ? 'busy' : (translatedCount >= totalCount && totalCount ? 'done' : '')}">${statusText}</div>
        <div class="progress-wrap" id="progress-wrap">
          <div class="progress-track"><div class="progress-fill"></div></div>
          <div class="progress-text"></div>
        </div>
      </div>
      <div class="rt-center">
        <button class="icon-btn" id="btn-prev" title="上一页">‹</button>
        <input id="page-input" class="page-input" value="${state.currentPage}" title="跳转页码">
        <span class="page-total">/ ${pages.length || 1}</span>
        <button class="icon-btn" id="btn-next" title="下一页">›</button>
        <select id="zoom-select" class="zoom-select">
          ${[['0.85', '85%'], ['1', '适合宽度'], ['1.15', '115%'], ['1.3', '130%']].map(([v, n]) =>
            `<option value="${v}" ${String(state.zoom) === v ? 'selected' : ''}>${n}</option>`).join('')}
        </select>
      </div>
      <div class="rt-right">
        <div class="seg" id="mode-seg">
          <button data-mode="original" class="${mode === 'original' ? 'active' : ''}">原文</button>
          <button data-mode="bilingual" class="${mode === 'bilingual' ? 'active' : ''}">双语</button>
          <button data-mode="translation" class="${mode === 'translation' ? 'active' : ''}">译文</button>
        </div>
        <div class="dropdown" id="style-dropdown">
          <button class="btn small" id="btn-style">样式 ▾</button>
          <div class="dropdown-menu hidden style-panel" id="style-panel">
            <label>字号 <input type="range" id="st-font" min="0.8" max="1.6" step="0.05" value="${rs.fontScale}"><span id="st-font-v">${Math.round(rs.fontScale * 100)}%</span></label>
            <label>行距 <input type="range" id="st-lh" min="1" max="1.8" step="0.05" value="${rs.lineHeight}"><span id="st-lh-v">${rs.lineHeight.toFixed(2)}</span></label>
            <label class="st-check"><input type="checkbox" id="st-serif" ${rs.serif ? 'checked' : ''}> 衬线字体</label>
          </div>
        </div>
        <div class="dropdown" id="download-dropdown">
          <button class="btn small" id="btn-download">下载 ▾</button>
          <div class="dropdown-menu hidden" id="download-menu">
            <div class="dropdown-item" data-format="bilingual-pdf">双语对照 (PDF)</div>
            <div class="dropdown-item" data-format="translation-pdf">仅译文 (PDF)</div>
            <div class="dropdown-item" data-format="bilingual-html">双语对照 (HTML)</div>
            <div class="dropdown-item" data-format="translation-html">仅译文 (HTML)</div>
            <div class="dropdown-item" data-format="translation-txt">仅译文 (TXT)</div>
            <div class="dropdown-item" data-format="original-txt">原文 (TXT)</div>
          </div>
        </div>
        <button class="btn small" id="btn-retranslate">${translating ? '暂停翻译' : (translatedCount > 0 && translatedCount < totalCount ? '继续翻译' : (translatedCount > 0 ? '重新翻译' : '开始翻译'))}</button>
      </div>
    </div>

    <div class="reader-body">
      <aside class="toc">
        <div class="toc-tabs"><span class="active">目录</span></div>
        <div class="toc-list">
          ${pages.map((pg) => `
            <div class="toc-item ${pg.page === state.currentPage ? 'active' : ''}" data-page="${pg.page}">
              <span class="toc-title">第 ${pg.page} 页</span>
              <span class="toc-count">${pg.items.length} 段</span>
            </div>`).join('')}
        </div>
      </aside>
      <div class="doc-viewport" id="doc-viewport">
        ${pages.map((pg) => renderPageBlock(pg, mode, translating)).join('')}
      </div>
    </div>
  </div>`;

  bindReaderEvents(pages, translating);
  updateProgressDom();
  requestAnimationFrame(() => fitOverlays(document));
}

function bindReaderEvents(pages, translating) {
  $('#btn-back').addEventListener('click', () => {
    if (isPdfDoc() && !state.renderDone) api.doc.renderCancel(state.doc.docId);
    state.view = 'home';
    render();
  });

  $('#mode-seg').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.visibleMode = btn.dataset.mode;
      renderReader();
    });
  });

  const goto = (page) => {
    state.currentPage = Math.max(1, Math.min(page, pages.length || 1));
    const el = document.getElementById(`page-${state.currentPage}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    renderReader();
  };
  $('#btn-prev').addEventListener('click', () => goto(state.currentPage - 1));
  $('#btn-next').addEventListener('click', () => goto(state.currentPage + 1));
  $('#page-input').addEventListener('change', (e) => {
    const n = parseInt(e.target.value, 10);
    if (!Number.isNaN(n)) goto(n);
  });
  $('#zoom-select').addEventListener('change', (e) => {
    state.zoom = parseFloat(e.target.value);
    renderReader();
  });
  document.querySelectorAll('.toc-item').forEach((el) => {
    el.addEventListener('click', () => goto(Number(el.dataset.page)));
  });

  $('#btn-download').addEventListener('click', (e) => {
    e.stopPropagation();
    $('#download-menu').classList.toggle('hidden');
    $('#style-panel')?.classList.add('hidden');
  });
  document.querySelectorAll('#download-menu .dropdown-item').forEach((item) => {
    item.addEventListener('click', async () => {
      $('#download-menu').classList.add('hidden');
      const fmt = item.dataset.format;
      if (fmt === 'bilingual-pdf' || fmt === 'translation-pdf') openPdfOptions(fmt);
      else await doExport(fmt);
    });
  });

  // 阅读样式面板（对齐插件：字号/行距/衬线）
  $('#btn-style')?.addEventListener('click', (e) => {
    e.stopPropagation();
    $('#style-panel').classList.toggle('hidden');
    $('#download-menu').classList.add('hidden');
  });
  const applyStyle = async () => {
    fitOverlays(document);
    await saveSettings();
  };
  const stFont = $('#st-font');
  if (stFont) {
    stFont.addEventListener('input', () => {
      state.settings.basic.readerStyle = { ...readerStyle(), fontScale: parseFloat(stFont.value) };
      $('#st-font-v').textContent = `${Math.round(parseFloat(stFont.value) * 100)}%`;
      fitOverlays(document);
    });
    stFont.addEventListener('change', applyStyle);
  }
  const stLh = $('#st-lh');
  if (stLh) {
    stLh.addEventListener('input', () => {
      state.settings.basic.readerStyle = { ...readerStyle(), lineHeight: parseFloat(stLh.value) };
      $('#st-lh-v').textContent = parseFloat(stLh.value).toFixed(2);
      fitOverlays(document);
    });
    stLh.addEventListener('change', applyStyle);
  }
  $('#st-serif')?.addEventListener('change', (e) => {
    state.settings.basic.readerStyle = { ...readerStyle(), serif: e.target.checked };
    applyStyle();
  });

  $('#btn-retranslate').addEventListener('click', () => {
    if (translating) {
      if (state.jobId) api.translate.cancel(state.jobId);
      return;
    }
    if (state.jobId) { api.translate.cancel(state.jobId); }
    if (state.translations.every((t) => !t || !t.trim())) {
      state.translations = new Array(state.doc.paragraphs.length).fill('');
    }
    startTranslation();
  });
}

// PDF 导出选项（对齐插件：画质预设 + 页码范围）
function openPdfOptions(format) {
  const old = document.getElementById('pdf-opt-mask');
  if (old) old.remove();
  const maxPage = state.doc.pageCount || (buildPages().at(-1)?.page || 1);
  const bilingual = format === 'bilingual-pdf';
  const mask = document.createElement('div');
  mask.id = 'pdf-opt-mask';
  mask.className = 'modal-mask';
  mask.innerHTML = `
  <div class="modal">
    <h3>${bilingual ? '导出双语对照 PDF' : '导出译文 PDF'}</h3>
    <label class="mo-field"><span>画质</span>
      <select id="mo-quality">
        <option value="compact">紧凑（体积小）</option>
        <option value="balanced" selected>均衡（推荐）</option>
        <option value="high">高保真（清晰，较慢）</option>
      </select>
    </label>
    <label class="mo-field"><span>页码范围</span>
      <input id="mo-range" placeholder="如 1-5，留空为全部（共 ${maxPage} 页）">
    </label>
    <div class="mo-actions">
      <button class="btn" id="mo-cancel">取消</button>
      <button class="btn primary" id="mo-ok">导出</button>
    </div>
  </div>`;
  document.body.appendChild(mask);
  const close = () => mask.remove();
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
  $('#mo-cancel').addEventListener('click', close);
  $('#mo-ok').addEventListener('click', async () => {
    const quality = $('#mo-quality').value;
    const rangeText = $('#mo-range').value.trim();
    let pageRange = null;
    if (rangeText) {
      const m = rangeText.match(/^(\d+)\s*(?:-|~|至)\s*(\d+)$/) || rangeText.match(/^(\d+)$/);
      if (!m) { toast('页码范围格式：起始-结束'); return; }
      const start = Math.max(1, parseInt(m[1], 10));
      const end = Math.min(maxPage, parseInt(m[2] ?? m[1], 10));
      if (end < start) { toast('页码范围无效'); return; }
      pageRange = [start, end];
    }
    close();
    await doExportPdf(format, quality, pageRange);
  });
}

async function doExportPdf(format, quality, pageRange) {
  const sections = state.doc.paragraphs.map((p, i) => ({ source: p.text, translation: state.translations[i], page: p.page }));
  if (sections.every((s) => !s.translation || !s.translation.trim())) {
    toast('尚无译文，请先完成翻译');
    return;
  }
  toast(quality === 'high' ? '正在准备高保真页面…' : '正在生成 PDF…');
  const result = await api.export.pdf({
    name: state.doc.name,
    format: format === 'bilingual-pdf' ? 'bilingual' : 'translation',
    sections,
    pageImages: state.pageImages,
    quality,
    pageRange,
    docId: state.doc.docId,
    filePath: state.doc.localPath || state.doc.source,
  });
  if (result.ok) toast(`已导出：${result.filePath}`);
  else if (result.error) toast(result.error);
}

async function doExport(format) {
  const sections = state.doc.paragraphs.map((p, i) => ({ source: p.text, translation: state.translations[i], page: p.page }));
  if (format === 'bilingual-pdf' || format === 'translation-pdf') {
    openPdfOptions(format);
    return;
  }
  const result = await api.export.save({ name: state.doc.name, format, sections });
  if (result.ok) toast(`已导出：${result.filePath}`);
  else if (result.error) toast(result.error);
}

/* ================= 设置 ================= */
function renderSettings() {
  const basic = state.settings.basic;
  const view = $('#view');
  view.innerHTML = `
  <div class="settings">
    <div class="tabs">
      <button data-tab="basic" class="${state.settingsTab === 'basic' ? 'active' : ''}">基本设置</button>
      <button data-tab="services" class="${state.settingsTab === 'services' ? 'active' : ''}">自定义模型</button>
    </div>
    ${state.settingsTab === 'basic' ? `
    <div class="card">
      <h3>基本设置</h3>
      <p class="desc">阅读与翻译的默认行为。</p>
      <div class="setting-row">
        <div class="label">界面主题<small>跟随系统、浅色或深色</small></div>
        <select id="set-theme">
          ${[['system', '跟随系统'], ['light', '浅色主题'], ['dark', '深色主题']].map(([v, n]) =>
            `<option value="${v}" ${basic.theme === v ? 'selected' : ''}>${n}</option>`).join('')}
        </select>
      </div>
      <div class="setting-row">
        <div class="label">翻译语言<small>文档段落的默认目标语言</small></div>
        <select id="set-lang">
          ${LANGS.map(([v, n]) => `<option value="${v}" ${basic.targetLang === v ? 'selected' : ''}>${n}</option>`).join('')}
        </select>
      </div>
      <div class="setting-row">
        <div class="label">默认阅读模式<small>打开阅读器时的展示方式</small></div>
        <select id="set-mode">
          <option value="bilingual" ${basic.mode === 'bilingual' ? 'selected' : ''}>双语对照模式</option>
          <option value="translation" ${basic.mode === 'translation' ? 'selected' : ''}>仅译文模式</option>
          <option value="original" ${basic.mode === 'original' ? 'selected' : ''}>仅原文模式</option>
        </select>
      </div>
      <div class="setting-row">
        <div class="label">翻译并发数<small>同时请求模型的批次数，局域网服务建议 2-4</small></div>
        <select id="set-concurrency">
          ${[1, 2, 3, 4, 6].map((n) => `<option value="${n}" ${Number(basic.concurrency) === n ? 'selected' : ''}>${n}</option>`).join('')}
        </select>
      </div>
    </div>` : `
    <div class="card">
      <h3>自定义模型服务</h3>
      <p class="desc">OpenAI 兼容 Chat Completions 接口，可指向局域网私有部署模型（如 Ollama、vLLM、Xinference）。</p>
      <div id="svc-list"></div>
      <div style="margin-top:16px">
        <button class="btn primary" id="btn-add-svc">＋ 添加自定义服务</button>
      </div>
    </div>`}
  </div>`;

  view.querySelectorAll('.tabs button').forEach((btn) => {
    btn.addEventListener('click', () => { state.settingsTab = btn.dataset.tab; renderSettings(); });
  });
  const bind = async (sel, key, cast = (v) => v) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener('change', async () => {
      basic[key] = cast(el.value);
      await saveSettings();
      applyTheme();
      renderTopbar();
      toast('已保存');
    });
  };
  bind('#set-theme', 'theme');
  bind('#set-lang', 'targetLang');
  bind('#set-mode', 'mode');
  bind('#set-concurrency', 'concurrency', Number);

  const list = $('#svc-list');
  if (list) renderServiceList(list);
}

function renderServiceList(list) {
  const services = state.settings.services;
  if (!services.length) {
    list.innerHTML = '<p style="color:var(--text-3);padding:14px 0">还没有服务，点击下方按钮添加局域网模型服务。</p>';
    $('#btn-add-svc').addEventListener('click', () => openServiceModal(null));
    return;
  }
  list.innerHTML = services.map((svc) => `
    <div class="svc-item">
      <input type="radio" class="radio" name="active-svc" ${svc.id === activeService()?.id ? 'checked' : ''} data-id="${esc(svc.id)}">
      <div class="meta">
        <div class="name">${esc(svc.name)} ${svc.id === activeService()?.id ? '<span class="tag">当前使用</span>' : ''}</div>
        <div class="url">${esc(svc.endpoint)} · 模型：${esc(svc.model)}</div>
      </div>
      <button class="btn small ghost" data-edit="${esc(svc.id)}">编辑</button>
      <button class="btn small ghost" data-del="${esc(svc.id)}">删除</button>
    </div>`).join('');
  list.querySelectorAll('[name=active-svc]').forEach((radio) => {
    radio.addEventListener('change', async () => {
      state.settings.activeServiceId = radio.dataset.id;
      await saveSettings();
      renderTopbar();
      renderServiceList(list);
    });
  });
  list.querySelectorAll('[data-edit]').forEach((btn) => {
    btn.addEventListener('click', () => openServiceModal(services.find((s) => s.id === btn.dataset.edit)));
  });
  list.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!window.confirm('确定删除该服务？')) return;
      state.settings.services = services.filter((s) => s.id !== btn.dataset.del);
      if (state.settings.activeServiceId === btn.dataset.del) {
        state.settings.activeServiceId = state.settings.services[0]?.id || null;
      }
      await saveSettings();
      renderTopbar();
      renderServiceList(list);
    });
  });
  $('#btn-add-svc').addEventListener('click', () => openServiceModal(null));
}

function openServiceModal(service) {
  state.editingService = service;
  $('#modal-title').textContent = service ? '编辑自定义服务' : '添加自定义服务';
  $('#svc-name').value = service?.name || '';
  $('#svc-endpoint').value = service?.endpoint || '';
  $('#svc-key').value = service?.apiKey || '';
  $('#svc-model').value = service?.model || '';
  $('#modal-test-result').classList.add('hidden');
  $('#modal-mask').classList.remove('hidden');
}

function closeServiceModal() {
  $('#modal-mask').classList.add('hidden');
  state.editingService = null;
}

function collectServiceForm() {
  const name = $('#svc-name').value.trim();
  const endpoint = $('#svc-endpoint').value.trim();
  const apiKey = $('#svc-key').value.trim();
  const model = $('#svc-model').value.trim();
  if (!name) { toast('请填写服务名称'); return null; }
  if (!endpoint) { toast('请填写接口地址'); return null; }
  if (!model) { toast('请填写首个模型'); return null; }
  return { id: state.editingService?.id || `svc-${Date.now().toString(36)}`, name, endpoint, apiKey, model };
}

function bindModal() {
  $('#modal-close').addEventListener('click', closeServiceModal);
  $('#modal-cancel').addEventListener('click', closeServiceModal);
  $('#modal-mask').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeServiceModal(); });
  $('#modal-test-btn').addEventListener('click', async () => {
    const svc = collectServiceForm();
    if (!svc) return;
    const box = $('#modal-test-result');
    box.classList.remove('hidden', 'ok', 'fail');
    box.textContent = '正在测试连接…';
    try {
      const result = await api.service.test(svc);
      box.classList.add('ok');
      box.textContent = `连接成功（${result.latencyMs}ms），示例译文：${result.sample}`;
    } catch (error) {
      box.classList.add('fail');
      box.textContent = `连接失败：${error.message}`;
    }
  });
  $('#modal-save').addEventListener('click', async () => {
    const svc = collectServiceForm();
    if (!svc) return;
    const services = state.settings.services;
    const index = services.findIndex((s) => s.id === svc.id);
    if (index >= 0) services[index] = svc;
    else services.push(svc);
    if (!state.settings.activeServiceId) state.settings.activeServiceId = svc.id;
    await saveSettings();
    closeServiceModal();
    renderTopbar();
    const list = $('#svc-list');
    if (list) renderServiceList(list);
    toast('服务已保存');
  });
}

/* ================= 路由与启动 ================= */
function render() {
  renderTopbar();
  if (state.view === 'home') renderHome();
  else if (state.view === 'onboarding') renderOnboarding();
  else if (state.view === 'reader') renderReader();
  else renderSettings();
}

async function init() {
  state.settings = await api.settings.get();
  state.recent = await api.recent.list();
  applyTheme();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  $('#brand-home').addEventListener('click', () => { state.view = 'home'; render(); });
  $('#btn-settings').addEventListener('click', () => { state.view = 'settings'; render(); });
  $('#btn-adjust').addEventListener('click', () => { state.view = 'settings'; state.settingsTab = 'services'; render(); });
  $('#service-pill').addEventListener('click', (e) => {
    if (e.target.id === 'btn-adjust') return;
    state.view = 'settings'; state.settingsTab = 'services'; render();
  });
  bindModal();
  document.addEventListener('click', () => {
    const menu = $('#download-menu');
    if (menu) menu.classList.add('hidden');
  });
  api.translate.onProgress(({ jobId, done, total }) => {
    if (state.jobId === jobId) {
      state.progress = { done, total };
      updateProgressDom();
    }
  });
  api.translate.onPartial(({ jobId, index, text }) => {
    if (state.jobId !== jobId) return;
    state.translations[index] = text;
    applyOverlay(index);
    updateProgressDom();
  });
  api.render.onPage(({ docId, page, fileUrl }) => {
    if (!state.doc || state.doc.docId !== docId) return;
    state.pageImages[page] = fileUrl;
    if (state.view !== 'reader') return;
    ['src', 'dst'].forEach((kind) => {
      const pane = document.getElementById(`pane-${kind}-${page}`);
      if (!pane) return;
      const img = pane.querySelector('img.pane-bg');
      if (img) img.src = fileUrl;
      pane.querySelector('.page-img-placeholder')?.remove();
    });
  });
  api.render.onDone(({ docId }) => {
    if (state.doc && state.doc.docId === docId) state.renderDone = true;
  });
  api.render.onError(({ error }) => {
    state.renderDone = true;
    toast(`页面渲染失败：${error}`);
  });
  window.addEventListener('resize', () => {
    if (state.view === 'reader') requestAnimationFrame(() => fitOverlays(document));
  });
  render();
  // 冒烟钩子：?smokePdf=<路径> 时自动打开文档并进入阅读器（打包产物 E2E 验证用）。
  const smokePdf = new URLSearchParams(window.location.search).get('smokePdf');
  if (smokePdf) {
    try {
      const doc = await api.doc.open(smokePdf);
      enterOnboarding(doc);
      await enterReader(false);
    } catch (error) {
      console.error('SMOKE_OPEN_FAIL', error);
    }
  }
}

init();
