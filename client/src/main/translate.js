// 翻译执行层：在 Electron 主进程发起 OpenAI 兼容请求，规避渲染进程 CORS。
import {
  BATCH_CHARACTER_LIMIT,
  BATCH_CONCURRENCY,
  BATCH_ITEM_LIMIT,
  buildBatchPrompt,
  buildChatPayload,
  buildSinglePrompt,
  extractAssistantContent,
  normalizeChatEndpoint,
  parseCompactBatch,
  providerHeaders,
  takeTranslationBatch,
} from './translate-core.js';

const REQUEST_TIMEOUT_MS = 120_000;
const MAX_RETRIES = 2;

async function requestChatCompletion({ endpoint, apiKey, payload }) {
  const url = normalizeChatEndpoint(endpoint);
  let lastError = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: providerHeaders(apiKey),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const error = new Error(`翻译服务返回 ${response.status}：${body.slice(0, 200)}`);
        error.status = response.status;
        // 4xx（除 429）不重试
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          error.retryable = false;
          throw error;
        }
        throw error;
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      if (error.retryable === false) throw error;
      if (attempt < MAX_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

export async function translateBatch(service, texts, targetLang) {
  const payload = buildChatPayload({
    model: service.model,
    prompt: buildBatchPrompt(texts, targetLang),
  });
  const data = await requestChatCompletion({
    endpoint: service.endpoint,
    apiKey: service.apiKey,
    payload,
  });
  return parseCompactBatch(extractAssistantContent(data), texts.length);
}

export async function translateSingle(service, text, targetLang) {
  const payload = buildChatPayload({
    model: service.model,
    prompt: buildSinglePrompt(text, targetLang),
  });
  const data = await requestChatCompletion({
    endpoint: service.endpoint,
    apiKey: service.apiKey,
    payload,
  });
  const result = extractAssistantContent(data).trim();
  if (!result) {
    const error = new Error('翻译服务返回空内容');
    error.code = 'UNTRANSLATED_RESPONSE';
    throw error;
  }
  return result;
}

// 连通性测试：翻译一小段文本
export async function testService(service, targetLang = 'zh-CN') {
  const started = Date.now();
  const result = await translateSingle(service, 'Hello, connection test.', targetLang);
  return { ok: true, latencyMs: Date.now() - started, sample: result };
}

// 文档级翻译：批量协议优先，格式异常时降级逐段；支持进度回调与取消
export async function translateParagraphs(service, paragraphs, targetLang, {
  onProgress,
  onResult,
  isCancelled,
  concurrency = BATCH_CONCURRENCY,
  itemLimit = BATCH_ITEM_LIMIT,
  characterLimit = BATCH_CHARACTER_LIMIT,
  existing,
} = {}) {
  const results = new Array(paragraphs.length).fill('');
  if (existing) {
    for (let i = 0; i < paragraphs.length; i += 1) {
      if (existing[i] && String(existing[i]).trim()) results[i] = existing[i];
    }
  }
  const queue = paragraphs
    .map((text, index) => ({ index, text }))
    .filter((s) => s.text && s.text.trim() && !results[s.index]);
  const totalCount = queue.length;
  let done = 0;
  let invalidCount = 0;
  const workers = Math.max(1, Math.min(concurrency, queue.length || 1));

  const report = () => {
    if (onProgress) onProgress({ done, total: totalCount });
  };

  async function translateOne(item) {
    try {
      results[item.index] = await translateSingle(service, item.text, targetLang);
    } catch (error) {
      if (error.code === 'COMPACT_BATCH_RESPONSE_INVALID') throw error;
      // 单段失败保留原文，避免整篇中断
      results[item.index] = item.text;
    }
    if (onResult) onResult(item.index, results[item.index]);
  }

  async function worker() {
    while (queue.length) {
      if (isCancelled && isCancelled()) return;
      const batch = takeTranslationBatch(queue, itemLimit, characterLimit);
      if (!batch.length) return;
      // 连续多次批量格式异常后，本次会话直接逐段翻译
      const useSingle = batch.length === 1 || invalidCount >= 3;
      if (useSingle) {
        for (const item of batch) {
          if (isCancelled && isCancelled()) return;
          await translateOne(item);
          done += 1;
          report();
        }
        continue;
      }
      try {
        const translated = await translateBatch(service, batch.map((s) => s.text), targetLang);
        if (translated.length !== batch.length || batch.some((_, i) => !String(translated[i] || '').trim())) {
          throw Object.assign(new Error('批量翻译返回片段不完整'), { code: 'COMPACT_BATCH_RESPONSE_INVALID' });
        }
        batch.forEach((item, i) => { results[item.index] = translated[i]; });
        if (onResult) batch.forEach((item, i) => onResult(item.index, translated[i]));
      } catch (error) {
        if (error.code === 'COMPACT_BATCH_RESPONSE_INVALID') {
          invalidCount += 1;
          for (const item of batch) {
            if (isCancelled && isCancelled()) return;
            await translateOne(item);
            done += 1;
            report();
          }
          continue;
        }
        // 网络类错误：该批全部保留原文，继续后续批次
        batch.forEach((item) => { results[item.index] = item.text; });
      }
      done += batch.length;
      report();
    }
  }

  await Promise.all(Array.from({ length: workers }, worker));
  return { results, cancelled: Boolean(isCancelled && isCancelled()) };
}
