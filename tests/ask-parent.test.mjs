/**
 * 答疑会话挂到「课程模式」母会话下：配置读取 + 拉起父会话 + 建可续写子会话。
 *
 * 这一层的价值全在**失败要如实**：母会话冷着、服务没挂、模型没选，都要能说出是哪一项，
 * 而不是静默退回一条普通会话（那就白改了——又会在侧栏里堆一条）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ASK_CHILD_PROVIDER, ASK_PARENT_PRESET,
  askModelOf, createAskChild, ensureAskParent, readAskParentId, readAskParentPreset,
} from '../lib/ask/parent.ts';

function writeConfig(text) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sm-askparent-')), 'studymate-config.yaml');
  fs.writeFileSync(file, text);
  return file;
}

test('配置：读得到 qaParentSession / qaParentPreset，缺了给默认值', () => {
  const file = writeConfig('workspace: "/Users/x/StudyMate"\nqaParentSession: "session-abc"\n');
  assert.equal(readAskParentId(file), 'session-abc');
  assert.equal(readAskParentPreset(file), ASK_PARENT_PRESET);

  const withPreset = writeConfig('qaParentSession: session-abc\nqaParentPreset: learning\n');
  assert.equal(readAskParentPreset(withPreset), 'learning');

  assert.equal(readAskParentId(writeConfig('workspace: "/x"\n')), null, '没配就是 null，不报错');
  assert.equal(readAskParentId(writeConfig('qaParentSession: "   "\n')), null, '空白算没配');
  assert.equal(readAskParentId(path.join(os.tmpdir(), 'no-such-config.yaml')), null);
});

test('askModelOf：只认齐了 provider+model 的选择', () => {
  assert.deepEqual(askModelOf({ currentSelection: () => ({ provider: 'deepseek', model: 'v4' }) }), { provider: 'deepseek', model: 'v4' });
  assert.equal(askModelOf({ currentSelection: () => ({ provider: 'deepseek' }) }), null);
  assert.equal(askModelOf({ currentSelection: () => { throw new Error('boom'); } }), null);
  assert.equal(askModelOf(null), null);
});

test('ensureAskParent：父会话已活着就直接用，不 resume', async () => {
  let resumed = 0;
  const parent = { id: 'p1' };
  const result = await ensureAskParent({
    agents: { get: () => parent, resume: async () => { resumed += 1; return { agent: parent }; } },
  }, 'p1', 'learning');
  assert.equal(result.ok, true);
  assert.equal(resumed, 0);
});

test('ensureAskParent：父会话冷着 → resume 一次，并把预设挂进 setup', async () => {
  const calls = [];
  const parent = { id: 'p1' };
  const result = await ensureAskParent({
    agents: {
      get: () => undefined,
      resume: async (options) => {
        calls.push(options);
        await options.setup({});
        return { agent: parent };
      },
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'v4' }) },
  }, 'p1', 'learning', { mount: async () => { calls.push('mount'); } });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], 'mount', 'setup 里必须挂上预设，否则会话没有工具面');
  assert.equal(calls[0].resumeSessionId, 'p1');
});

test('ensureAskParent：缺模型 / 缺 resume 都如实报原因，不假装成功', async () => {
  const noModel = await ensureAskParent({ agents: { get: () => undefined } }, 'p1', 'learning', { mount: async () => {} });
  assert.equal(noModel.ok, false);
  assert.match(noModel.reason, /默认模型/);

  const noResume = await ensureAskParent({
    agents: { get: () => undefined },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'v4' }) },
  }, 'p1', 'learning', { mount: async () => {} });
  assert.equal(noResume.ok, false);
  assert.match(noResume.reason, /resume/);

  const noAgents = await ensureAskParent({}, 'p1', 'learning');
  assert.equal(noAgents.ok, false);
});

test('createAskChild：走 spawn provider，带上父、预设、模型与开场', async () => {
  let captured = null;
  const result = await createAskChild({
    subagents: { startActivation: async (spec) => { captured = spec; return { childId: spec.childId }; } },
  }, {
    parent: { id: 'p1' },
    childId: 'child-1',
    cwd: '/tmp/StudyMate',
    presetId: 'qa',
    prompt: '就位',
    agentOptions: { provider: 'deepseek', model: 'v4' },
  });
  assert.equal(result.ok, true);
  assert.equal(result.childId, 'child-1');
  assert.equal(captured.provider, ASK_CHILD_PROVIDER);
  assert.equal(captured.childId, 'child-1');
  assert.equal(captured.request.parent.id, 'p1');
  assert.equal(captured.request.agentPreset, 'qa', '子会话要跑答疑模式，不是继承母会话的预设');
  assert.equal(captured.request.agentOptions.model, 'v4');
  assert.equal(captured.request.prompt, '就位');
});

test('createAskChild：没服务 / 抛错都回原因', async () => {
  const missing = await createAskChild({}, {
    parent: {}, childId: 'c', cwd: '/tmp', presetId: 'qa', prompt: '', agentOptions: { provider: 'p', model: 'm' },
  });
  assert.equal(missing.ok, false);

  const boom = await createAskChild({
    subagents: { startActivation: async () => { throw new Error('parent agent is not live'); } },
  }, {
    parent: {}, childId: 'c', cwd: '/tmp', presetId: 'qa', prompt: '', agentOptions: { provider: 'p', model: 'm' },
  });
  assert.equal(boom.ok, false);
  assert.match(boom.reason, /not live/);
});
