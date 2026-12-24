// PDF 文本段落化纯函数：将 pdf.js 的 textContent items 归并为阅读段落。
// items 形如 { str, x, y, h }（y 为页面坐标，越大越靠下由调用方统一处理）。

const LINE_Y_TOLERANCE = 2.5;      // 同一行 y 差容忍（相对字号）
const PARAGRAPH_GAP_RATIO = 1.9;   // 行间距超过字号该倍数视为新段落
const SENTENCE_END = /[.!?。！？…”"\')]$/;

export function normalizeItems(rawItems) {
  const items = [];
  for (const it of rawItems || []) {
    const str = String(it?.str ?? '');
    if (!str.trim()) {
      // 保留空格作为词间分隔信号
      if (/\s/.test(str) && items.length) items[items.length - 1].trailingSpace = true;
      continue;
    }
    const transform = it.transform || [1, 0, 0, 1, 0, 0];
    items.push({
      str,
      x: transform[4],
      y: transform[5],
      h: Math.abs(transform[3]) || Math.abs(it.height) || 10,
      trailingSpace: false,
    });
  }
  return items;
}

// 先按 y 聚成行，行内按 x 排序拼接
export function groupItemsIntoLines(items) {
  const sorted = [...items].sort((a, b) => (b.y - a.y) || (a.x - b.x));
  const lines = [];
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    const size = Math.max(item.h, 6);
    if (last && Math.abs(last.y - item.y) <= size * LINE_Y_TOLERANCE * 0.4) {
      last.items.push(item);
      last.y = (last.y * last.count + item.y) / (last.count + 1);
      last.count += 1;
      last.h = Math.max(last.h, item.h);
    } else {
      lines.push({ y: item.y, h: item.h, items: [item], count: 1 });
    }
  }
  return lines.map((line) => {
    line.items.sort((a, b) => a.x - b.x);
    let text = '';
    for (const it of line.items) {
      text += it.str;
      if (it.trailingSpace && !/\s$/.test(text)) text += ' ';
    }
    return { y: line.y, h: line.h, text: text.replace(/\s+/g, ' ').trim() };
  }).filter((line) => line.text);
}

function joinLines(a, b) {
  // 连字符断词合并：exam- + ple -> example
  if (/[-‐-‑]$/.test(a) && /^[a-z]/i.test(b)) return a.slice(0, -1) + b;
  const needSpace = /[\u4e00-\u9fff]$/.test(a) || /^[\u4e00-\u9fff]/.test(b) || /[.!?。！？,;]$/.test(a) || /^\d/.test(b);
  return needSpace ? a + b : a + ' ' + b;
}

// 行序列归并为段落
export function linesIntoParagraphs(lines) {
  const paragraphs = [];
  let current = null;
  let prevLine = null;
  const flush = () => {
    if (current && current.trim()) paragraphs.push(current.trim());
    current = null;
  };
  for (const line of lines) {
    if (!current) {
      current = line.text;
    } else {
      const gap = prevLine ? line.y - prevLine.y : 0; // 调用方已将 y 翻转为向下为正
      const size = Math.max(prevLine?.h || line.h, 6);
      const bigGap = gap > size * PARAGRAPH_GAP_RATIO;
      const sizeChanged = Math.abs((prevLine?.h || 0) - line.h) > Math.max(prevLine?.h || line.h, 1) * 0.3;
      const sentenceBreak = prevLine ? SENTENCE_END.test(prevLine.text) && gap > size * 0.65 : false;
      if (bigGap || sizeChanged || sentenceBreak) {
        flush();
        current = line.text;
      } else {
        current = joinLines(current, line.text);
      }
    }
    prevLine = line;
  }
  flush();
  return paragraphs;
}

// 过滤页眉页脚/页码等噪声段落
export function filterNoiseParagraphs(paragraphs) {
  return paragraphs.filter((p) => {
    if (/^\s*-?\s*\d{1,4}\s*$/.test(p)) return false;            // 纯页码
    if (/^\s*第?\s*\d+\s*(页|\/\s*\d+)?\s*$/i.test(p)) return false;
    return true;
  });
}

export function paragraphsFromPage(rawItems) {
  const items = normalizeItems(rawItems);
  const lines = groupItemsIntoLines(items);
  // pdf.js 坐标 y 向上为正，转为向下为正便于顺序处理
  lines.sort((a, b) => a.y - b.y);
  const flipped = lines.map((l) => ({ ...l, y: -l.y }));
  return filterNoiseParagraphs(linesIntoParagraphs(flipped));
}
