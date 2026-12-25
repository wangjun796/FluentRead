// FluentRead 客户端主进程：窗口、IPC、PDF 解析、翻译调度与本地持久化。
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createStore, documentId } from './store.js';
import { extractPdfParagraphs, extractTextFile } from './pdf.js';
import { renderPdfPages, pagesDirFor, shrinkPngToBuffer } from './render.js';
import { translateParagraphs, testService } from './translate.js';
import { normalizeChatEndpoint } from './translate-core.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const RENDERER_DIR = path.join(here, '../renderer');

const TEXT_EXT = new Set(['.txt', '.md', '.markdown']);

let store = null;
let mainWindow = null;
const jobs = new Map();
const renderJobs = new Map();

export const DEFAULT_SETTINGS = {
  version: 1,
  basic: {
    theme: 'system',
    targetLang: 'zh-CN',
    mode: 'bilingual',
    concurrency: 3,
  },
  services: [],
  activeServiceId: null,
};

function createWindow(loadOptions) {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: '流畅阅读 · 文档翻译',
    backgroundColor: '#f6f7f9',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(here, '../preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.loadFile(path.join(RENDERER_DIR, 'index.html'), loadOptions);
  mainWindow.setMenuBarVisibility(false);
  mainWindow.on('closed', () => { mainWindow = null; });
}

function getSettings() {
  const settings = store.getSettings(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...settings, basic: { ...DEFAULT_SETTINGS.basic, ...(settings.basic || {}) } };
}

function activeService(settings) {
  return settings.services.find((s) => s.id === settings.activeServiceId) || settings.services[0] || null;
}

function registerIpc() {
  ipcMain.handle('settings:get', () => getSettings());
  ipcMain.handle('settings:save', (_event, settings) => {
    store.saveSettings(settings);
    return true;
  });
  ipcMain.handle('service:test', async (_event, service) => {
    const settings = getSettings();
    const normalized = { ...service, endpoint: normalizeChatEndpoint(service.endpoint) };
    return testService(normalized, settings.basic.targetLang);
  });

  ipcMain.handle('doc:pickFiles', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择文档',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '文档', extensions: ['pdf', 'txt', 'md', 'markdown'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('doc:open', async (_event, filePath) => {
    return openLocalFile(filePath);
  });

  ipcMain.handle('doc:openUrl', async (_event, url) => {
    return openUrlFile(url);
  });

  // 后台把 PDF 每页渲染成 PNG，逐页推送给阅读器（左页图 + 右译文双栏）
  ipcMain.handle('doc:renderPages', async (_event, { docId, filePath, scale }) => {
    const outDir = pagesDirFor(app.getPath('userData'), docId);
    const job = { cancelled: false };
    renderJobs.set(docId, job);
    const send = (channel, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
    };
    renderPdfPages(filePath, outDir, {
      scale: scale || 1.6,
      isCancelled: () => job.cancelled,
      onProgress: ({ done }) => {
        send('render:page', {
          docId,
          page: done,
          fileUrl: pathToFileURL(path.join(outDir, `page-${done}.png`)).href,
        });
      },
    }).then((result) => {
      if (!job.cancelled) send('render:done', { docId, pageCount: result.pageCount });
    }).catch((error) => {
      send('render:error', { docId, error: String(error?.message || error) });
    }).finally(() => {
      renderJobs.delete(docId);
    });
    return { ok: true };
  });

  ipcMain.handle('doc:renderCancel', (_event, docId) => {
    const job = renderJobs.get(docId);
    if (job) job.cancelled = true;
    return true;
  });

  ipcMain.handle('translate:start', async (event, { jobId, service, paragraphs, targetLang, concurrency, docId, scopeKey, existing }) => {
    const job = { cancelled: false };
    jobs.set(jobId, job);
    try {
      const normalized = { ...service, endpoint: normalizeChatEndpoint(service.endpoint) };
      const { results } = await translateParagraphs(normalized, paragraphs, targetLang, {
        concurrency,
        existing,
        isCancelled: () => job.cancelled,
        onResult: (index, text) => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          mainWindow.webContents.send('translate:partial', { jobId, index, text });
        },
        onProgress: ({ done, total }) => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          mainWindow.webContents.send('translate:progress', { jobId, done, total });
        },
      });
      if (!job.cancelled) store.saveCache(docId, scopeKey, results);
      return { ok: true, results, cancelled: job.cancelled };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    } finally {
      jobs.delete(jobId);
    }
  });

  ipcMain.handle('translate:cancel', (_event, jobId) => {
    const job = jobs.get(jobId);
    if (job) job.cancelled = true;
    return true;
  });

  ipcMain.handle('cache:get', (_event, { docId, scopeKey }) => store.getCache(docId, scopeKey));
  ipcMain.handle('cache:save', (_event, { docId, scopeKey, translations }) => {
    store.saveCache(docId, scopeKey, translations);
    return true;
  });

  ipcMain.handle('recent:list', () => store.getRecent());
  ipcMain.handle('recent:add', (_event, entry) => {
    const list = store.getRecent().filter((item) => item.docId !== entry.docId);
    list.unshift(entry);
    store.saveRecent(list);
    return list;
  });
  ipcMain.handle('recent:remove', (_event, docId) => {
    const list = store.getRecent().filter((item) => item.docId !== docId);
    store.saveRecent(list);
    return list;
  });

  ipcMain.handle('export:save', async (_event, { name, format, sections }) => {
    const baseName = name.replace(/\.[^.]+$/, '');
    const formats = {
      'bilingual-html': { title: '双语对照', ext: 'html', content: buildBilingualHtml(name, sections) },
      'translation-html': { title: '译文', ext: 'html', content: buildTranslationHtml(name, sections) },
      'translation-txt': { title: '译文', ext: 'txt', content: buildTranslationText(sections) },
      'original-txt': { title: '原文', ext: 'txt', content: buildOriginalText(sections) },
    };
    const cfg = formats[format];
    if (!cfg) return { ok: false, error: '未知导出格式' };
    const result = await dialog.showSaveDialog(mainWindow, {
      title: `导出${cfg.title}`,
      defaultPath: `${baseName}-${cfg.title}.${cfg.ext}`,
      filters: [{ name: cfg.ext.toUpperCase(), extensions: [cfg.ext] }],
    });
    if (result.canceled || !result.filePath) return { ok: false };
    await fs.writeFile(result.filePath, cfg.content, 'utf8');
    return { ok: true, filePath: result.filePath };
  });

  // PDF 导出：双语=每源页一页横版（左原文页图/右译文），译文=竖版连续文本
  // quality: compact=页面图缩小重编码；high=按 2.6 倍高清重渲染；pageRange=[start,end] 过滤页
  ipcMain.handle('export:pdf', async (_event, { name, format, sections, pageImages, quality, pageRange, docId, filePath }) => {
    const baseName = name.replace(/\.[^.]+$/, '');
    const bilingual = format === 'bilingual';
    const title = bilingual ? '双语对照' : '译文';
    let useSections = sections;
    if (Array.isArray(pageRange) && pageRange.length === 2) {
      useSections = sections.filter((s) => s.page >= pageRange[0] && s.page <= pageRange[1]);
    }
    let imgs = pageImages || {};
    let imageToBuffer = null;
    if (bilingual && quality === 'high' && docId && filePath) {
      const hiDir = path.join(pagesDirFor(app.getPath('userData'), docId), 'hi');
      const r = await renderPdfPages(filePath, hiDir, { scale: 2.6 });
      imgs = {};
      r.files.forEach((f, i) => { imgs[i + 1] = pathToFileURL(f).href; });
    } else if (bilingual && quality === 'compact') {
      imageToBuffer = (fileUrl) => shrinkPngToBuffer(fileURLToPath(fileUrl), 0.55);
    }
    const html = bilingual
      ? await buildBilingualPdfHtml(name, useSections, imgs, { imageToBuffer })
      : buildTranslationPdfHtml(name, useSections);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: `导出${title}`,
      defaultPath: `${baseName}-${title}.pdf`,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false };
    const tempDir = path.join(app.getPath('userData'), 'export');
    await fs.mkdir(tempDir, { recursive: true });
    const tempHtml = path.join(tempDir, `export-${Date.now()}.html`);
    await fs.writeFile(tempHtml, html, 'utf8');
    try {
      const buffer = await printHtmlToPdf(tempHtml, { landscape: bilingual });
      await fs.writeFile(result.filePath, buffer);
      return { ok: true, filePath: result.filePath };
    } catch (error) {
      return { ok: false, error: `PDF 生成失败：${String(error?.message || error)}` };
    } finally {
      await fs.unlink(tempHtml).catch(() => {});
    }
  });

  ipcMain.handle('shell:showItem', (_event, target) => shell.showItemInFolder(target));
}

async function openLocalFile(filePath) {
  const stat = await fs.stat(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const id = documentId(filePath, stat.size, stat.mtimeMs);
  let parsed;
  if (ext === '.pdf') {
    parsed = await extractPdfParagraphs(filePath);
  } else if (TEXT_EXT.has(ext)) {
    parsed = await extractTextFile(filePath);
  } else {
    throw new Error(`暂不支持的文件格式：${ext || '未知'}`);
  }
  return {
    docId: id,
    name: path.basename(filePath),
    source: filePath,
    localPath: filePath,
    kind: 'file',
    size: stat.size,
    pageCount: parsed.pageCount,
    paragraphs: parsed.paragraphs,
    pages: parsed.pages || [],
  };
}

async function openUrlFile(url) {
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error('链接无效');
  }
  if (!/^https?:$/.test(parsedUrl.protocol)) throw new Error('仅支持 http/https 链接');
  const response = await fetch(parsedUrl, { redirect: 'follow' });
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > 200 * 1024 * 1024) throw new Error('文件过大（超过 200MB）');
  const name = decodeURIComponent(path.basename(parsedUrl.pathname) || 'document.pdf');
  const ext = path.extname(name).toLowerCase() || '.pdf';
  const tempDir = path.join(app.getPath('userData'), 'downloads');
  await fs.mkdir(tempDir, { recursive: true });
  const tempPath = path.join(tempDir, `${documentId(url, buffer.length, 0)}${ext}`);
  await fs.writeFile(tempPath, buffer);
  const opened = await openLocalFile(tempPath);
  return { ...opened, source: url, name, kind: 'url' };
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function htmlShell(name, subtitle, bodyCss, bodyHtml) {
  return `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="utf-8">
<title>${escapeHtml(name)} · ${escapeHtml(subtitle)}</title>
<style>
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#f4f5f8;font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;line-height:1.75;color:#1f2329}
.doc-head{max-width:1080px;margin:0 auto;padding:32px 24px 8px}
.doc-head h1{font-size:24px;margin:0 0 4px}
.doc-head .meta{color:#8a919f;font-size:13px}
.pages{max-width:1080px;margin:0 auto;padding:8px 24px 48px}
${bodyCss}
</style>
</head>
<body>
<div class="doc-head"><h1>${escapeHtml(name)}</h1><div class="meta">${escapeHtml(subtitle)}</div></div>
<div class="pages">${bodyHtml}</div>
</body>
</html>`;
}

function groupSectionsByPage(sections) {
  const pages = [];
  let current = null;
  for (const s of sections) {
    const page = s.page || 0;
    if (!current || current.page !== page) {
      current = { page, items: [] };
      pages.push(current);
    }
    current.items.push(s);
  }
  return pages;
}

function buildBilingualHtml(name, sections) {
  const body = groupSectionsByPage(sections).map((pg) => `
    <section class="page-block">
      <div class="page-head">第 ${pg.page} 页</div>
      ${pg.items.map((s) => `
        <div class="row">
          <div class="col src">${escapeHtml(s.source)}</div>
          <div class="col dst">${escapeHtml(s.translation || '')}</div>
        </div>`).join('')}
    </section>`).join('\n');
  const css = `
.page-block{background:#fff;border:1px solid #e6e8eb;border-radius:12px;padding:20px 24px;margin-bottom:18px}
.page-head{font-size:12px;color:#c2c7d0;margin-bottom:12px;border-bottom:1px dashed #eef0f3;padding-bottom:8px}
.row{display:grid;grid-template-columns:1fr 1fr;gap:20px;padding:12px 0;border-bottom:1px solid #f2f3f5}
.row:last-child{border-bottom:none}
.col{font-size:15px}
.col.src{color:#6b7280}
.col.dst{color:#1f2329}
@media(max-width:640px){.row{grid-template-columns:1fr}}
`;
  return htmlShell(name, '双语对照', css, body);
}

function buildTranslationHtml(name, sections) {
  const body = groupSectionsByPage(sections).map((pg) => `
    <section class="page-block">
      <div class="page-head">第 ${pg.page} 页</div>
      ${pg.items.map((s) => `<p class="dst">${escapeHtml(s.translation || '')}</p>`).join('')}
    </section>`).join('\n');
  const css = `
.page-block{background:#fff;border:1px solid #e6e8eb;border-radius:12px;padding:20px 24px;margin-bottom:18px}
.page-head{font-size:12px;color:#c2c7d0;margin-bottom:12px;border-bottom:1px dashed #eef0f3;padding-bottom:8px}
.dst{font-size:15px;color:#1f2329}
`;
  return htmlShell(name, '译文', css, body);
}

function buildOriginalText(sections) {
  return sections.map((s) => s.source).filter(Boolean).join('\n\n') + '\n';
}

function buildTranslationText(sections) {
  return sections.map((s) => s.translation || '').filter(Boolean).join('\n\n') + '\n';
}

// 隐藏窗口加载临时 HTML 后 printToPDF，导出真正的 PDF 文件
async function printHtmlToPdf(htmlFile, { landscape = false } = {}) {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true },
  });
  try {
    await win.loadFile(htmlFile);
    const buffer = await win.webContents.printToPDF({
      landscape,
      printBackground: true,
      printScaling: 100,
      topMargin: 0.3,
      bottomMargin: 0.3,
      leftMargin: 0.35,
      rightMargin: 0.35,
    });
    return Buffer.from(buffer);
  } finally {
    win.destroy();
  }
}

const PDF_BASE_CSS = `
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif;color:#1f2329;line-height:1.7}
p{margin:0 0 4mm}
`;

async function buildBilingualPdfHtml(name, sections, pageImages, { imageToBuffer } = {}) {
  const pages = groupSectionsByPage(sections);
  const spreads = [];
  for (const pg of pages) {
    const fileUrl = pageImages[pg.page];
    let left = null;
    if (fileUrl) {
      try {
        const buf = imageToBuffer ? await imageToBuffer(fileUrl) : await fs.readFile(fileURLToPath(fileUrl));
        left = `<div class="col left"><img src="data:image/png;base64,${buf.toString('base64')}" alt="第 ${pg.page} 页"></div>`;
      } catch {
        left = null;
      }
    }
    if (!left) {
      left = `<div class="col left src-text">${pg.items.map((s) => `<p>${escapeHtml(s.source)}</p>`).join('')}</div>`;
    }
    const right = `<div class="col right">${pg.items.map((s) => `<p>${escapeHtml(s.translation || '')}</p>`).join('')}</div>`;
    spreads.push(`<section class="spread">${left}${right}</section>`);
  }
  return `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="utf-8">
<title>${escapeHtml(name)} · 双语对照</title>
<style>
${PDF_BASE_CSS}
.spread{display:flex;break-after:page;page-break-after:always}
.spread:last-child{break-after:auto;page-break-after:auto}
.col{width:50%;padding:2mm 4mm}
.col.left{border-right:1px solid #e6e8eb}
.col.left img{width:100%;max-height:185mm;object-fit:contain;display:block}
.col.left.src-text{font-size:10.5pt;color:#6b7280}
.col.right{font-size:11.5pt}
</style>
</head>
<body>${spreads.join('\n')}</body>
</html>`;
}

function buildTranslationPdfHtml(name, sections) {
  const pages = groupSectionsByPage(sections);
  const body = pages.map((pg) => `
    <section class="pg">
      <div class="pg-head">第 ${pg.page} 页</div>
      ${pg.items.map((s) => `<p>${escapeHtml(s.translation || '')}</p>`).join('')}
    </section>`).join('\n');
  return `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="utf-8">
<title>${escapeHtml(name)} · 译文</title>
<style>
${PDF_BASE_CSS}
.doc-head{margin-bottom:6mm;border-bottom:2px solid #e5446d;padding-bottom:3mm}
.doc-head h1{font-size:16pt;margin:0}
.pg{margin-bottom:5mm}
.pg-head{font-size:9pt;color:#9ca3af;border-bottom:1px dashed #e6e8eb;margin-bottom:2.5mm;padding-bottom:1mm}
p{font-size:11.5pt}
</style>
</head>
<body>
<div class="doc-head"><h1>${escapeHtml(name)}</h1></div>
${body}
</body>
</html>`;
}

async function bootstrap() {
  await app.whenReady();
  // 自测冒烟钩子：设置 FLUENTREAD_SMOKE_PDF 后仅解析该 PDF 并退出，用于打包产物验证。
  if (process.env.FLUENTREAD_SMOKE_PDF) {
    const { extractPdfParagraphs } = await import('./pdf.js');
    const result = await extractPdfParagraphs(process.env.FLUENTREAD_SMOKE_PDF);
    console.log(`SMOKE_OK pages=${result.pageCount} paragraphs=${result.paragraphs.length}`);
    console.log('SMOKE_FIRST=' + JSON.stringify((result.paragraphs[0] || {}).text));
    app.exit(0);
    return;
  }
  store = createStore(app.getPath('userData'));
  registerIpc();
  // 阅读器端到端冒烟：FLUENTREAD_SMOKE_READER=<pdf 路径>，自动打开文档进入阅读器并校验页面渲染。
  if (process.env.FLUENTREAD_SMOKE_READER) {
    const pdfPath = process.env.FLUENTREAD_SMOKE_READER;
    // 可选：FLUENTREAD_SMOKE_TRANSLATE=1 时内置 mock OpenAI 兼容服务并验证“开始翻译”按钮
    let mockPort = 0;
    if (process.env.FLUENTREAD_SMOKE_TRANSLATE === '1') {
      const http = await import('node:http');
      const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          let content = '[]';
          try {
            const payload = JSON.parse(body);
            const messages = payload.messages || [];
            const prompt = String(messages[messages.length - 1]?.content || '');
            const start = prompt.indexOf('[[');
            let pairs = [];
            if (start >= 0) {
              let depth = 0; let end = -1; let inStr = false; let prev = '';
              for (let i = start; i < prompt.length; i += 1) {
                const ch = prompt[i];
                if (inStr) {
                  if (ch === '"' && prev !== '\\') inStr = false;
                } else if (ch === '"') inStr = true;
                else if (ch === '[') depth += 1;
                else if (ch === ']') { depth -= 1; if (depth === 0) { end = i; break; } }
                prev = ch;
              }
              if (end > start) pairs = JSON.parse(prompt.slice(start, end + 1));
            }
            content = JSON.stringify(pairs.map(([i, t]) => [i, `译:${String(t).slice(0, 24)}`]));
            console.log(`MOCK_REQ bodyLen=${body.length} start=${start} pairs=${pairs.length}`);
          } catch (error) {
            console.log('MOCK_ERR ' + String(error?.message || error) + ' bodyLen=' + body.length + ' head=' + body.slice(0, 120));
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
        });
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      mockPort = server.address().port;
      const settings = getSettings();
      settings.services = [{
        id: 'svc-smoke',
        name: 'Mock 服务',
        endpoint: `http://127.0.0.1:${mockPort}/v1/chat/completions`,
        apiKey: '',
        model: 'mock-model',
      }];
      settings.activeServiceId = 'svc-smoke';
      store.saveSettings(settings);
    }
    createWindow({ query: { smokePdf: pdfPath } });
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const report = await mainWindow.webContents.executeJavaScript(`(async () => {
            const r = {
              view: document.querySelector('#view .reader') ? 'reader' : 'other',
              spreads: document.querySelectorAll('.page-block.spread').length,
              srcPanes: document.querySelectorAll('.pdf-pane.src img.pane-bg').length,
              dstPanes: document.querySelectorAll('.pdf-pane.dst').length,
              pdfItems: document.querySelectorAll('#download-menu .dropdown-item').length,
              styleBtn: Boolean(document.querySelector('#btn-style')),
            };
            // 打开样式面板与 PDF 导出弹窗验证交互存在
            document.querySelector('#btn-style')?.click();
            r.stylePanel = !document.querySelector('#style-panel')?.classList.contains('hidden');
            document.querySelector('#btn-download')?.click();
            document.querySelector('#download-menu .dropdown-item[data-format="bilingual-pdf"]')?.click();
            r.pdfModal = Boolean(document.querySelector('#pdf-opt-mask'));
            document.querySelector('#mo-cancel')?.click();
            return r;
          })()`);
          console.log('READER_SMOKE ' + JSON.stringify(report));
          const ok = report.view === 'reader' && report.spreads > 0 && report.srcPanes > 0 && report.dstPanes > 0
            && report.pdfItems >= 6 && report.styleBtn && report.stylePanel && report.pdfModal;
          console.log(ok ? 'READER_SMOKE_OK' : 'READER_SMOKE_FAIL');
          if (process.env.FLUENTREAD_SMOKE_TRANSLATE === '1') {
            await mainWindow.webContents.executeJavaScript(
              "document.querySelector('#btn-retranslate')?.click(); true");
            await new Promise((resolve) => setTimeout(resolve, 1500));
            if (process.env.FLUENTREAD_SMOKE_SHOT_MID) {
              const image = await mainWindow.webContents.capturePage();
              await fs.writeFile(process.env.FLUENTREAD_SMOKE_SHOT_MID, image.toPNG());
              const mid = await mainWindow.webContents.executeJavaScript(
                "document.querySelectorAll('.pdf-pane.dst .ovl').length");
              console.log(`SHOT_MID_SAVED overlays=${mid}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 5000));
            const trans = await mainWindow.webContents.executeJavaScript(`({
              done: [...document.querySelectorAll('.pdf-pane.dst .ovl')].filter((p) => p.textContent.startsWith('译:')).length,
              positioned: [...document.querySelectorAll('.pdf-pane.dst .ovl')].every((p) => p.style.left && p.style.fontSize && p.parentElement.clientWidth > 0),
              progressShown: Boolean(document.querySelector('#progress-wrap')?.classList.contains('show')),
              status: document.querySelector('.status')?.textContent || '',
            })`);
            console.log('TRANS_SMOKE ' + JSON.stringify(trans));
            console.log(trans.done > 0 && trans.positioned && !trans.progressShown ? 'TRANS_SMOKE_OK' : 'TRANS_SMOKE_FAIL');
          }
          if (process.env.FLUENTREAD_SMOKE_SHOT) {
            const image = await mainWindow.webContents.capturePage();
            await fs.writeFile(process.env.FLUENTREAD_SMOKE_SHOT, image.toPNG());
            console.log('SHOT_SAVED ' + process.env.FLUENTREAD_SMOKE_SHOT);
          }
          if (process.env.FLUENTREAD_SMOKE_EXPORT_DIR) {
            const opened = await openLocalFile(pdfPath);
            const outDir = pagesDirFor(app.getPath('userData'), opened.docId);
            const pageImages = {};
            for (let i = 1; i <= opened.pageCount; i += 1) {
              pageImages[i] = pathToFileURL(path.join(outDir, `page-${i}.png`)).href;
            }
            const sections = opened.paragraphs.map((p) => ({ source: p.text, translation: p.text.slice(0, 60), page: p.page }));
            const html = await buildBilingualPdfHtml(opened.name, sections, pageImages);
            const tempHtml = path.join(app.getPath('userData'), 'smoke-bilingual.html');
            await fs.writeFile(tempHtml, html, 'utf8');
            const buf = await printHtmlToPdf(tempHtml, { landscape: true });
            await fs.mkdir(process.env.FLUENTREAD_SMOKE_EXPORT_DIR, { recursive: true });
            const outPdf = path.join(process.env.FLUENTREAD_SMOKE_EXPORT_DIR, 'smoke-bilingual.pdf');
            await fs.writeFile(outPdf, buf);
            console.log(`EXPORT_SMOKE bytes=${buf.length} path=${outPdf}`);
          }
        } catch (error) {
          console.log('READER_SMOKE_ERROR ' + String(error?.message || error));
        }
        app.exit(0);
      }, 8000);
    });
    return;
  }
  createWindow();
  app.on('window-all-closed', () => app.quit());
  app.on('activate', () => { if (!mainWindow) createWindow(); });
}

if (process.env.FLUENTREAD_CLIENT_SKIP_BOOTSTRAP !== '1') {
  bootstrap().catch((error) => {
    console.error('启动失败', error);
    app.quit();
  });
}
