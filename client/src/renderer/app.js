// 渲染进程界面逻辑：主页 / 阅读器 / 设置（基本设置 + 自定义模型）。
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

const state = {
  settings: null,
  recent: [],
  view: 'home',
  settingsTab: 'basic',
  doc: null,
  translations: [],
  progress: null,
  jobId: null,
  editingService: null,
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
  pill.querySelector('.lang-hint').textContent = `自动检测 → ${langLabel(state.settings.basic.targetLang).split(' / ')[0]}`;
}

/* ================= 主页 ================= */
function renderHome() {
  const view = $('#view');
  view.innerHTML = `
  <div class="page">
    <div class="home-grid">
      <div class="card home-main">
        <h1>打开文档，开始双语阅读</h1>
        <p class="sub">本地解析，支持批量导入、双语校对与导出。</p>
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
          <span class="badge">PDF</span>
          <span class="badge blue">TXT</span>
          <span class="badge green">MD</span>
        </div>
        <p class="privacy-note">🛡 文件仅本地解析，仅发送译文文本至所配置服务。</p>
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
      await enterDocument(doc);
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
        await enterDocument(doc);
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
    await enterDocument(doc);
  } catch (error) {
    toast(`解析失败：${error.message}`);
  }
}

/* ================= 文档进入与翻译 ================= */
async function enterDocument(doc) {
  state.doc = doc;
  state.progress = null;
  state.jobId = null;
  const cached = await api.cache.get({ docId: doc.docId, scopeKey: scopeKey() });
  if (cached && cached.length === doc.paragraphs.length) {
    state.translations = cached;
    state.view = 'reader';
    render();
    return;
  }
  state.translations = new Array(doc.paragraphs.length).fill('');
  state.view = 'reader';
  render();
  if (activeService()) {
    startTranslation();
  } else {
    toast('尚未配置翻译服务，请在设置中添加');
  }
}

async function startTranslation() {
  const svc = activeService();
  if (!svc) { state.settingsTab = 'services'; state.view = 'settings'; render(); return; }
  const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  state.jobId = jobId;
  state.progress = { done: 0, total: state.doc.paragraphs.length };
  updateProgressDom();
  const btn = $('#btn-retranslate');
  if (btn) btn.textContent = '翻译中…';
  const result = await api.translate.start({
    jobId,
    service: svc,
    paragraphs: state.doc.paragraphs.map((p) => p.text),
    targetLang: state.settings.basic.targetLang,
    concurrency: state.settings.basic.concurrency,
    docId: state.doc.docId,
    scopeKey: scopeKey(),
  });
  if (state.jobId !== jobId) return; // 已被新任务或返回取代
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
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
  wrap.querySelector('.progress-fill').style.width = `${pct}%`;
  wrap.querySelector('.progress-text').innerHTML =
    `<span>翻译中… ${p.done}/${p.total}（${pct}%）</span><button class="btn small ghost" id="btn-cancel">停止</button>`;
  wrap.querySelector('#btn-cancel').addEventListener('click', () => {
    if (state.jobId) api.translate.cancel(state.jobId);
  });
}

/* ================= 阅读器 ================= */
function renderReader() {
  const doc = state.doc;
  const view = $('#view');
  const mode = state.settings.basic.mode;
  const translating = Boolean(state.progress);
  view.innerHTML = `
  <div class="reader mode-${mode}">
    <div class="reader-bar">
      <div class="row1">
        <button class="btn small ghost" id="btn-back">← 返回</button>
        <div class="doc-name">${esc(doc.name)}${doc.pageCount ? ` · ${doc.pageCount} 页` : ''}</div>
        <div class="seg" id="mode-seg">
          <button data-mode="bilingual" class="${mode === 'bilingual' ? 'active' : ''}">双语对照</button>
          <button data-mode="translation" class="${mode === 'translation' ? 'active' : ''}">仅译文</button>
        </div>
        <button class="btn small" id="btn-retranslate">${translating ? '翻译中…' : (state.translations.some(Boolean) ? '重新翻译' : '开始翻译')}</button>
        <button class="btn small" id="btn-export" ${translating ? 'disabled' : ''}>导出双语 HTML</button>
      </div>
      <div class="progress-wrap" id="progress-wrap">
        <div class="progress-track"><div class="progress-fill"></div></div>
        <div class="progress-text"></div>
      </div>
    </div>
    <div class="card" style="padding:10px 26px;">
      ${doc.paragraphs.map((p, i) => `
        <div class="para ${!state.translations[i] ? 'pending' : ''}">
          <div class="src"><span class="page-tag">${p.page ? 'P' + p.page : ''}</span>${esc(p.text)}</div>
          <div class="dst">${state.translations[i] ? esc(state.translations[i]) : (translating ? '<span class="skeleton"></span>' : '')}</div>
        </div>`).join('')}
    </div>
  </div>`;

  $('#btn-back').addEventListener('click', () => { state.view = 'home'; render(); });
  $('#mode-seg').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.settings.basic.mode = btn.dataset.mode;
      await saveSettings();
      renderReader();
    });
  });
  $('#btn-retranslate').addEventListener('click', () => {
    if (translating) return;
    if (state.jobId) { api.translate.cancel(state.jobId); }
    state.translations = new Array(doc.paragraphs.length).fill('');
    startTranslation();
  });
  $('#btn-export').addEventListener('click', async () => {
    const sections = doc.paragraphs.map((p, i) => ({ source: p.text, translation: state.translations[i], page: p.page }));
    const result = await api.export.html({ name: doc.name, sections });
    if (result.ok) toast(`已导出：${result.filePath}`);
  });
  updateProgressDom();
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
        <div class="label">翻译模式<small>阅读器中原文与译文的展示方式</small></div>
        <select id="set-mode">
          <option value="bilingual" ${basic.mode === 'bilingual' ? 'selected' : ''}>双语对照模式</option>
          <option value="translation" ${basic.mode === 'translation' ? 'selected' : ''}>仅译文模式</option>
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
  api.translate.onProgress(({ jobId, done, total }) => {
    if (state.jobId === jobId) {
      state.progress = { done, total };
      updateProgressDom();
    }
  });
  render();
}

init();
