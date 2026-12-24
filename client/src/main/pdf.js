// 使用 pdfjs-dist legacy 构建在主进程（Node）中解析 PDF 文本。
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { paragraphsFromPage } from './pdf-core.js';

const here = path.dirname(fileURLToPath(import.meta.url));

async function loadPdfJs() {
  // 优先 legacy 构建（Node 兼容）
  const candidates = [
    'pdfjs-dist/legacy/build/pdf.mjs',
    'pdfjs-dist/build/pdf.mjs',
  ];
  let lastError = null;
  for (const spec of candidates) {
    try {
      return await import(spec);
    } catch (error) {
      lastError = error;
    }
  }
  // 兜底：直接解析 node_modules 路径（asar 打包内）
  try {
    const direct = path.resolve(here, '../../node_modules/pdfjs-dist/legacy/build/pdf.mjs');
    return await import('file://' + direct);
  } catch (error) {
    lastError = error;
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
  let pageCount = 0;
  try {
    pageCount = doc.numPages;
    for (let pageNo = 1; pageNo <= pageCount; pageNo += 1) {
      const page = await doc.getPage(pageNo);
      const content = await page.getTextContent();
      for (const text of paragraphsFromPage(content.items)) {
        paragraphs.push({ page: pageNo, text });
      }
      page.cleanup();
    }
  } finally {
    await doc.cleanup();
  }
  return { pageCount: doc.numPages ?? paragraphs.length, paragraphs };
}

export async function extractTextFile(filePath) {
  const raw = await fs.readFile(filePath, 'utf8');
  const paragraphs = raw
    .split(/\n\s*\n/)
    .map((block) => block.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean)
    .map((text, index) => ({ page: index + 1, text }));
  return { pageCount: 0, paragraphs };
}
