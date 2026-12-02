/**
 * progress.yaml 的文本级改写：只换 status 那一行，其它字节必须原样保留。
 *
 * 这份文件的注释里写着证据来源（「学生自述已学完」），重排一下就丢证据，
 * 所以改写逻辑按纯字符串测，边界都在这儿。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseYaml } from '../lib/yaml.ts';
import { rewriteProgress, setNodeTier, subjectDirOf, UnsupportedProgressShape } from '../lib/progress-write.ts';

const HEADER = '# 示例科目 A 运行期进度。\nupdated_at: "2026-11-04T16:20:00Z"\nnodes:\n';

test('已存在的节点：只换 status，注释与 notes 原样保留', () => {
  const before = `${HEADER}  course-intro:\n    status: 已学完\n    notes: "学生自述已学完"\n  quicksort:\n    status: 学习中\n`;
  const { text, created } = rewriteProgress(before, 'quicksort', '已学完', '2026-11-07T12:00:00Z');
  assert.equal(created, false);
  assert.match(text, /# 示例科目 A 运行期进度。/);
  assert.match(text, /notes: "学生自述已学完"/);
  assert.match(text, /  quicksort:\n {4}status: 已学完/);
  assert.match(text, /updated_at: "2026-11-07T12:00:00Z"/);
  // 别的节点不动
  assert.match(text, /  course-intro:\n {4}status: 已学完/);
});

test('节点不存在：追加到 nodes 块末尾，并报 created', () => {
  const before = `${HEADER}  a:\n    status: 未开始\n`;
  const { text, created } = rewriteProgress(before, 'b', '学习中', '2026-11-07T12:00:00Z');
  assert.equal(created, true);
  assert.match(text, /  b:\n {4}status: 学习中\n$/);
  assert.match(text, /  a:\n {4}status: 未开始/);
});

test('节点存在但没有 status 行：在块首插入一条', () => {
  const before = `${HEADER}  a:\n    notes: "只有笔记"\n`;
  const { text, created } = rewriteProgress(before, 'a', '已学完', '2026-11-07T12:00:00Z');
  assert.equal(created, false);
  assert.match(text, /  a:\n {4}status: 已学完\n {4}notes: "只有笔记"/);
});

test('文件里没有 nodes 块：补一个', () => {
  const { text, created } = rewriteProgress('updated_at: "2026-11-01T00:00:00Z"\n', 'a', '学习中', '2026-11-07T12:00:00Z');
  assert.equal(created, true);
  assert.match(text, /updated_at: "2026-11-07T12:00:00Z"/);
  assert.match(text, /nodes:\n {2}a:\n {4}status: 学习中/);
});

test('末尾换行保持：有就留，没有就不加', () => {
  const withNewline = rewriteProgress(`${HEADER}  a:\n    status: 未开始\n`, 'a', '学习中', 'x');
  assert.ok(withNewline.text.endsWith('\n'));
  const withoutNewline = rewriteProgress(`${HEADER}  a:\n    status: 未开始`, 'a', '学习中', 'x');
  assert.ok(!withoutNewline.text.endsWith('\n'));
});

test('subjectDirOf：非法 slug 与越界一律 null', () => {
  const workspace = '/tmp/ws';
  assert.equal(subjectDirOf(workspace, '../etc'), null);
  assert.equal(subjectDirOf(workspace, ''), null);
  assert.equal(subjectDirOf(workspace, 'cse2331'), path.join(workspace, '.learning', 'subjects', 'cse2331'));
});

test('setNodeTier：状态词表与「节点必须在大纲里」都拦住', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-tier-'));
  const dir = path.join(workspace, '.learning', 'subjects', 'demo');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'curriculum.yaml'), 'nodes:\n  - id: a\n    title: A\n');
  fs.writeFileSync(path.join(dir, 'progress.yaml'), `${HEADER}  a:\n    status: 未开始\n`);

  const badTier = setNodeTier({ workspace, subject: 'demo', node: 'a', tier: '完成' });
  assert.equal(badTier.ok, false);
  assert.equal(badTier.status, 400);

  const unknownNode = setNodeTier({ workspace, subject: 'demo', node: 'zzz', tier: '学习中' });
  assert.equal(unknownNode.ok, false);
  assert.equal(unknownNode.status, 404);

  const ok = setNodeTier({ workspace, subject: 'demo', node: 'a', tier: '已学完' });
  assert.equal(ok.ok, true);
  const after = fs.readFileSync(path.join(dir, 'progress.yaml'), 'utf8');
  assert.match(after, /  a:\n {4}status: 已学完/);
  assert.ok(!fs.readdirSync(dir).some((name) => name.includes('.tmp-')), '临时文件应当被 rename 掉');
});

/* ── 流式写法（2026-11-07 math5529h 事故的回归）──────────────────────────── */

test('流式写法：只换花括号里的 status，notes 原样', () => {
  const before = `${HEADER}  hw5-normal: {status: 学习中, notes: "第 0001 节课件已交付"}\n`;
  const { text, created } = rewriteProgress(before, 'hw5-normal', '已学完', '2026-11-08T00:00:00Z');
  assert.equal(created, false);
  assert.match(text, /  hw5-normal: \{status: 已学完, notes: "第 0001 节课件已交付"\}/);
  assert.doesNotMatch(text, /^\s+status: 已学完$/m, '不能再追加一条孤立的 status 行');
});

test('流式写法：映射里没有 status 时补在最前面', () => {
  const before = `${HEADER}  hw1: {notes: "只有笔记"}\n`;
  const { text } = rewriteProgress(before, 'hw1', '学习中', 'x');
  assert.match(text, /  hw1: \{status: 学习中, notes: "只有笔记"\}/);
});

test('跨行流式写法：明确拒绝，不猜', () => {
  const before = `${HEADER}  hw1: {\n    status: 未开始,\n  }\n`;
  assert.throws(() => rewriteProgress(before, 'hw1', '已学完', 'x'), UnsupportedProgressShape);
});

test('事故回归：math5529h 那种整份流式文件点一下之后仍然可解析', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-flow-'));
  const dir = path.join(workspace, '.learning', 'subjects', 'math5529h');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'curriculum.yaml'), [
    'nodes:',
    '  - id: hw5-normal',
    '    title: HW5',
    '  - id: hw6-difference',
    '    title: HW6',
    '',
  ].join('\n'));
  const flow = [
    '# 示例科目 B 运行期进度。',
    'updated_at: "2026-11-07T00:00:00Z"',
    'nodes:',
    '  hw5-normal: {status: 学习中, notes: "第 0001 节课件已交付"}',
    '  hw6-difference: {status: 学习中, notes: "第 0002 节课件已交付"}',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'progress.yaml'), flow);

  const result = setNodeTier({ workspace, subject: 'math5529h', node: 'hw5-normal', tier: '已学完' });
  assert.equal(result.ok, true, JSON.stringify(result));

  const after = fs.readFileSync(path.join(dir, 'progress.yaml'), 'utf8');
  // 关键：结果必须仍然能被解析，且只改了目标那一处
  const parsed = parseYaml(after);
  assert.equal(parsed.nodes['hw5-normal'].status, '已学完');
  assert.equal(parsed.nodes['hw5-normal'].notes, '第 0001 节课件已交付');
  assert.equal(parsed.nodes['hw6-difference'].status, '学习中');
  assert.equal(after.split('\n').length, flow.split('\n').length, '不应该多出行');
  // 写前留了上一版
  assert.equal(fs.readFileSync(path.join(dir, 'progress.yaml.bak'), 'utf8'), flow);
});

/* ── 重复 status 键（2026-11-14 hw10-convex 事故）──────────────────────────── */

test('重复 status 键：去重而不是只改第一个（解析器读最后一个）', () => {
  const before = `${HEADER}  hw10-convex: {status: 学习中, status: 学习中, notes: "第 0012 节课件已交付"}\n`;
  const { text } = rewriteProgress(before, 'hw10-convex', '已学完', '2026-11-14T00:00:00Z');
  assert.match(text, /\{status: 已学完, notes: "第 0012 节课件已交付"\}/);
  assert.doesNotMatch(text, /status:[^,}]*,\s*status:/, '不能留下重复键');
  // 关键：解析出来必须真的是目标状态
  const parsed = parseYaml(text);
  assert.equal(parsed.nodes['hw10-convex'].status, '已学完');
});

test('重复 status 键出现在末尾也要处理干净', () => {
  const before = `${HEADER}  a: {notes: "x", status: 未开始, status: 未开始}\n`;
  const { text } = rewriteProgress(before, 'a', '已学完', 'T');
  assert.equal(parseYaml(text).nodes.a.status, '已学完');
  assert.doesNotMatch(text, /,\s*,/, '不能留下空档逗号');
});
