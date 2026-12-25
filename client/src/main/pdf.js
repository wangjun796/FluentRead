// 使用 pdfjs-dist legacy 构建在主进程（Node）中解析 PDF 文本。
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { paragraphBoxesFromPage } from './pdf-core.js';

const here = path.dirname(fileURLToPath(import.meta.url));

async function loadPdfJs() {
  const require = createRequire(import.meta.url);
  // 优先用 require.resolve 解析实际路径（能正确处理 Electron asarUnpack 重定向），
  // 其次回退到包名 import 与 node_modules 相对路径。
  const candidates = [
    () => require.resolve('pdfjs-dist/legacy/build/pdf.mjs'),
    () => require.resolve('pdfjs-dist/build/pdf.mjs'),
    () => path.resolve(here, '../../node_modules/pdfjs-dist/legacy/build/pdf.mjs'),
  ];
  let lastError = null;
  for (const resolve of candidates) {
    try {
      const resolved = resolve();
      return await import(pathToFileURL(resolved).href);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('无法加载 pdfjs-dist');
}

export async function extractPdfParagraphs(filePath) {
  const pdfjs = await loadPdfJs();
  const data = new Uint8Array(await fs.readFile(filePath));
  const doc = await pdfjs.getDocument({
    data,
    isEvalSupported: false,
    useSystemFonts: true,
    standardFontDataUrl: undefined,
  }).promise;
  const paragraphs = [];
  const pages = [];
  let pageCount = 0;
  try {
    pageCount = doc.numPages;
    for (let pageNo = 1; pageNo <= pageCount; pageNo += 1) {
      const page = await doc.getPage(pageNo);
      const viewport = page.getViewport({ scale: 1 });
      pages.push({ page: pageNo, width: viewport.width, height: viewport.height });
      const content = await page.getTextContent();
      // 段落盒：pdf-core 输出 y 向下、未加页面高度偏移的用户坐标，此处换算为 scale-1 CSS 坐标
      for (const p of paragraphBoxesFromPage(content.items)) {
        paragraphs.push({
          page: pageNo,
          text: p.text,
          code: Boolean(p.code),
          bold: Boolean(p.bold),
          rect: {
            x: Math.round(p.box.x * 100) / 100,
            y: Math.round((p.box.y + viewport.height) * 100) / 100,
            w: Math.round(p.box.w * 100) / 100,
            h: Math.round(p.box.h * 100) / 100,
            fs: Math.round((p.box.fs || p.box.h) * 100) / 100,
          },
        });
      }
      page.cleanup();
    }
  } finally {
    await doc.cleanup();
  }
  return { pageCount: doc.numPages ?? paragraphs.length, paragraphs, pages };
}

export async function extractTextFile(filePath) {
  const raw = await fs.readFile(filePath, 'utf8');
  const paragraphs = raw
    .split(/\n\s*\n/)
    .map((block) => block.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean)
    .map((text, index) => ({ page: index + 1, text }));
  return { pageCount: 0, paragraphs, pages: [] };
}
