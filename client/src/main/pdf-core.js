// PDF 文本段落化纯函数：将 pdf.js 的 textContent items 归并为阅读段落。
// 统一约定：所有函数内部的 y 坐标「向下为正」（越大越靠下），阅读顺序 = y 升序。
// pdf.js 的 transform[5] 为「向上为正」，故在 normalizeItems 中取负统一。

const LINE_Y_TOLERANCE = 2.5;      // 同一行 y 差容忍（相对字号）
const PARAGRAPH_GAP_RATIO = 1.9;   // 行间距超过字号该倍数视为新段落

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
    const h = Math.abs(transform[3]) || Math.abs(it.height) || 10;
    items.push({
      str,
      x: transform[4],
      y: -transform[5],
      w: Math.abs(it.width) || str.length * h * 0.5,
      h,
      bold: /bold|black|heavy|semibold|medibold|dbldot|\\bhd\\b/i.test(String(it.fontName || '')),
      trailingSpace: false,
    });
  }
  return items;
}

// 先按 y 聚成行（升序：从上到下），行内按 x 排序拼接
export function groupItemsIntoLines(items) {
  const sorted = [...items].sort((a, b) => (a.y - b.y) || (a.x - b.x));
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
    // 目录行检测：行尾若为独立“点线引导符”和/或“页码”item（与前文有明显间距），
    // 从可译文本中剥离——只翻译标题部分，点线与页码原样保留。
    const its = line.items;
    let splitIdx = its.length;
    let leader = false;
    while (splitIdx > 1) {
      const it = its[splitIdx - 1];
      const prev = its[splitIdx - 2];
      const s = it.str.trim();
      const isDots = /^\.+$/.test(s) || /^\u2026+$/.test(s);
      const isNum = /^\d{1,4}$/.test(s);
      const isDotsNum = /^\.+\s*\d{1,4}$/.test(s);
      const gap = it.x - (prev.x + (prev.w || 0));
      if ((isDots || isNum || isDotsNum) && (isDots || isDotsNum || gap > it.h * 1.2)) {
        leader = true;
        splitIdx -= 1;
      } else break;
    }
    const titleItems = leader ? its.slice(0, splitIdx) : its;
    let text = '';
    for (const it of titleItems) {
      if (text) {
        const prev = text[text.length - 1];
        const curr = it.str[0];
        // 英文词之间且无现成空格/中文相邻时补空格
        const gapNeeded = !/[\s\u4e00-\u9fff]/.test(prev) && !/[\s\u4e00-\u9fff]/.test(curr);
        if (gapNeeded) text += ' ';
      }
      text += it.str;
    }
    // 点线也可能跟在标题 item 内部：剥离行尾“.......页码”，并按比例收缩盒宽以保留点线
    let trimmed = text.replace(/\s+/g, ' ').trim();
    let widthRatio = 1;
    if (/[.]{3,}\s*\d{0,4}$/.test(trimmed)) {
      const origLen = trimmed.length;
      trimmed = trimmed.replace(/[.]{3,}\s*\d{0,4}$/, '').trim();
      widthRatio = origLen ? Math.max(trimmed.length / origLen, 0.15) : 0.15;
      leader = true;
    }
    const x0 = titleItems[0].x;
    const x1 = Math.max(...titleItems.map((it) => it.x + (it.w || 0)));
    const boldCount = titleItems.filter((it) => it.bold).length;
    return {
      y: line.y, h: line.h, text: trimmed, leader,
      bold: titleItems.length ? boldCount / titleItems.length >= 0.5 : false,
      x: x0, w: Math.max((x1 - x0) * widthRatio, line.h),
    };
  }).filter((line) => line.text);
}

function joinLines(a, b) {
  // 连字符断词合并：exam- + ple -> example
  if (/[-‐-‑]$/.test(a) && /^[a-z]/i.test(b)) return a.slice(0, -1) + b;
  // 中文相接不加空格，其余（英文词间）加空格
  const noSpace = /[\u4e00-\u9fff]$/.test(a) || /^[\u4e00-\u9fff]/.test(b);
  return noSpace ? a + b : a + ' ' + b;
}

// 行序列归并为段落对象（含坐标盒；lines 已按阅读顺序、y 向下为正）。
// box 采用 y 向下、原点在页面左上的用户坐标（未加页面高度偏移，由调用方换算 CSS 坐标）。
export function paragraphsWithBoxes(lines) {
  const paragraphs = [];
  let current = null;
  let box = null;
  let firstLineH = 0;
  let prevLine = null;
  let lineCount = 0;
  let codeLines = 0;
  let boldLines = 0;
  // 代码行强特征：花括号 / 行注释 / 十六进制字面量
  const CODE_RE = /[{}]|\/\/|0x[0-9a-fA-F]{2}/;
  const extend = (line) => {
    const top = line.y - line.h;
    const bottom = line.y + line.h * 0.25;
    if (!box) {
      box = { x: line.x, y: top, w: line.w, h: bottom - top };
      firstLineH = line.h;
    } else {
      const x1 = Math.max(box.x + box.w, line.x + line.w);
      const y1 = Math.max(box.y + box.h, bottom);
      box = { x: Math.min(box.x, line.x), y: Math.min(box.y, top), w: x1 - Math.min(box.x, line.x), h: y1 - Math.min(box.y, top) };
    }
  };
  const flush = () => {
    if (current && current.trim()) {
      const code = lineCount >= 3 && codeLines / lineCount >= 0.6;
      paragraphs.push({ text: current.trim(), box: { ...box, fs: firstLineH }, code, bold: lineCount ? boldLines / lineCount >= 0.5 : false });
    }
    current = null;
    box = null;
    lineCount = 0;
    codeLines = 0;
    boldLines = 0;
  };
  const start = (line) => {
    current = line.text;
    extend(line);
    lineCount = 1;
    boldLines = line.bold ? 1 : 0;
    codeLines = CODE_RE.test(line.text) ? 1 : 0;
  };
  for (const line of lines) {
    if (line.leader) {
      // 目录行：每行独立成段，不与相邻行合并
      flush();
      start(line);
      flush();
      prevLine = line;
      continue;
    }
    if (!current) {
      start(line);
    } else {
      const gap = prevLine ? line.y - prevLine.y : 0;
      const size = Math.max(prevLine?.h || line.h, 6);
      const bigGap = gap > size * PARAGRAPH_GAP_RATIO;
      const sizeChanged = Math.abs((prevLine?.h || 0) - line.h) > Math.max(prevLine?.h || line.h, 1) * 0.3;
      if (bigGap || sizeChanged) {
        flush();
        start(line);
      } else {
        current = joinLines(current, line.text);
        extend(line);
        lineCount += 1;
        if (line.bold) boldLines += 1;
        if (CODE_RE.test(line.text)) codeLines += 1;
      }
    }
    prevLine = line;
  }
  flush();
  return paragraphs;
}

// 行序列归并为段落（lines 已按阅读顺序、y 向下为正）
export function linesIntoParagraphs(lines) {
  return paragraphsWithBoxes(lines).map((p) => p.text);
}

// 过滤页眉页脚/页码等噪声段落（兼容字符串或 {text,box} 对象）
export function filterNoiseParagraphs(paragraphs) {
  return paragraphs.filter((p) => {
    const text = typeof p === 'string' ? p : p.text;
    if (/^\s*-?\s*\d{1,4}\s*$/.test(text)) return false;            // 纯页码
    if (/^\s*第?\s*\d+\s*(页|\/\s*\d+)?\s*$/i.test(text)) return false;
    return true;
  });
}

export function paragraphsFromPage(rawItems) {
  const items = normalizeItems(rawItems);
  const lines = groupItemsIntoLines(items);
  return filterNoiseParagraphs(linesIntoParagraphs(lines));
}

// 段落 + 坐标盒版本：供阅读器在页面上原地覆盖译文
export function paragraphBoxesFromPage(rawItems) {
  const items = normalizeItems(rawItems);
  const lines = groupItemsIntoLines(items);
  return filterNoiseParagraphs(paragraphsWithBoxes(lines));
}
