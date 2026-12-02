/* ─────────────────────────────────────────────────────────────────────────
   StudyMate · 问答域 —— 把答疑会话挂成「课程模式」会话的 subagent

   为什么要这一层：答疑会话原来是普通会话，每开一条就进左侧列表（学生嫌乱）。宿主对
   「不进列表」只有一条可用判据——`sessionVisible` 里 `origin === 'subagent'` 直接返回
   false，搜索也走同一处。所以答疑会话必须**真的**是某条会话的子会话，不能只改个标记：
   `hasApiSessionSubagentOwner` 会把 origin=subagent 的会话交给 subagent 路由，普通
   prompt 投递会直接抛 `session/agent-busy`。

   三条硬条件（都在宿主的 subagents 服务里，查证于 0.2.2-rc.1）：
     · provider 要有 `prepareContinuable` —— `subagent-spawn-in-process` 有，
       所以子会话是可续写的，不是一次性任务；
     · provider 要声明 `agentPreset` 能力 —— 同上有，所以子会话照旧跑「答疑模式」；
     · 建子会话时要拿到**精确存活的父 agent**（`subagent creation requires the exact live
       parent agent`）。父会话冷着就得先 resume，这就是本文件的 `ensureAskParent`。

   父会话 id 存在 `~/.dsh/studymate-config.yaml` 的 `qaParentSession`（preset 在
   `qaParentPreset`，缺省 `learning`）。没配就完全不启用这条路——绝不让答疑面板因为
   一个没配好的开关而打不开。
   ───────────────────────────────────────────────────────────────────────── */

import { configFile, readConfigObject } from '../workspace.ts';

/** 子会话的 provider 名（`subagent-spawn-in-process` 的默认值）。 */
export const ASK_CHILD_PROVIDER = 'spawn';
/** 父会话缺省预设：创建它的那条会话按「课程模式」跑。 */
export const ASK_PARENT_PRESET = 'learning';

/** 读配置里那一格；没有/读不出来就是 null（不报错）。 */
export function readAskParentId(file = configFile()): string | null {
  const config = readConfigObject(file);
  const value = config?.qaParentSession;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** 父会话按哪条预设跑（缺省课程模式）。 */
export function readAskParentPreset(file = configFile()): string {
  const config = readConfigObject(file);
  const value = config?.qaParentPreset;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : ASK_PARENT_PRESET;
}

/** 宿主服务的**最小面**（本插件零依赖，所以按用到的成员描述形状）。 */
export interface AskParentAgents {
  get?: (id: string) => AskParentAgent | undefined;
  resume?: (options: unknown) => Promise<{ agent?: AskParentAgent }>;
}

export interface AskParentAgent {
  id?: string;
  session?: { header?: { agentPreset?: string } };
}

export interface AskParentSubagents {
  startActivation?: (spec: unknown) => Promise<{ childId?: string; messageId?: string }>;
  list?: () => readonly string[];
}

export interface AskParentPresets {
  resolve?: (id?: string) => Promise<{ id?: string }>;
  mount?: (ctx: unknown, id?: string) => Promise<unknown>;
  acquireScope?: (id?: string) => Promise<unknown>;
}

export interface AskParentDeps {
  agents?: AskParentAgents | null;
  subagents?: AskParentSubagents | null;
  agentPresets?: AskParentPresets | null;
  agentDefaultModel?: { currentSelection?: () => unknown } | null;
}

/** `{provider, model}`；取不到就是 null。 */
export function askModelOf(service?: { currentSelection?: () => unknown } | null): { provider: string; model: string } | null {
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

/** 还租来的预设 revision（与 `lib/ask/session.ts` 同一口径）。 */
async function releaseScope(scope: unknown): Promise<void> {
  if (!scope || typeof scope !== 'object') return;
  const disposable = scope as { [Symbol.asyncDispose]?: () => Promise<unknown>; dispose?: () => Promise<unknown> };
  try {
    if (typeof disposable[Symbol.asyncDispose] === 'function') await disposable[Symbol.asyncDispose]!.call(disposable);
    else if (typeof disposable.dispose === 'function') await disposable.dispose.call(disposable);
  } catch {
    /* 租约由宿主回收 */
  }
}

/**
 * 拿到**存活的**父 agent：已经在内存里就直接用，冷着就 resume 一次。
 *
 * resume 要两样东西：`agentOptions`（会话跑哪个 provider/model）与 `setup`（把预设挂到
 * 那条会话的 ctx 上）。拿不到其中任何一个都如实返回失败——宁可让面板报一句「母会话醒不
 * 过来」，也不要建出一条挂不上父的子会话。
 *
 * @param deps - agents / agentPresets / 默认模型
 * @param parentId - 父会话 id（配置里那一格）
 * @returns 父 agent，或带人能看懂的原因
 */
export async function ensureAskParent(
  deps: AskParentDeps,
  parentId: string,
  presetId: string,
  presetService?: AskParentPresets | null,
): Promise<{ ok: true; agent: AskParentAgent } | { ok: false; reason: string }> {
  const agents = deps.agents;
  if (!agents || typeof agents.get !== 'function') {
    return { ok: false, reason: '这个宿主没把会话服务交给插件（ctx.agents 不在），挂不上母会话' };
  }
  const live = agents.get(parentId);
  if (live !== undefined) return { ok: true, agent: live };

  const presets = presetService ?? deps.agentPresets;
  if (!presets || typeof presets.mount !== 'function') {
    return { ok: false, reason: '父会话冷着，而宿主没把预设注册表交给插件，无法把它拉起来' };
  }
  const model = askModelOf(deps.agentDefaultModel);
  if (model === null) {
    return { ok: false, reason: '父会话冷着，而宿主没给出可用的默认模型，无法把它拉起来' };
  }
  if (typeof agents.resume !== 'function') {
    return { ok: false, reason: '父会话冷着，而这个宿主没有 resume，无法把它拉起来' };
  }

  let scope: unknown = null;
  try {
    if (typeof presets.acquireScope === 'function') scope = await presets.acquireScope(presetId);
  } catch {
    scope = null;
  }
  const mountPreset = presets.mount.bind(presets);
  try {
    const resumed = await agents.resume({
      resumeSessionId: parentId,
      agentOptions: model,
      setup: async (agentCtx: unknown) => { await mountPreset(agentCtx, presetId); },
    });
    const agent = resumed?.agent ?? agents.get(parentId);
    if (agent === undefined) return { ok: false, reason: `母会话 ${parentId} 醒过来了但没拿到 agent` };
    return { ok: true, agent };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `拉起母会话失败：${message}` };
  } finally {
    await releaseScope(scope);
  }
}

/**
 * 建一条挂在父会话下的**可续写**子会话。
 *
 * 注意 `startActivation` 天然带一次首轮：它建完会话就把 `prompt` 投进去。所以这里的
 * `prompt` 不是「学生的问题」，而是那条会话的开场——面板打开时它自己会说出第一句。
 *
 * @returns 子会话 id，或带原因失败
 */
export async function createAskChild(
  deps: AskParentDeps,
  options: {
    parent: AskParentAgent;
    childId: string;
    cwd: string;
    presetId: string;
    prompt: string;
    agentOptions: { provider: string; model: string };
    label?: string;
    maxDepth?: number;
  },
): Promise<{ ok: true; childId: string } | { ok: false; reason: string }> {
  const subagents = deps.subagents;
  if (!subagents || typeof subagents.startActivation !== 'function') {
    return { ok: false, reason: '这个宿主没把 subagents 服务交给插件，建不出子会话' };
  }
  try {
    const receipt = await subagents.startActivation({
      provider: ASK_CHILD_PROVIDER,
      childId: options.childId,
      label: options.label ?? '答疑',
      request: {
        parent: options.parent,
        cwd: options.cwd,
        agentPreset: options.presetId,
        agentOptions: options.agentOptions,
        prompt: options.prompt,
        ...(options.maxDepth === undefined ? {} : { maxDepth: options.maxDepth }),
      },
    });
    const childId = typeof receipt?.childId === 'string' && receipt.childId !== '' ? receipt.childId : options.childId;
    return { ok: true, childId };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `建答疑子会话失败：${message}` };
  }
}
