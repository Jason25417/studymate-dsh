/**
 * 客户端「点一下改状态」的结构核对：组件在、三处都换成了它、写盘路由对得上。
 *
 * 这里不跑 DOM（client.js 是一整份浏览器 bundle），只做源码级断言：
 * 一旦有人把 chip 改回不可点的 span，或者把端点和 Host 侧写岔，这条会红。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const client = fs.readFileSync(path.join(root, 'lib/client.js'), 'utf8');
const host = fs.readFileSync(path.join(root, 'bin/dsh-plugin.ts'), 'utf8');

test('写盘端点：客户端与 Host 半用同一个路径', () => {
  assert.match(client, /const TIER_ENDPOINT = '\/api\/studymate\/tier';/);
  assert.match(host, /path: '\/api\/studymate\/tier'/);
  assert.match(host, /methods: \['POST'\]/);
});

test('三档循环：未开始 → 学习中 → 已学完 → 未开始', () => {
  assert.match(client, /const TIER_CYCLE = \{ '未开始': '学习中', '学习中': '已学完', '已学完': '未开始' \};/);
});

test('TierChip：span + role=button（不能嵌套真 button）+ 键盘可达', () => {
  assert.match(client, /function TierChip\(\{ subject, node, hint \}\)/);
  assert.match(client, /role: 'button'/);
  assert.match(client, /tabIndex: 0/);
  assert.match(client, /onKeyDown:/);
  // 主卡整张卡就是 <button>，里面再放 <button> 是非法 HTML
  assert.doesNotMatch(client, /h\('button\.smb-chip/);
});

test('所有状态 chip 都换成了 TierChip（不再有只读的 span.smb-chip--<tier>）', () => {
  const readonly = client.match(/h\('span\.smb-chip\.smb-chip--' \+ node\.tier/g) ?? [];
  assert.deepEqual(readonly, [], '还有没换成 TierChip 的状态 chip');
  const usages = client.match(/h\(TierChip, \{/g) ?? [];
  assert.ok(usages.length >= 3, `TierChip 至少要用在三处，实际 ${usages.length}`);
});

test('路线图卡片上的状态也要可点（原来那里是只读 span，点了没反应）', () => {
  // RoadmapCard 是科目页「列表 / 依赖图」里的卡片；它的状态 chip 曾漏换成 TierChip，
  // 于是学生在那个视图点状态毫无反应。这里钉住：不允许再出现只读的 tier span。
  assert.doesNotMatch(client, /h\('span\.smb-chip\.smb-chip--' \+ node\.tier/);
  const usages = (client.match(/h\(TierChip, \{/g) ?? []).length;
  assert.ok(usages >= 4, `TierChip 至少四处（主卡 / 课件头 / 缺课件页 / 路线图卡），实际 ${usages}`);
});

test('失败要看得见：chip 文案会切到「改失败」而不只是写 title', () => {
  assert.match(client, /busy \? '保存中…' : failed \? '改失败' : tier/);
  assert.match(client, /smb-chip--tier-error/);
  // 失败提示会自己消失，不该永久挂在 chip 上
  assert.match(client, /setTimeout\(\(\) => setFailure\(''\), 4000\)/);
});

test('写成功后主动重取库（不依赖文件监听推送）', () => {
  // 2026-11-22：点击写盘成功（POST 200）但界面不更新，因为这次改动没被推送下来。
  assert.match(client, /function requestLibraryReload\(\)/);
  assert.match(client, /onLibraryReloadRequest\(\(\) => load\(true\)\)/, 'useLibrary 要注册自己的静默重读');
  const chip = client.slice(client.indexOf('function TierChip'), client.indexOf('function TierChip') + 2000);
  assert.match(chip, /requestLibraryReload\(\)/, 'TierChip 写完要触发重读');
});

test('「问答」页要撑满高度并接手滚动（否则面板下半截滚不动）', () => {
  // 2026-11-23：答疑页沿用外层的 overflow-y:auto 与普通 block 布局，.smb-asksession 只长到
  // min-height，会话正文被压成一小条，下半截空白处滚轮无处可去。
  assert.match(client, /smb-right__body--fill/);
  assert.match(client, /\.smb-right__body--fill \{[^}]*overflow: hidden/);
  assert.match(client, /\.smb-askbody \{[^}]*display: flex; flex-direction: column/);
  // 那个 240px 的死下限不该再回来
  assert.doesNotMatch(client, /\.smb-asksession \{[^}]*min-height: 240px/);
});
