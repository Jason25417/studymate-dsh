/* ─────────────────────────────────────────────────────────────────────────
   StudyMate · 问答域 —— 就地答疑（headless 调用，不建会话）

   这条路由取代 `POST /api/studymate/qa/session`：后者每次提问都在宿主里建一条**真会话**，
   据说「答疑」条条堆进左侧会话列表（#105 的设计，学生嫌乱）。问答面板要的是「就地答完
   停在原地」——那本来就不需要一条会话。

   与旧设计的三个差别，都是刻意的：

     · **不建会话。** 走 `ctx.llm.stream`，一次调用一次回答。侧边栏里什么都不留。
     · **上下文自己扛。** `llm.stream` 是无状态调用，每轮要把完整 messages 传进去。历史落在
       `<科目>/qa/<节点>.jsonl`（见 `history.ts`），读侧截断、写侧全量追加。
     · **课件正文只在第一轮进 system。** 整份正文每轮重发既慢又挤窗口；后续轮靠 history 里
       的问答承载，学生新划的一段走 `quote` 字段单独带上。

   失败分两档，与 `openAskSession` 同一口径：`available:false` = 这条链路上就没有模型；
   `ok:false` + `error.code` = 有模型但这次没答成。
   ───────────────────────────────────────────────────────────────────────── */

import fs from 'node:fs';
import path from 'node:path';

import { resolveWorkspace } from '../workspace.ts';
import { routeError } from '../route-envelope.ts';
import { readMemoryFromWorkspace } from './memory.ts';
import { appendHistory, entry, readHistory, type HistoryEntry } from './history.ts';

/** 与其余 `/api/studymate/*` 同一命名空间。 */
export const ASK_PATH = '/api/studymate/ask';

/** 课件正文进 system 时最多取多少字符（够讲清一节课，又不至于把窗口吃光）。 */
export const LESSON_EXCERPT_CHARS = 6000;

/** 一次请求的输入。都可缺——缺了就是「没有这一块上下文」，不是错。 */
export interface AskInput {
  /** 科目 slug（`subjects/<slug>` 那一段） */
  subject?: string;
  /** 节点 id（`curriculum.yaml` 的 `nodes[].id`） */
  nodeId?: string;
  /** 学生问题（必填，空就是 400） */
  question?: string;
  /** 学生划中的那段原文（可选，每轮都带） */
  quote?: string;
}

/** `llm.stream` 的回执形状：只用到这几块，别的都不认。 */
interface LlmChunk {
  kind?: string;
  delta?: string;
  text?: string;
  code?: string;
  message?: string;
}

/** 模型服务的最小面（不 import 宿主包：本插件零依赖）。 */
export interface AskLlm {
  stream?: (request: {
    provider: string;
    model: string;
    messages: Array<{ role: string; content: string }>;
    system?: string;
    maxTokens?: number;
  }) => AsyncIterable<LlmChunk> | Promise<AsyncIterable<LlmChunk>>;
}

export interface AskDeps {
  workspace: string;
  agentDefaultModel?: { currentSelection?: () => unknown } | null;
  llm?: AskLlm | null;
  readMemory?: (workspace: string) => string;
  /** 读课件正文（测试注入；默认读 `<科目>/lessons/<位次>-<节点>.md`） */
  readLesson?: (subjectPath: string, nodeId: string) => string;
}

/** 回执：要么有答案，要么给出能看懂的原因。 */
export interface AskView {
  available: boolean;
  ok: boolean;
  answer?: string;
  /** 这一轮的历史有没有落盘（false = 下次可能接不上，如实告诉学生） */
  historySaved?: boolean;
  /** 这一轮用了几条历史（0 = 第一轮，system 里带了课件正文） */
  historyTurns?: number;
  reason?: string;
  error?: { code: string; message: string };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 取 `{provider, model}`；取不到返回 null（与 `session.ts` 同一份判据）。 */
export function selectionOf(service?: { currentSelection?: () => unknown } | null): { provider: string; model: string } | null {
  let selection: unknown;
  try {
    selection = service?.currentSelection?.();
  } catch {
    return null;
  }
  if (!selection || typeof selection !== 'object') return null;
  const record = selection as Record<string, unknown>;
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
  const provider = text(record.provider);
  const model = text(record.model);
  return provider === '' || model === '' ? null : { provider, model };
}

/** 科目目录：`<workspace>/.learning/subjects/<slug>`。 */
export function subjectPathOf(workspace: string, subject: string): string {
  const safe = String(subject || '').replace(/[^A-Za-z0-9._-]/g, '_');
  return path.resolve(workspace, '.learning', 'subjects', safe);
}

/**
 * 读课件正文：按节点 id 在 `lessons/` 里找 `<位次>-<节点 id>.md`。
 * 找不到就是空串——第一轮少一块背景，但照常能答。
 */
export function readLessonByNode(subjectPath: string, nodeId: string): string {
  const dir = path.join(subjectPath, 'lessons');
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return '';
  }
  const hit = names.find((name) => name.endsWith(`-${nodeId}.md`));
  if (!hit) return '';
  try {
    return fs.readFileSync(path.join(dir, hit), 'utf8').slice(0, LESSON_EXCERPT_CHARS);
  } catch {
    return '';
  }
}

/** 拼 system：共享记忆 + 节点指针 +（第一轮才带）课件正文。 */
export function systemFor(options: {
  memory: string;
  nodeId: string;
  lesson: string;
  includeLesson: boolean;
}): string {
  const parts: string[] = [];
  parts.push('你是这门课的答疑老师。学生正在阅读课件，划中了其中一段来问。'
    + '只回答被问到的那一处，用中文讲、术语保留英文原词；答完就停，不要展开成整节课。');
  if (options.memory.trim() !== '') parts.push(`【学生画像与讲法偏好】\n${options.memory.trim()}`);
  if (options.nodeId !== '') parts.push(`【当前课件】节点 id：${options.nodeId}`);
  if (options.includeLesson && options.lesson.trim() !== '') {
    parts.push(`【课件正文摘录】\n${options.lesson.trim()}`);
  }
  return parts.join('\n\n');
}

/** 把一轮问句写成 user 内容：划中的原文（若有）在前，问题在后。 */
export function userContentOf(input: AskInput): string {
  const quote = typeof input.quote === 'string' ? input.quote.trim() : '';
  const question = typeof input.question === 'string' ? input.question.trim() : '';
  if (quote === '') return question;
  return `我划中的这段：\n> ${quote.replace(/\r?\n/g, '\n> ')}\n\n我的问题：${question}`;
}

/** 把历史 + 本轮拼成 messages。 */
export function messagesFor(history: HistoryEntry[], current: string): Array<{ role: string; content: string }> {
  const messages = history.map((item) => ({ role: item.role, content: item.text }));
  messages.push({ role: 'user', content: current });
  return messages;
}

/* 并发：同一段答疑（科目 + 节点）排队串行，不同段可以并行。
   串行的理由不是性能，是**顺序**——两轮同时进来时，后一轮的 messages 必须能看见前一轮
   落盘的结果；不排队就会出现「两轮都基于同一份旧历史」的丢轮。 */
const queues = new Map<string, Promise<unknown>>();

function serialize<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  queues.set(key, next);
  void next.finally(() => {
    if (queues.get(key) === next) queues.delete(key);
  }).catch(() => undefined);
  return next;
}

/** 主流程：读历史 → 调模型 → 追加历史 → 回答案。 */
export async function answerQuestion(deps: AskDeps, input: AskInput = {}): Promise<AskView> {
  const question = typeof input.question === 'string' ? input.question.trim() : '';
  if (question === '') {
    return { available: true, ok: false, error: { code: 'question-empty', message: '问题不能为空。' } };
  }

  const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
  const nodeId = typeof input.nodeId === 'string' ? input.nodeId.trim() : '';
  if (subject === '') {
    return { available: true, ok: false, error: { code: 'subject-missing', message: '没带科目 slug（请求体缺 subject），不知道历史存哪儿。' } };
  }

  const selection = selectionOf(deps.agentDefaultModel);
  const llm = deps.llm;
  if (!selection || !llm || typeof llm.stream !== 'function') {
    return {
      available: false,
      ok: false,
      reason: selection
        ? '这个宿主没把模型服务交给插件（ctx.llm 不在），就地答疑发不出去。'
        : '宿主没给出可用的默认模型（ctx.agentDefaultModel.currentSelection() 里没有 provider/model）——先在模型设置里选一个默认模型。',
    };
  }

  const readMemory = deps.readMemory ?? readMemoryFromWorkspace;
  const readLesson = deps.readLesson ?? readLessonByNode;
  const subjectPath = subjectPathOf(deps.workspace, subject);
  const key = `${subject}/${nodeId}`;

  return serialize(key, async (): Promise<AskView> => {
    const history = readHistory(subjectPath, nodeId);
    const memory = (() => {
      try {
        return readMemory(deps.workspace);
      } catch {
        return '';
      }
    })();
    const lesson = history.length === 0 ? readLesson(subjectPath, nodeId) : '';
    const system = systemFor({ memory, nodeId, lesson, includeLesson: history.length === 0 });
    const messages = messagesFor(history, userContentOf(input));

    let answer = '';
    try {
      const stream = await llm.stream!({ provider: selection.provider, model: selection.model, messages, system });
      for await (const chunk of stream) {
        const kind = String(chunk?.kind ?? '');
        if (kind === 'text-delta') {
          const delta = typeof chunk.delta === 'string' ? chunk.delta : typeof chunk.text === 'string' ? chunk.text : '';
          answer += delta;
          continue;
        }
        if (kind === 'error' || kind === 'aborted') {
          const code = String(chunk.code ?? kind);
          return {
            available: true,
            ok: false,
            historyTurns: history.length,
            error: { code, message: llmMessage(code, chunk.message) },
          };
        }
      }
    } catch (error) {
      return {
        available: true,
        ok: false,
        historyTurns: history.length,
        error: { code: 'llm-failed', message: `调模型失败：${messageOf(error)}` },
      };
    }

    if (answer.trim() === '') {
      return {
        available: true,
        ok: false,
        historyTurns: history.length,
        error: { code: 'empty-answer', message: '模型这次没有返回任何内容，换个问法再试。' },
      };
    }

    const saved = appendHistory(subjectPath, nodeId, [
      entry('user', userContentOf(input)),
      entry('assistant', answer),
    ]);

    return { available: true, ok: true, answer, historySaved: saved, historyTurns: history.length };
  });
}

/** 把宿主的错误码翻译成学生能照着做的一句话。 */
function llmMessage(code: string, detail?: string): string {
  const suffix = detail ? `（${detail}）` : '';
  switch (code) {
    case 'NO_ADAPTER':
      return `这个宿主没有为当前 provider 装适配器${suffix}。去模型设置里换一个 provider。`;
    case 'MISSING_CREDENTIAL':
      return `这个 provider 还没配密钥${suffix}。去设置里填上，或换一个有密钥的 provider。`;
    case 'AUTH':
      return `密钥被拒了${suffix}。检查密钥是否过期。`;
    case 'RATE_LIMIT':
      return `被限流了${suffix}。等一会儿再问。`;
    case 'CONTEXT_WINDOW_EXCEEDED':
      return `这一课的历史太长，超出模型窗口了${suffix}。开一段新问答（换个节点）或清掉历史文件再问。`;
    default:
      return `模型调用失败：${code}${suffix}`;
  }
}

/* ── 路由注册 ──────────────────────────────────────────────────────────── */

export interface AskRouteContext {
  agentDefaultModel?: unknown;
  connection?: { fetch?: { register?: (route: unknown) => unknown } };
  effect?: (fn: () => unknown, description?: string) => unknown;
  get?: (name: string) => unknown;
  inject?: (names: string[], handler: (ctx: unknown) => void) => unknown;
}

/** 挂 `POST /api/studymate/ask`。注册约定与其余路由逐字相同：`connection` 就绪才挂。 */
export function registerAskRoute(ctx: AskRouteContext): void {
  if (typeof ctx.inject !== 'function') return;
  const rootModel = ctx.agentDefaultModel ?? ctx.get?.('agentDefaultModel');
  ctx.inject(['connection'], (connectionCtx: unknown) => {
    const child = connectionCtx as {
      connection?: { fetch?: { register?: (route: unknown) => unknown } };
      effect?: (fn: () => unknown, description?: string) => unknown;
      get?: (name: string) => unknown;
    };
    const connection = child?.connection;
    if (!connection?.fetch?.register || typeof child.effect !== 'function') return;
    child.effect(() => connection.fetch!.register!({
      path: ASK_PATH,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request: Request): Promise<Response> => {
        // GET：只读这一段答疑的历史，面板打开时用它把之前的问答铺出来（不建会话、不调模型）
        if (request.method === 'GET') {
          const url = new URL(request.url);
          const workspace = resolveWorkspace();
          if (!workspace) {
            return routeError(500, 'workspace-missing', '没找到学习工作区：~/.dsh/studymate-config.yaml 里没有 workspace。', { available: true });
          }
          const subject = String(url.searchParams.get('subject') || '').trim();
          const nodeId = String(url.searchParams.get('nodeId') || '').trim();
          if (subject === '') return routeError(400, 'subject-missing', '要带 subject（科目 slug）。', { available: true });
          const entries = readHistory(subjectPathOf(workspace, subject), nodeId);
          return Response.json({ available: true, ok: true, history: entries });
        }
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object') {
          return routeError(400, 'body-invalid', '请求体要是 JSON 对象：{ subject, nodeId, question, quote? }', { available: true });
        }
        const workspace = resolveWorkspace();
        if (!workspace) {
          return routeError(500, 'workspace-missing', '没找到学习工作区：~/.dsh/studymate-config.yaml 里没有 workspace。先跑一次 npx @yunmiao/studymate install。', { available: true });
        }
        try {
          const view = await answerQuestion({
            workspace,
            agentDefaultModel: (rootModel ?? child.get?.('agentDefaultModel')) as { currentSelection?: () => unknown } | undefined,
            llm: child.get?.('llm') as AskLlm | undefined,
          }, body as AskInput);
          const status = view.ok ? 200 : view.available === false ? 503 : 400;
          return Response.json(view, { status });
        } catch (error) {
          return routeError(500, 'ask-failed', messageOf(error), { available: true });
        }
      },
    }), 'studymate: 就地答疑路由');
  });
}
