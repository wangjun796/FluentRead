// 主进程页面渲染：用 pdfjs + @napi-rs/canvas 将 PDF 每页渲染为 PNG，供阅读器双栏显示。
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createCanvas, Path2D, ImageData, DOMMatrix, Image, loadImage } from '@napi-rs/canvas';

const here = path.dirname(fileURLToPath(import.meta.url));

async function loadPdfJs() {
  const require = createRequire(import.meta.url);
  const candidates = [
    () => require.resolve('pdfjs-dist/legacy/build/pdf.mjs'),
    () => path.resolve(here, '../../node_modules/pdfjs-dist/legacy/build/pdf.mjs'),
  ];
  let lastError = null;
  for (const resolve of candidates) {
    try {
      return await import(pathToFileURL(resolve()).href);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('无法加载 pdfjs-dist');
}

// pdfjs 资源目录（标准字体 / cMap）：Node 工厂用 fs.readFile 读取，必须传纯路径；
// asar 内路径需映射到 app.asar.unpacked
function pdfjsAssetDir(sub) {
  const require = createRequire(import.meta.url);
  let dir;
  try {
    dir = path.dirname(require.resolve('pdfjs-dist/package.json'));
  } catch {
    dir = path.resolve(here, '../../node_modules/pdfjs-dist');
  }
  if (dir.includes('app.asar')) {
    dir = dir.replace('app.asar', 'app.asar.unpacked');
  }
  return path.join(dir, sub) + path.sep;
}

// Node 环境缺少浏览器全局对象，pdf.js 渲染路径需要这些 polyfill
function installCanvasGlobals() {
  if (!globalThis.DOMMatrix) globalThis.DOMMatrix = DOMMatrix;
  if (!globalThis.Path2D) globalThis.Path2D = Path2D;
  if (!globalThis.ImageData) globalThis.ImageData = ImageData;
  if (!globalThis.Image) globalThis.Image = Image;
}

export function pagesDirFor(userDataDir, docId) {
  return path.join(userDataDir, 'pages', docId);
}

// 渲染全部页面到 outDir/page-N.png；scale 控制清晰度；onProgress 回报进度
export async function renderPdfPages(filePath, outDir, { scale = 1.6, onProgress, isCancelled } = {}) {
  installCanvasGlobals();
  const pdfjs = await loadPdfJs();
  const data = new Uint8Array(await fs.readFile(filePath));
  const doc = await pdfjs.getDocument({
    data,
    isEvalSupported: false,
    useSystemFonts: false,
    standardFontDataUrl: pdfjsAssetDir('standard_fonts'),
    cMapUrl: pdfjsAssetDir('cmaps'),
    cMapPacked: true,
  }).promise;
  const pageCount = doc.numPages;
  await fs.mkdir(outDir, { recursive: true });
  const files = [];
  try {
    for (let pageNo = 1; pageNo <= pageCount; pageNo += 1) {
      if (isCancelled && isCancelled()) break;
      const outPath = path.join(outDir, `page-${pageNo}.png`);
      if (await exists(outPath)) {
        files.push(outPath);
        if (onProgress) onProgress({ done: pageNo, total: pageCount });
        continue;
      }
      const page = await doc.getPage(pageNo);
      const viewport = page.getViewport({ scale });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({
        canvasContext: ctx,
        canvas,
        viewport,
        background: 'white',
      }).promise;
      await fs.writeFile(outPath, canvas.toBuffer('image/png'));
      files.push(outPath);
      page.cleanup();
      if (onProgress) onProgress({ done: pageNo, total: pageCount });
      // 每页渲染后让出事件循环，避免长时间阻塞主进程
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    await doc.cleanup();
  }
  return { pageCount, files };
}

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

// 导出画质“紧凑”：把页面 PNG 等比缩小后重编码，显著减小 PDF 体积
export async function shrinkPngToBuffer(filePath, factor = 0.55) {
  installCanvasGlobals();
  const input = await fs.readFile(filePath);
  const src = await loadImage(input);
  const canvas = createCanvas(Math.max(1, Math.round(src.width * factor)), Math.max(1, Math.round(src.height * factor)));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
  return canvas.toBuffer('image/png');
}
