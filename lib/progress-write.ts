/* ─────────────────────────────────────────────────────────────────────────
   StudyMate · Host 半数据层 —— 手动改节点的学习状态

   为什么需要这一份：运行期状态只写在 `subjects/<slug>/progress.yaml`（规格 §5.2：
   curriculum.yaml 里的 `status` 只是建课时的快照）。原来只有 agent 会写这个文件，
   学生看到「学习中 / 已学完」想自己改一下，没有入口。

   为什么是**文本级**修改而不是重写整份 YAML：
     · 仓库里只有解析器（lib/yaml.ts）没有发射器，重写会把注释、顺序、
       手写的引号风格全部丢掉；
     · 这份文件是 agent 与人共写的，注释里写着「学生自述已学完」这类证据来源，
       丢掉就是丢证据。
   所以这里只做三件事：换掉目标节点块里的 `status:` 取值、没有块就追加两条、
   已有的 `updated_at` 顺手刷成现在。其余字节逐行原样保留。

   写盘走 tmp + rename：中途崩溃只会留下一个临时文件，不会留下半份 progress.yaml。
   ───────────────────────────────────────────────────────────────────────── */

import fs from 'node:fs';
import path from 'node:path';

import { parseYaml } from './yaml.ts';
import { TIERS } from './core/rules.ts';
import { isWithin } from './paths.ts';

export type SetTierResult =
  | { ok: true; tier: string; created: boolean }
  | { ok: false; status: number; code: string; message: string };

/** 科目目录名：与 `buildLibrary` 的读法一致（目录名就是 slug）。 */
const SUBJECT_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** 节点 id：curriculum.yaml 里的 `id`，比 slug 多允许冒号（有的课用 `a:b` 分段）。 */
const NODE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/** 失败信封的简写（router 层原样映射成 HTTP 状态）。 */
function fail(status: number, code: string, message: string): SetTierResult {
  return { ok: false, status, code, message };
}

/** 科目目录的绝对路径；slug 不合法或越界时给 null。 */
export function subjectDirOf(workspace: string, slug: unknown): string | null {
  if (typeof slug !== 'string' || !SUBJECT_SLUG.test(slug)) return null;
  const subjectsDir = path.join(workspace, '.learning', 'subjects');
  const dir = path.join(subjectsDir, slug);
  return isWithin(subjectsDir, dir) ? dir : null;
}

/** 读一份 YAML（不存在按空对象处理，与 library.ts 的口径一致）。 */
function readObject(file: string): Record<string, any> {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return {};
  }
  return (parseYaml(text, { file }) || {}) as Record<string, any>;
}

/** 缩进宽度（只数空格；tab 缩进的 YAML 会被解析器拒掉，这里不额外兜）。 */
function indentOf(line: string): number {
  let count = 0;
  while (count < line.length && line[count] === ' ') count += 1;
  return count;
}

/** 顶层键（顶格、非注释、非空行）。 */
function isTopLevelKey(line: string): boolean {
  return line.length > 0 && line[0] !== ' ' && line[0] !== '#' && line[0] !== '-';
}

/** 流式写法（`hw5-normal: {status: 学习中, notes: "…"}`）改不动时抛这个。 */
export class UnsupportedProgressShape extends Error {}

/**
 * 单行流式映射：`  <node>: {status: 学习中, notes: "…"}`
 *
 * 只处理一行写完的 `{…}`；跨行流式（`{` 后面换行）返回 null，交给上层拒绝写入——
 * 猜错的代价是把学生的进度文件写坏（2026-11-07 真发生过一次：math5529h 用的就是这种写法，
 * 旧实现把它当「节点不存在」，在下面追加了一条 status，缩进直接非法）。
 *
 * @returns 改写后的整行，或 null（表示不认识这种形状）
 */
function rewriteFlowEntry(line: string, tier: string): string | null {
  const open = line.indexOf('{');
  if (open === -1) return null;
  const close = line.lastIndexOf('}');
  if (close === -1 || close < open) return null;
  const head = line.slice(0, open + 1);
  const inner = line.slice(open + 1, close);
  const tail = line.slice(close);
  /* 重复的 status 键必须**去重**，不能只改第一个：
     解析器读的是最后一个，只改第一个等于没改（而且写前校验会因此拦下整次写入，
     表现为「点了没反应」）。这里保留第一个、删掉其余重复键，
     连同它前面的逗号一起去掉，免得留下 `{a: 1, , b: 2}`。 */
  let seenStatus = false;
  const replaced = inner.replace(/(^|,)(\s*status:\s*)([^,}]*)/g, (_match, separator: string, key: string) => {
    if (seenStatus) return '';
    seenStatus = true;
    return `${separator}${key}${tier}`;
  });
  if (!seenStatus) {
    // 没有 status 字段：加到映射最前面
    const rest = inner.trim();
    return `${head}status: ${tier}${rest.length > 0 ? `, ${rest}` : ''}${tail}`;
  }
  return head + replaced + tail;
}

/** 行里是否出现了流式映射的开头（`key: {`）。 */
function opensFlowMapping(line: string): boolean {
  return /:\s*\{/.test(line) && line.lastIndexOf('}') < line.indexOf('{');
}

/**
 * 在 progress.yaml 的原文里把某个节点的 status 换成 `tier`。
 *
 * 纯字符串进出，不碰文件系统——单测能直接覆盖边界（节点不存在、status 行缺失、
 * nodes 是最后一块、文件末尾没有换行）。
 *
 * @param text - 原文件内容（不存在时给空串）
 * @param node - 节点 id
 * @param tier - 三档之一
 * @param stamp - 写进 `updated_at` 的时间戳（调用方给，便于测试）
 * @returns 新内容与是否新建了节点块
 */
export function rewriteProgress(text: string, node: string, tier: string, stamp: string): { text: string; created: boolean } {
  const trailingNewline = text.endsWith('\n');
  const lines = text.length === 0 ? [] : text.replace(/\n$/, '').split('\n');

  // 定位 `nodes:` 这一块
  let nodesAt = lines.findIndex((line) => /^nodes:\s*(#.*)?$/.test(line));
  if (nodesAt === -1) {
    if (lines.length > 0 && lines[lines.length - 1].trim() !== '') lines.push('');
    lines.push('nodes:');
    nodesAt = lines.length - 1;
  }
  // nodes 块的结束：下一个顶层键
  let blockEnd = lines.length;
  for (let index = nodesAt + 1; index < lines.length; index += 1) {
    if (isTopLevelKey(lines[index])) {
      blockEnd = index;
      break;
    }
  }

  // 找节点块：两空格缩进、以 `<node>:` 开头
  const header = `  ${node}:`;
  let nodeAt = -1;
  for (let index = nodesAt + 1; index < blockEnd; index += 1) {
    const line = lines[index];
    if (line === header || line.startsWith(`${header} `)) {
      nodeAt = index;
      break;
    }
  }

  let created = false;
  if (nodeAt !== -1 && lines[nodeAt].includes('{')) {
    // 流式写法：整行改；跨行流式不认识就明确拒绝，别猜
    const rewrittenLine = rewriteFlowEntry(lines[nodeAt], tier);
    if (rewrittenLine === null) {
      throw new UnsupportedProgressShape(`节点 ${node} 用的是跨行流式写法，暂不支持改写（不会写坏文件，请手工改这一行）`);
    }
    lines[nodeAt] = rewrittenLine;
  } else if (nodeAt === -1) {
    // 没有这个节点：在 nodes 块末尾追加两条
    const insertAt = blockEnd === lines.length ? lines.length : blockEnd;
    lines.splice(insertAt, 0, header, `    status: ${tier}`);
    created = true;
  } else {
    // 节点块的范围：到下一个缩进 <= 2 的兄弟键为止
    let nodeEnd = blockEnd;
    for (let index = nodeAt + 1; index < blockEnd; index += 1) {
      if (indentOf(lines[index]) <= 2 && lines[index].trim() !== '') {
        nodeEnd = index;
        break;
      }
    }
    let replaced = false;
    for (let index = nodeAt + 1; index < nodeEnd; index += 1) {
      const matched = /^(\s+status:\s*)(.*)$/.exec(lines[index]);
      if (matched !== null) {
        lines[index] = `${matched[1]}${tier}`;
        replaced = true;
        break;
      }
    }
    if (!replaced) lines.splice(nodeAt + 1, 0, `    status: ${tier}`);
  }

  // updated_at：有就刷新，没有不硬加（保持文件原样）
  const stampAt = lines.findIndex((line) => /^updated_at:/.test(line));
  if (stampAt !== -1) lines[stampAt] = `updated_at: "${stamp}"`;

  const next = lines.join('\n');
  return { text: trailingNewline || text.length === 0 ? `${next}\n` : next, created };
}

/**
 * 把某科目的某个节点状态改成 `tier`。
 *
 * 校验顺序：状态词表 → 科目目录 → 节点是否在课程大纲里。节点不在大纲里一律拒绝
 * （否则一个手滑的 id 会在 progress.yaml 里长出一条永远匹配不上任何课件的记录）。
 */
export function setNodeTier(options: { workspace: string; subject: unknown; node: unknown; tier: unknown }): SetTierResult {
  const { workspace, subject, node, tier } = options;
  if (typeof tier !== 'string' || !(TIERS as readonly string[]).includes(tier)) {
    return fail(400, 'tier-invalid', `状态只能是 ${TIERS.join(' / ')}`);
  }
  if (typeof node !== 'string' || !NODE_ID.test(node)) {
    return fail(400, 'node-invalid', '节点 id 不合法');
  }
  const dir = subjectDirOf(workspace, subject);
  if (dir === null) return fail(400, 'subject-invalid', '科目名不合法');
  if (!fs.existsSync(dir)) return fail(404, 'subject-unknown', `找不到科目：${subject}`);

  const curriculum = readObject(path.join(dir, 'curriculum.yaml'));
  const nodes: any[] = Array.isArray(curriculum.nodes) ? curriculum.nodes : [];
  const known = nodes.some((item) => String(item?.id ?? '') === node);
  if (!known) return fail(404, 'node-unknown', `课程大纲里没有节点 ${node}`);

  const file = path.join(dir, 'progress.yaml');
  let current = '';
  try {
    current = fs.readFileSync(file, 'utf8');
  } catch {
    current = '';
  }
  const stamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  let rewritten: { text: string; created: boolean };
  try {
    rewritten = rewriteProgress(current, node, tier, stamp);
  } catch (error) {
    if (error instanceof UnsupportedProgressShape) {
      return fail(422, 'progress-shape-unsupported', error.message);
    }
    throw error;
  }

  /* 写盘前的硬校验：新内容必须能解析，且解析出来的那个节点状态**就是**目标状态。
     2026-11-07 那次事故（math5529h 的流式写法被当成「节点不存在」、追加了一条
     status 导致缩进非法、整门科目读不出来）就是少了这一步。校验不过就一个字节都不写。 */
  let parsed: Record<string, any> | null = null;
  try {
    parsed = (parseYaml(rewritten.text, { file }) || null) as Record<string, any> | null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail(500, 'rewrite-invalid', `改写后的 progress.yaml 解析不了，已放弃写入：${message}`);
  }
  const written = parsed?.nodes?.[node];
  const writtenTier = written !== null && typeof written === 'object' ? written.status : undefined;
  if (writtenTier !== tier) {
    return fail(500, 'rewrite-mismatch', `改写后节点的状态不是「${tier}」，已放弃写入（避免写坏文件）`);
  }

  // 写前留一份上一版：这份文件是学生与 agent 共写的，改坏一次就得手工救
  // （2026-11-07 math5529h 就是靠人工修回来的）。只保留最近一份，不堆积。
  if (current.length > 0) {
    try {
      fs.writeFileSync(`${file}.bak`, current, 'utf8');
    } catch {
      /* 备份写不进去不阻塞主流程 */
    }
  }

  // tmp + rename：同目录，避免跨设备 rename 退化成复制
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, rewritten.text, 'utf8');
  fs.renameSync(tmp, file);

  return { ok: true, tier, created: rewritten.created };
}
