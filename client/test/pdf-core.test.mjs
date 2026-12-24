import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeItems, groupItemsIntoLines, linesIntoParagraphs, filterNoiseParagraphs, paragraphsFromPage } from '../src/main/pdf-core.js';

const item = (str, x, y, h = 10) => ({ str, transform: [1, 0, 0, h, x, y], height: h });

test('同一行的 items 按 x 顺序拼接', () => {
  const items = normalizeItems([item('Hello', 10, 100), item(' world', 60, 100)]);
  const lines = groupItemsIntoLines(items);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, 'Hello world');
});

test('段落间距过大时切分段落', () => {
  const lines = [
    { y: 0, h: 10, text: 'First paragraph line one.' },
    { y: 12, h: 10, text: 'First paragraph line two' },
    { y: 40, h: 10, text: 'Second paragraph starts here.' },
  ];
  const paragraphs = linesIntoParagraphs(lines);
  assert.equal(paragraphs.length, 2);
  assert.match(paragraphs[0], /line one\. First paragraph line two/);
});

test('连字符断词合并', () => {
  const lines = [
    { y: 0, h: 10, text: 'under-' },
    { y: 12, h: 10, text: 'standing' },
  ];
  const paragraphs = linesIntoParagraphs(lines);
  assert.deepEqual(paragraphs, ['understanding']);
});

test('页码等噪声段落被过滤', () => {
  const kept = filterNoiseParagraphs(['正文内容', '12', '第 3 页', 'Another text']);
  assert.deepEqual(kept, ['正文内容', 'Another text']);
});

test('paragraphsFromPage 端到端：两行同段 + 空行新段', () => {
  // pdf.js 坐标 y 向上为正：第一行 y 更大
  const items = [
    item('Introduction to', 50, 300),
    item('Neural Networks', 140, 300),
    item('This paper presents', 50, 250),
    item('a novel approach.', 160, 250),
  ];
  const paragraphs = paragraphsFromPage(items);
  assert.equal(paragraphs.length, 2);
  assert.equal(paragraphs[0], 'Introduction to Neural Networks');
  assert.equal(paragraphs[1], 'This paper presents a novel approach.');
});
