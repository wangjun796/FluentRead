// 简单的 JSON 文件持久化：设置、最近翻译、译文缓存。原子写入。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

export function createStore(dir) {
  const settingsFile = path.join(dir, 'settings.json');
  const recentFile = path.join(dir, 'recent.json');
  const cacheDir = path.join(dir, 'cache');

  return {
    getSettings(fallback) {
      return readJson(settingsFile, fallback);
    },
    saveSettings(settings) {
      writeJson(settingsFile, settings);
    },
    getRecent() {
      return readJson(recentFile, []);
    },
    saveRecent(list) {
      writeJson(recentFile, list.slice(0, 20));
    },
    getCache(docId, scopeKey) {
      const file = path.join(cacheDir, `${docId}.json`);
      const all = readJson(file, {});
      return all[scopeKey] || null;
    },
    saveCache(docId, scopeKey, translations) {
      const file = path.join(cacheDir, `${docId}.json`);
      const all = readJson(file, {});
      all[scopeKey] = translations;
      writeJson(file, all);
    },
  };
}

// 文档 ID：路径/URL + 大小 + 修改时间的哈希，保证重开同一文件可复用缓存
export function documentId(source, size, mtimeMs) {
  return crypto.createHash('sha1')
    .update(`${source}|${size}|${Math.round(mtimeMs || 0)}`)
    .digest('hex')
    .slice(0, 24);
}
