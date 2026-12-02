/* ─────────────────────────────────────────────────────────────────────────
   StudyMate · 问答域 —— 一段答疑的**问答历史**（磁盘上的 jsonl）

   为什么要有这个文件：答疑从「宿主的一条真会话」改成 headless 调用之后，上下文连续性不再由
   宿主的 append-only 会话日志提供——`ctx.llm.stream` 是无状态调用，每次都得把完整 messages
   自己传进去。这段历史就是那时要传的东西，落在 `<科目>/qa/<节点>.jsonl`。

   三条刻意的写法：

     · **只追加，不重写。** 每条问答两行（user 一行、assistant 一行），`appendFileSync` 直接
       接在末尾。整份读改写会让「两个人同时问」变成静默丢一轮；追加撞不上。
     · **读不出来不是错误。** 文件不存在、某行是坏 JSON、或者整个目录没有，一律当「没有历史」
       返回空数组。答疑面板不该因为历史文件坏掉就打不开——这与 `memory.ts` 里「读不到不是错误」
       是同一条口径。
     · **读侧截断到最近 MAX_LINES 行。** 课件里的答疑可能问上几十轮，全塞进 messages 会把
       上下文窗口挤爆、也会让每一轮越来越慢。截断发生在**读**的时候，写侧照旧全量追加，这样
       文件本身还是完整的记录，只是喂给模型的窗口有限。

   路径口径：`<subjectPath>/qa/<nodeId>.jsonl`。`subjectPath` 由调用方给绝对路径（与
   `readMemoryFromWorkspace` 收 workspace 同一个姿势），本文件不猜工作区在哪。
   ───────────────────────────────────────────────────────────────────────── */

import fs from 'node:fs';
import path from 'node:path';

/** 一段历史里的一轮。`role` 只有两种，与宿主消息的 role 同名。 */
export interface HistoryEntry {
  role: 'user' | 'assistant';
  text: string;
  /** ISO 时间戳；只为留档与排查，不参与拼 messages。 */
  at: string;
}

/** 读侧最多取多少行（= 100 轮问答）。写侧不受限。 */
export const MAX_LINES = 200;

/** 历史目录名：科目目录下与 lessons / attempts 并列。 */
export const QA_DIR = 'qa';

/** 一段历史的文件路径。`nodeId` 会做一次最小净化，免得 `../` 之类跑出科目目录。
 *  点号也一并换成 `_`：节点 id 按大纲的规矩是「小写字母 + 数字 + 连字符」，本来就不该带点，
 *  而留着点会让 `..` 这种值造出点开头的隐藏文件（无害但难找）。 */
export function historyPath(subjectPath: string, nodeId: string): string {
  const safe = String(nodeId || '').replace(/[^A-Za-z0-9_-]/g, '_');
  return path.join(subjectPath, QA_DIR, `${safe}.jsonl`);
}

/** 把一行文本折成 JSON 行（换行会让 jsonl 一条变多条，必须压平）。 */
function oneLine(text: unknown): string {
  return String(text == null ? '' : text).replace(/\r?\n/g, '\\n');
}

/**
 * 读一段历史。**读不到就是空数组，绝不抛。**
 *
 * 坏行跳过而不是整份作废：问过二十轮之后某一行因为断电写了半截，不应该让前十九轮一起消失。
 */
export function readHistory(subjectPath: string, nodeId: string): HistoryEntry[] {
  let raw = '';
  try {
    raw = fs.readFileSync(historyPath(subjectPath, nodeId), 'utf8');
  } catch {
    return [];
  }
  const lines = raw.split('\n').filter((line) => line.trim() !== '');
  const recent = lines.slice(-MAX_LINES);
  const out: HistoryEntry[] = [];
  for (const line of recent) {
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      const role = parsed.role === 'assistant' ? 'assistant' : parsed.role === 'user' ? 'user' : null;
      const text = typeof parsed.text === 'string' ? parsed.text : '';
      if (!role || text === '') continue;
      out.push({ role, text, at: typeof parsed.at === 'string' ? parsed.at : '' });
    } catch {
      // 坏行跳过：见函数头「坏行跳过而不是整份作废」
    }
  }
  return out;
}

/**
 * 追加一轮问答。**失败返回 false，不抛**——答案已经拿到了，历史没存上不该把它一起弄丢；
 * 调用方会把 `historySaved:false` 带回去，让学生知道「这一段下次可能接不上」。
 */
export function appendHistory(subjectPath: string, nodeId: string, entries: HistoryEntry[]): boolean {
  if (!entries.length) return true;
  try {
    const file = historyPath(subjectPath, nodeId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const body = entries
      .map((entry) => JSON.stringify({ role: entry.role, text: oneLine(entry.text), at: entry.at }))
      .join('\n');
    fs.appendFileSync(file, `${body}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** 造一条 user / assistant 记录（调用方只需要给文本，时间戳在这里统一取）。 */
export function entry(role: 'user' | 'assistant', text: string): HistoryEntry {
  return { role, text, at: new Date().toISOString() };
}
