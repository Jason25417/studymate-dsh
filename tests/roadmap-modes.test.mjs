/**
 * 路线图的两种展示方式：分层布局的纯函数 + 客户端接线。
 *
 * 布局函数在 client.js 里由 `/* layout-dag:begin *\/ … :end` 包着——那里没有任何 DOM 依赖，
 * 直接取出来在 Node 里跑，比在浏览器里点一遍可靠。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = fs.readFileSync(path.join(root, 'lib/client.js'), 'utf8');

function loadLayout() {
  const start = source.indexOf('/* layout-dag:begin */');
  const end = source.indexOf('/* layout-dag:end */');
  assert.ok(start !== -1 && end !== -1, 'client.js 里找不到 layout-dag 区块');
  const region = source.slice(start, end);
  return new Function(`${region}\nreturn { byNodeNumber, layoutDag };`)();
}

const NODES = [
  { id: 'c', title: 'C', number: '03', level: 1, prerequisites: ['a'] },
  { id: 'a', title: 'A', number: '01', level: 0, prerequisites: [] },
  { id: 'b', title: 'B', number: '02', level: 0, prerequisites: [] },
  { id: 'd', title: 'D', number: '04', level: 2, prerequisites: ['a', 'b', 'ghost'] },
];

test('布局：横轴按 level，纵轴按编号', () => {
  const { layoutDag } = loadLayout();
  const layout = layoutDag(NODES, { cardWidth: 200, cardHeight: 76, gapX: 76, gapY: 18 });
  assert.deepEqual(layout.levels, [0, 1, 2]);
  assert.deepEqual(layout.positions.get('a'), { x: 0, y: 0 });
  assert.deepEqual(layout.positions.get('b'), { x: 0, y: 94 });
  assert.deepEqual(layout.positions.get('c'), { x: 276, y: 0 });
  assert.deepEqual(layout.positions.get('d'), { x: 552, y: 0 });
  assert.equal(layout.width, 3 * 276 - 76);
  assert.equal(layout.height, 2 * 94 - 18);
});

test('布局：边来自 prerequisites，未知 id 直接丢掉（不画悬空箭头）', () => {
  const { layoutDag } = loadLayout();
  const layout = layoutDag(NODES);
  const pairs = layout.edges.map((edge) => `${edge.from}->${edge.to}`).sort();
  assert.deepEqual(pairs, ['a->c', 'a->d', 'b->d']);
});

test('布局：没有前置的节点也能摆好，单节点不炸', () => {
  const { layoutDag } = loadLayout();
  const single = layoutDag([{ id: 'solo', title: '只有一个', number: '01', level: 0, prerequisites: [] }]);
  assert.equal(single.edges.length, 0);
  assert.deepEqual(single.positions.get('solo'), { x: 0, y: 0 });
  assert.deepEqual(layoutDag([]).positions.size, 0);
});

test('编号序：数字优先，"2" 排在 "10" 前面', () => {
  const { byNodeNumber } = loadLayout();
  const sorted = [
    { id: 'x', title: 'X', number: '10' },
    { id: 'y', title: 'Y', number: '2' },
    { id: 'z', title: 'Z', number: '1' },
  ].slice().sort(byNodeNumber).map((node) => node.id);
  assert.deepEqual(sorted, ['z', 'y', 'x']);
});

test('客户端：有「列表 / 依赖图」切换，且选择会记住', () => {
  assert.match(source, /'列表' : '依赖图'/);
  assert.match(source, /dsh-studymate\.roadmap-mode/);
  assert.match(source, /h\(RoadmapGraph, \{ subject, onNode \}\) : h\(RoadmapList, \{ subject, onNode \}\)/);
  // 无障碍兜底的表格不能少
  assert.match(source, /h\(RoadmapTable, \{ subject, label \}\)/);
});

test('默认是列表（依赖图要点一下才出现）', () => {
  assert.match(source, /getItem\(ROADMAP_MODE_KEY\) === 'graph' \? 'graph' : 'list'/);
});
