// 端到端测试：本地 mock OpenAI 兼容服务，验证批量翻译、降级与进度回调。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { translateParagraphs, translateSingle, testService } from '../src/main/translate.js';

function startMockServer(handler) {
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body || '{}');
    const result = await handler(payload);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const baseService = (port) => ({
  id: 'mock',
  name: 'mock',
  endpoint: `http://127.0.0.1:${port}/v1/chat/completions`,
  apiKey: '',
  model: 'mock-model',
});

test('批量翻译：编号 JSON 对解析回填', async () => {
  let called = 0;
  const server = await startMockServer(async (payload) => {
    called += 1;
    assert.equal(payload.model, 'mock-model');
    assert.equal(payload.temperature, 0);
    const user = payload.messages.find((m) => m.role === 'user').content;
    const origin = JSON.parse(user.split('\n\n')[1]);
    const translated = origin.map(([i, t]) => [i, '译' + t]);
    return { choices: [{ message: { content: JSON.stringify(translated) } }] };
  });
  const { results } = await translateParagraphs(baseService(server.address().port), ['hello', 'world'], 'zh-CN');
  assert.deepEqual(results, ['译hello', '译world']);
  assert.equal(called, 1, '两段应合并为一次批量请求');
  server.close();
});

test('批量格式异常时降级逐段翻译', async () => {
  let batchCalls = 0;
  let singleCalls = 0;
  const server = await startMockServer(async (payload) => {
    const user = payload.messages.find((m) => m.role === 'user').content;
    if (user.startsWith('Translate every')) {
      batchCalls += 1;
      return { choices: [{ message: { content: 'NOT JSON' } }] };
    }
    singleCalls += 1;
    const text = user.split('\n\n')[1];
    return { choices: [{ message: { content: '单译:' + text } }] };
  });
  const { results } = await translateParagraphs(baseService(server.address().port), ['aaa', 'bbb', 'ccc'], 'zh-CN');
  assert.deepEqual(results, ['单译:aaa', '单译:bbb', '单译:ccc']);
  assert.equal(batchCalls, 1, '首次批量尝试');
  assert.ok(singleCalls >= 3, '批量异常后逐段翻译');
  server.close();
});

test('translateSingle 空返回抛 UNTRANSLATED_RESPONSE', async () => {
  const server = await startMockServer(async () => ({ choices: [{ message: { content: '' } }] }));
  await assert.rejects(
    () => translateSingle(baseService(server.address().port), 'hi', 'zh-CN'),
    (e) => e.code === 'UNTRANSLATED_RESPONSE');
  server.close();
});

test('testService 连通性返回延迟与示例', async () => {
  const server = await startMockServer(async () => ({ choices: [{ message: { content: '你好，连接测试。' } }] }));
  const result = await testService(baseService(server.address().port), 'zh-CN');
  assert.equal(result.ok, true);
  assert.equal(result.sample, '你好，连接测试。');
  assert.ok(result.latencyMs >= 0);
  server.close();
});

test('HTTP 4xx 错误不重试并抛出', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'unauthorized' } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await assert.rejects(
    () => translateSingle(baseService(server.address().port), 'hi', 'zh-CN'),
    (e) => e.status === 401 && e.retryable === false);
  server.close();
});

test('进度回调按段落推进', async () => {
  const server = await startMockServer(async (payload) => {
    const user = payload.messages.find((m) => m.role === 'user').content;
    if (user.startsWith('Translate every')) {
      const origin = JSON.parse(user.split('\n\n')[1]);
      return { choices: [{ message: { content: JSON.stringify(origin.map(([i, t]) => [i, '译' + t])) } }] };
    }
    return { choices: [{ message: { content: '译' + user.split('\n\n')[1] } }] };
  });
  const seen = [];
  const { results } = await translateParagraphs(baseService(server.address().port),
    ['a', 'b', 'c', 'd', 'e'], 'zh-CN', { onProgress: (p) => seen.push(p) });
  assert.equal(results.length, 5);
  const last = seen[seen.length - 1];
  assert.equal(last.done, last.total, '最终进度应完成');
  server.close();
});

test('existing 参数跳过已翻译段落（继续翻译）', async () => {
  let requested = [];
  const server = await startMockServer(async (payload) => {
    const user = payload.messages.find((m) => m.role === 'user').content;
    if (user.startsWith('Translate every')) {
      const origin = JSON.parse(user.split('\n\n')[1]);
      requested = requested.concat(origin.map(([, t]) => t));
      return { choices: [{ message: { content: JSON.stringify(origin.map(([i, t]) => [i, '译' + t])) } }] };
    }
    requested.push(user.split('\n\n')[1]);
    return { choices: [{ message: { content: '译' + user.split('\n\n')[1] } }] };
  });
  const existing = ['已译A', '', '已译C', '', ''];
  const { results } = await translateParagraphs(baseService(server.address().port),
    ['A', 'B', 'C', 'D', 'E'], 'zh-CN', { existing });
  assert.equal(results[0], '已译A', '已有译文保留');
  assert.equal(results[2], '已译C', '已有译文保留');
  assert.ok(results[1], 'B 已翻译');
  assert.ok(results[3], 'D 已翻译');
  assert.ok(results[4], 'E 已翻译');
  assert.ok(!requested.includes('A') && !requested.includes('C'), '已翻译段落不应再次请求');
  server.close();
});
