import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeChatEndpoint,
  takeTranslationBatch,
  buildBatchPrompt,
  parseCompactBatch,
  extractAssistantContent,
  buildChatPayload,
  languageDisplayName,
} from '../src/main/translate-core.js';

test('normalizeChatEndpoint 支持完整地址与 Base URL', () => {
  assert.equal(
    normalizeChatEndpoint('http://192.168.1.5:11434/v1/chat/completions'),
    'http://192.168.1.5:11434/v1/chat/completions');
  assert.equal(
    normalizeChatEndpoint('http://localhost:11434/v1'),
    'http://localhost:11434/v1/chat/completions');
  assert.equal(
    normalizeChatEndpoint('http://localhost:11434/v1/'),
    'http://localhost:11434/v1/chat/completions');
  assert.equal(
    normalizeChatEndpoint('localhost:8000/v1'),
    'http://localhost:8000/v1/chat/completions');
  assert.throws(() => normalizeChatEndpoint(''), /不能为空/);
});

test('takeTranslationBatch 按数量与字符预算切批且至少取一段', () => {
  const mk = (n, len) => Array.from({ length: n }, (_, i) => ({ index: i, text: 'x'.repeat(len) }));
  const q1 = mk(30, 10);
  const b1 = takeTranslationBatch(q1, 16, 3500);
  assert.equal(b1.length, 16);
  assert.equal(q1.length, 14);

  const q2 = mk(10, 1000);
  const b2 = takeTranslationBatch(q2, 16, 3500);
  assert.equal(b2.length, 3); // 3*1000 <= 3500 < 4*1000

  const q3 = [{ index: 0, text: 'y'.repeat(9999) }];
  const b3 = takeTranslationBatch(q3, 16, 3500);
  assert.equal(b3.length, 1, '超长单段也必须成批，避免死锁');

  assert.deepEqual(takeTranslationBatch([], 16, 3500), []);
});

test('buildBatchPrompt 输出编号 JSON 对与目标语言', () => {
  const prompt = buildBatchPrompt(['hello', 'world'], 'zh-CN');
  assert.match(prompt, /Simplified Chinese \(zh-Hans\)/);
  assert.match(prompt, /\[\[0,"hello"\],\[1,"world"\]\]/);
});

test('parseCompactBatch 解析标准数组 / 代码围栏 / JSONL', () => {
  assert.deepEqual(parseCompactBatch('[[0,"你好"],[1,"世界"]]', 2), ['你好', '世界']);
  assert.deepEqual(parseCompactBatch('```json\n[[0,"a"],[1,"b"]]\n```', 2), ['a', 'b']);
  assert.deepEqual(parseCompactBatch('{"i":0,"t":"甲"}\n{"i":1,"t":"乙"}', 2), ['甲', '乙']);
  assert.throws(() => parseCompactBatch('[[0,"only"]]', 2), (e) => e.code === 'COMPACT_BATCH_RESPONSE_INVALID');
  assert.throws(() => parseCompactBatch('乱七八糟', 1), (e) => e.code === 'COMPACT_BATCH_RESPONSE_INVALID');
});

test('extractAssistantContent 去除思考块并取正文', () => {
  const data = { choices: [{ message: { content: '<think>thinking</think>\n[[0,"译文"]]' } }] };
  assert.equal(extractAssistantContent(data), '[[0,"译文"]]');
});

test('buildChatPayload 结构符合 Chat Completions', () => {
  const payload = buildChatPayload({ model: 'qwen', prompt: 'p' });
  assert.equal(payload.model, 'qwen');
  assert.equal(payload.temperature, 0);
  assert.equal(payload.messages.length, 2);
  assert.equal(payload.messages[0].role, 'system');
  assert.equal(payload.stream, undefined);
});

test('languageDisplayName 映射与透传', () => {
  assert.equal(languageDisplayName('zh-CN'), 'Simplified Chinese (zh-Hans)');
  assert.equal(languageDisplayName('vi'), 'vi');
});
