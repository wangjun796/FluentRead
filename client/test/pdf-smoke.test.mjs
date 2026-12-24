// 冒烟测试：真实 PDF 解析（pdfjs-dist legacy build 在 Node 环境加载）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPdfParagraphs } from '../src/main/pdf.js';

const SAMPLE = '/workspace/tests/fixtures/document-translation/sample.pdf';

test('extractPdfParagraphs 能解析真实 PDF 并产出段落', async () => {
  const { pageCount, paragraphs } = await extractPdfParagraphs(SAMPLE);
  assert.ok(pageCount >= 1, '至少一页');
  assert.ok(paragraphs.length >= 1, '至少产出一些段落文本');
  assert.ok(paragraphs.every((p) => typeof p.text === 'string' && p.text.length > 0), '段落均为非空字符串');
  assert.ok(paragraphs.every((p) => Number.isInteger(p.page) && p.page >= 1), '段落带页码');
  // 打印前几段供人工确认
  console.log(`\n[smoke] 页数=${pageCount} 段落数=${paragraphs.length}`);
  paragraphs.slice(0, 3).forEach((p) => console.log(`  P${p.page}: ${p.text.slice(0, 60)}`));
});
