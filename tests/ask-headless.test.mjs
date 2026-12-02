// 就地答疑（headless）的单元测试：多轮上下文 + 历史落盘 + 课件只进第一轮。
//
// 为什么单独一个套件：这块的行为全是「协议」——第二轮必须看得见第一轮、课件正文只在第一轮
// 出现、历史读不出来不能抛。它们不是实现细节，坏了就是学生「问到一半突然忘了」。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  answerQuestion, messagesFor, systemFor, userContentOf, subjectPathOf, LESSON_EXCERPT_CHARS,
} from '../lib/ask/route.ts';
import { appendHistory, entry, historyPath, readHistory, MAX_LINES } from '../lib/ask/history.ts';

/** 造一个临时工作区：一个科目、一节课。 */
function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studymate-ask-'));
  const subjectDir = path.join(root, '.learning', 'subjects', 'demo');
  fs.mkdirSync(path.join(subjectDir, 'lessons'), { recursive: true });
  fs.writeFileSync(path.join(subjectDir, 'lessons', '0001-demo.md'), '# 正文\nLESSON_MARKER', 'utf8');
  return { root, subjectDir };
}

/** 假模型：每次调用记下请求，回一句能认出轮次的话。 */
function stubLlm() {
  const calls = [];
  return {
    calls,
    llm: {
      stream: async (request) => {
        calls.push({ system: request.system || '', messages: request.messages.map((m) => `${m.role}:${m.content}`) });
        return (async function* () {
          yield { kind: 'block-start' };
          yield { kind: 'text-delta', delta: `回答第${calls.length}次` };
          yield { kind: 'finish' };
        })();
      },
    },
  };
}

const model = { currentSelection: () => ({ provider: 'p', model: 'm' }) };

test('第一轮：system 里带课件正文，messages 只有本轮提问', async () => {
  const { root } = workspace();
  const { llm, calls } = stubLlm();
  const view = await answerQuestion({ workspace: root, agentDefaultModel: model, llm, readMemory: () => '' },
    { subject: 'demo', nodeId: 'demo', question: '第一问' });

  assert.equal(view.ok, true);
  assert.equal(view.historyTurns, 0);
  assert.equal(calls[0].system.includes('LESSON_MARKER'), true);
  assert.deepEqual(calls[0].messages, ['user:第一问']);
});

test('第二轮：system 不再带课件正文，但 messages 里有第一轮的问答', async () => {
  const { root } = workspace();
  const { llm, calls } = stubLlm();
  const deps = { workspace: root, agentDefaultModel: model, llm, readMemory: () => '' };

  await answerQuestion(deps, { subject: 'demo', nodeId: 'demo', question: '第一问' });
  const second = await answerQuestion(deps, { subject: 'demo', nodeId: 'demo', question: '第二问' });

  assert.equal(second.ok, true);
  assert.equal(second.historyTurns, 2, '第一轮的两条（user + assistant）都该被读到');
  assert.equal(calls[1].system.includes('LESSON_MARKER'), false, '课件正文只进第一轮');
  assert.equal(calls[1].messages[0], 'user:第一问');
  assert.equal(calls[1].messages[1], 'assistant:回答第1次');
  assert.equal(calls[1].messages[2], 'user:第二问');
});

test('划中的原文跟着这一轮的 user 内容走', async () => {
  const { root } = workspace();
  const { llm, calls } = stubLlm();
  await answerQuestion({ workspace: root, agentDefaultModel: model, llm, readMemory: () => '' },
    { subject: 'demo', nodeId: 'demo', question: '这是什么意思', quote: '被划中那句' });

  assert.equal(calls[0].messages[0].includes('被划中那句'), true);
  assert.equal(calls[0].messages[0].includes('这是什么意思'), true);
});

test('共享记忆进了 system（画像三节）', async () => {
  const { root } = workspace();
  const { llm, calls } = stubLlm();
  await answerQuestion({ workspace: root, agentDefaultModel: model, llm, readMemory: () => '偏好：例子先行' },
    { subject: 'demo', nodeId: 'demo', question: '问' });

  assert.equal(calls[0].system.includes('偏好：例子先行'), true);
});

test('没有可用模型：available=false，一条历史都不写', async () => {
  const { root, subjectDir } = workspace();
  const view = await answerQuestion({ workspace: root, agentDefaultModel: { currentSelection: () => null }, llm: { stream: async () => (async function* () {})() } },
    { subject: 'demo', nodeId: 'demo', question: '问' });

  assert.equal(view.available, false);
  assert.equal(fs.existsSync(path.join(subjectDir, 'qa')), false);
});

test('模型返回空答案：ok=false，不把空回答写进历史', async () => {
  const { root, subjectDir } = workspace();
  const llm = { stream: async () => (async function* () { yield { kind: 'text-delta', delta: '  ' }; })() };
  const view = await answerQuestion({ workspace: root, agentDefaultModel: model, llm },
    { subject: 'demo', nodeId: 'demo', question: '问' });

  assert.equal(view.ok, false);
  assert.equal(view.error.code, 'empty-answer');
  assert.equal(fs.existsSync(path.join(subjectDir, 'qa')), false);
});

test('模型报错：按码翻译成中文，不抛', async () => {
  const { root } = workspace();
  const llm = { stream: async () => (async function* () { yield { kind: 'error', code: 'RATE_LIMIT' }; })() };
  const view = await answerQuestion({ workspace: root, agentDefaultModel: model, llm },
    { subject: 'demo', nodeId: 'demo', question: '问' });

  assert.equal(view.ok, false);
  assert.equal(view.error.code, 'RATE_LIMIT');
  assert.equal(view.error.message.includes('限流'), true);
});

test('问题为空：400 档的错误，不调模型', async () => {
  const { root } = workspace();
  const { llm, calls } = stubLlm();
  const view = await answerQuestion({ workspace: root, agentDefaultModel: model, llm }, { subject: 'demo', nodeId: 'demo', question: '   ' });

  assert.equal(view.ok, false);
  assert.equal(view.error.code, 'question-empty');
  assert.equal(calls.length, 0);
});

test('没带科目：不猜历史存哪儿，直接报缺', async () => {
  const { root } = workspace();
  const { llm } = stubLlm();
  const view = await answerQuestion({ workspace: root, agentDefaultModel: model, llm }, { nodeId: 'demo', question: '问' });

  assert.equal(view.ok, false);
  assert.equal(view.error.code, 'subject-missing');
});

test('历史文件坏掉：当作没有历史，照常能答', async () => {
  const { root, subjectDir } = workspace();
  const file = historyPath(subjectPathOf(root, 'demo'), 'demo');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '这不是 JSON\n{"role":"user","text":"好的那行"}\n', 'utf8');

  const { llm, calls } = stubLlm();
  const view = await answerQuestion({ workspace: root, agentDefaultModel: model, llm },
    { subject: 'demo', nodeId: 'demo', question: '问' });

  assert.equal(view.ok, true);
  assert.equal(view.historyTurns, 1, '坏行跳过、好行留下');
  assert.equal(calls[0].messages.includes('user:好的那行'), true);
});

test('读侧只取最近 MAX_LINES 行', () => {
  const { root, subjectDir } = workspace();
  const file = historyPath(subjectPathOf(root, 'demo'), 'demo');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = [];
  for (let i = 0; i < MAX_LINES + 40; i += 1) {
    lines.push(JSON.stringify({ role: i % 2 ? 'assistant' : 'user', text: `第${i}条`, at: '' }));
  }
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');

  const history = readHistory(subjectPathOf(root, 'demo'), 'demo');
  assert.equal(history.length, MAX_LINES);
  assert.equal(history[history.length - 1].text, `第${MAX_LINES + 39}条`, '保留的是最近的那些');
});

test('追加是纯追加：不重写已有历史', () => {
  const { root } = workspace();
  const subjectPath = subjectPathOf(root, 'demo');
  appendHistory(subjectPath, 'demo', [entry('user', '一'), entry('assistant', '二')]);
  appendHistory(subjectPath, 'demo', [entry('user', '三'), entry('assistant', '四')]);

  const history = readHistory(subjectPath, 'demo');
  assert.deepEqual(history.map((h) => h.text), ['一', '二', '三', '四']);
});

test('多行文本能安全落盘（jsonl 不会一条变多条）', () => {
  const { root } = workspace();
  const subjectPath = subjectPathOf(root, 'demo');
  appendHistory(subjectPath, 'demo', [entry('assistant', '第一行\n第二行')]);

  const raw = fs.readFileSync(historyPath(subjectPath, 'demo'), 'utf8').trim().split('\n');
  assert.equal(raw.length, 1, '换行被压平，仍然是一行');
  assert.equal(readHistory(subjectPath, 'demo')[0].text.includes('第二行'), true);
});

test('节点 id 里的路径字符不会跑出科目目录', () => {
  const file = historyPath('/tmp/subject', '../../etc/passwd');
  const base = path.resolve('/tmp/subject/qa');
  assert.equal(path.dirname(path.resolve(file)), base, '落点必须在 qa 目录里');
  assert.equal(path.relative(base, path.resolve(file)).includes('/'), false, '不能多出一层目录');
});

test('拼接函数：system 与 messages 的形状', () => {
  const system = systemFor({ memory: '', nodeId: 'n1', lesson: '正文', includeLesson: true });
  assert.equal(system.includes('n1'), true);
  assert.equal(system.includes('正文'), true);
  assert.equal(systemFor({ memory: '', nodeId: 'n1', lesson: '正文', includeLesson: false }).includes('正文'), false);

  assert.deepEqual(messagesFor([], '问'), [{ role: 'user', content: '问' }]);
  assert.equal(messagesFor([{ role: 'user', text: '旧', at: '' }], '新').length, 2);
  assert.equal(userContentOf({ question: '问' }), '问');
  assert.equal(LESSON_EXCERPT_CHARS > 0, true);
});
