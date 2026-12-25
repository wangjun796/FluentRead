import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeItems, groupItemsIntoLines, linesIntoParagraphs, filterNoiseParagraphs, paragraphsFromPage, paragraphsWithBoxes, paragraphBoxesFromPage } from '../src/main/pdf-core.js';

const item = (str, x, y, h = 10) => ({ str, transform: [1, 0, 0, h, x, y], height: h, width: str.length * h * 0.5 });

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

test('paragraphsWithBoxes 输出与文本一致的坐标盒', () => {
  const items = [
    item('Hello world', 50, 300),
    item('Second paragraph', 50, 200),
  ];
  const boxes = paragraphsWithBoxes(groupItemsIntoLines(normalizeItems(items)));
  assert.equal(boxes.length, 2);
  assert.equal(boxes[0].text, 'Hello world');
  // y 向下：第一行基线 y=-300，盒顶 = -300 - h
  assert.equal(boxes[0].box.x, 50);
  assert.equal(boxes[0].box.y, -310);
  assert.equal(boxes[0].box.h, 12.5);
  assert.equal(boxes[0].box.fs, 10);
  assert.ok(boxes[0].box.w >= 5 * 5);
  // 第二行盒必须在第一行盒下方
  assert.ok(boxes[1].box.y > boxes[0].box.y);
});

test('paragraphBoxesFromPage 端到端：文本与盒一一对应且过滤页码', () => {
  const items = [
    item('Title text', 100, 400),
    item('Body text here', 100, 300),
    item('12', 300, 100),
  ];
  const out = paragraphBoxesFromPage(items);
  assert.deepEqual(out.map((p) => p.text), ['Title text', 'Body text here']);
  assert.ok(out.every((p) => p.box && Number.isFinite(p.box.w) && p.box.h > 0));
});

test('跨行段落盒覆盖所有行范围', () => {
  const items = [
    item('AAAA', 50, 300),
    item('BBBBBBBB', 50, 285),
  ];
  const boxes = paragraphsWithBoxes(groupItemsIntoLines(normalizeItems(items)));
  assert.equal(boxes.length, 1);
  const b = boxes[0].box;
  assert.equal(b.x, 50);
  assert.equal(b.y, -310);
  assert.ok(b.h >= 25);
  assert.ok(b.w >= 8 * 5);
});

test('目录行：独立点线与页码剥离，每行独立成段', () => {
  const items = [
    item('Preamble', 50, 400),
    { str: '................', transform: [1, 0, 0, 10, 120, 400], height: 10, width: 200 },
    { str: '1', transform: [1, 0, 0, 10, 350, 400], height: 10, width: 6 },
    item('Introduction', 50, 380),
    { str: '................', transform: [1, 0, 0, 10, 140, 380], height: 10, width: 180 },
    { str: '5', transform: [1, 0, 0, 10, 350, 380], height: 10, width: 6 },
  ];
  const lines = groupItemsIntoLines(normalizeItems(items));
  assert.equal(lines.length, 2);
  assert.ok(lines[0].leader && lines[1].leader);
  assert.equal(lines[0].text, 'Preamble');
  const paras = paragraphsWithBoxes(lines);
  assert.deepEqual(paras.map((p) => p.text), ['Preamble', 'Introduction']);
});

test('标题 item 内嵌点线：剥离并收缩盒宽保留点线', () => {
  const items = [
    { str: 'Preamble ................ 1', transform: [1, 0, 0, 10, 50, 400], height: 10, width: 300 },
  ];
  const lines = groupItemsIntoLines(normalizeItems(items));
  assert.equal(lines[0].text, 'Preamble');
  assert.ok(lines[0].leader);
  assert.ok(lines[0].w < 300 * 0.6);
});

test('代码块段落标记 code=true，普通段落不受影响', () => {
  const items = [
    item('Device (C000) {', 50, 400),
    item('Name (HID),', 70, 388),
    item('Package () {', 70, 376),
    item('0, // Revision', 90, 364),
    item('}', 70, 352),
    item('}', 50, 340),
  ];
  const paras = paragraphBoxesFromPage(items);
  assert.equal(paras.length, 1);
  assert.equal(paras[0].code, true);
  const normal = paragraphBoxesFromPage([
    item('This is a normal sentence about extensions.', 50, 400),
    item('continuing on the second line here.', 50, 388),
  ]);
  assert.equal(normal[0].code, false);
});

test('粗体字体名识别：标题段 bold=true，正文 false', () => {
  const items = [
    { str: 'Abstract', transform: [1, 0, 0, 10, 50, 400], height: 10, width: 60, fontName: 'BCDFEE+TimesNewRomanPS-BoldMT' },
    { str: 'Normal body text line one.', transform: [1, 0, 0, 10, 50, 300], height: 10, width: 160, fontName: 'ABCDEF+TimesNewRomanPSMT' },
    { str: 'Normal body text line two.', transform: [1, 0, 0, 10, 50, 288], height: 10, width: 160, fontName: 'ABCDEF+TimesNewRomanPSMT' },
  ];
  const paras = paragraphBoxesFromPage(items);
  assert.equal(paras.length, 2);
  assert.equal(paras[0].bold, true);
  assert.equal(paras[1].bold, false);
});
