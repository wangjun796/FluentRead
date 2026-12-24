// FluentRead 客户端主进程：窗口、IPC、PDF 解析、翻译调度与本地持久化。
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createStore, documentId } from './store.js';
import { extractPdfParagraphs, extractTextFile } from './pdf.js';
import { translateParagraphs, testService } from './translate.js';
import { normalizeChatEndpoint } from './translate-core.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const RENDERER_DIR = path.join(here, '../renderer');

const TEXT_EXT = new Set(['.txt', '.md', '.markdown']);

let store = null;
let mainWindow = null;
const jobs = new Map();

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

function createWindow() {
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
  mainWindow.loadFile(path.join(RENDERER_DIR, 'index.html'));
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

  ipcMain.handle('translate:start', async (event, { jobId, service, paragraphs, targetLang, concurrency, docId, scopeKey, existing }) => {
    const job = { cancelled: false };
    jobs.set(jobId, job);
    try {
      const normalized = { ...service, endpoint: normalizeChatEndpoint(service.endpoint) };
      const { results } = await translateParagraphs(normalized, paragraphs, targetLang, {
        concurrency,
        existing,
        isCancelled: () => job.cancelled,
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
    kind: 'file',
    size: stat.size,
    pageCount: parsed.pageCount,
    paragraphs: parsed.paragraphs,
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
