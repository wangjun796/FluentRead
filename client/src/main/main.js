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

  ipcMain.handle('translate:start', async (event, { jobId, service, paragraphs, targetLang, concurrency, docId, scopeKey }) => {
    const job = { cancelled: false };
    jobs.set(jobId, job);
    try {
      const normalized = { ...service, endpoint: normalizeChatEndpoint(service.endpoint) };
      const { results } = await translateParagraphs(normalized, paragraphs, targetLang, {
        concurrency,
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

  ipcMain.handle('export:html', async (_event, { name, sections }) => {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出双语对照 HTML',
      defaultPath: `${name.replace(/\.[^.]+$/, '')}-双语对照.html`,
      filters: [{ name: 'HTML', extensions: ['html'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false };
    await fs.writeFile(result.filePath, buildBilingualHtml(name, sections), 'utf8');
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

function buildBilingualHtml(name, sections) {
  const body = sections.map((s) => `
    <section class="pair">
      <p class="src">${escapeHtml(s.source)}</p>
      <p class="dst">${escapeHtml(s.translation || '')}</p>
      ${s.page ? `<span class="page">P${s.page}</span>` : ''}
    </section>`).join('\n');
  return `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="utf-8">
<title>${escapeHtml(name)} · 双语对照</title>
<style>
body{max-width:860px;margin:40px auto;padding:0 24px;font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;line-height:1.75;color:#1f2329;background:#fff}
h1{font-size:22px;border-bottom:2px solid #e5446d;padding-bottom:12px}
.pair{position:relative;padding:14px 0;border-bottom:1px dashed #e6e8eb}
.src{color:#8a919f;font-size:14px;margin:0 0 8px}
.dst{margin:0}
.page{position:absolute;top:14px;right:0;font-size:11px;color:#c2c7d0}
</style>
</head>
<body>
<h1>${escapeHtml(name)} · 双语对照</h1>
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
