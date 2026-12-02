# studymate-local — DSH 0.2.2-rc.1 兼容补丁

`@yunmiao/studymate@2.0.3` 的工作区副本。改动分两类：①预设配置（`preset/learning/agent.cordis.yml`）；
②本地功能补丁（见下面第 3 条，新增 `lib/progress-write.ts` 与配套路由/客户端的改动）。
**除这两类以外**的文件与 npm 原包逐字节一致。

## 改了什么

1. **删除 `tool-subagent-list-agents` 行**（原第 203 行附近）。
   0.2.2 把 `list_agents` 并进 `@deepseek-ai/dsh-tool-subagent-control` 主入口，同时删除了
   `./list-agents` 子路径导出（exports 里没有它，`lib/types/list-agents.js` 也不存在）。
   单列这一行会让整条预设挂载失败：`tool-subagent-list-agents
   (@deepseek-ai/dsh-tool-subagent-control/list-agents): never started`，
   模式菜单把 broken 预设过滤掉，于是「学习模式」消失。
   工具面没有损失：send_message / interrupt_agent / list_agents 都由主入口注册。

2. **`modelSelectionSettings: true` → `modelSelection: true`**。
   0.2.2 的 `@deepseek-ai/dsh-tool-subagent` Config 把这一项改名；旧名不被识别，
   会被静默忽略（子 agent 的模型选择参数消失）。改名恢复原意。

3. **新增：卡片状态可以自己点着改**（本地功能，上游没有）。
   - 新增 `lib/progress-write.ts`：`setNodeTier()` 只改 `subjects/<slug>/progress.yaml`
     里对应节点块的 `status:` 那一行（+ 刷新已有的 `updated_at`），节点块不存在就追加两条。
     **不重写整份 YAML**——仓库里只有解析器没有发射器，重排会丢注释与顺序，而这份文件的
     注释里写着证据来源（「学生自述已学完」）。写盘走 tmp + rename。
   - `bin/dsh-plugin.ts` 挂 `POST /api/studymate/tier`（`{ subject, node, tier }`，三档值域，
     节点必须存在于 curriculum.yaml，否则 404）。
   - `lib/client.js` 新增 `TierChip`：原来只读的 `span.smb-chip--<tier>` 换成
     `span role="button"`，点一下循环 未开始 → 学习中 → 已学完 → 未开始。
     用 span 而不是 button，是因为主卡「接着上次」整张卡本身是 `<button>`，
     嵌套 `<button>` 是非法 HTML。写成功后不做本地改写：progress.yaml 属于文件监听域，
     Host 推一条变更、阅读端照原路静默重读。
   - 测试：`tests/progress-write.test.mjs`（7 项，含真实数据形状的逐字节保留）与
     `tests/client-tier-chip.test.mjs`（4 项，源码级结构断言）。

4. **新增：课程图可以按「列表 / 依赖图」两种方式看**（本地功能，上游只有按层平铺）。
   - 课程本来就是一张无环有向图（依赖判据是 `curriculum.yaml` 的 `prerequisites`，
     payload 里每个节点都带 `prerequisites` 与按最长前置链算出的 `level`），
     所以这一条**只改客户端**，数据契约没动。
   - `lib/client.js`：科目页的路线图上方加了一个切换。**列表**＝按课件编号一栏一个（默认）；
     **依赖图**＝横轴是层、纵轴是层内编号序，箭头从前置课指向后继课，悬停某个节点时
     无关的连线与卡片淡出。选择记在 localStorage（`dsh-studymate.roadmap-mode`）。
   - 布局是纯函数 `layoutDag()`（在 `/* layout-dag:begin|end */` 之间，不碰 DOM），
     按层分列、层内按编号排序、按 `prerequisites` 连边，未知 id 直接丢弃不画悬空箭头。
   - 视觉隐藏的 `<table>` 兜底（读屏用）保留，两种视图共用。
   - 测试：`tests/roadmap-modes.test.mjs`（6 项，含布局坐标、边提取、编号序、接线与默认值）。

5. **答疑会话改挂「课程模式」母会话（subagent）**（本地功能）。
   - 动机：答疑会话每开一条就进左侧列表。宿主对「不进列表」只有一条判据——
     `sessionVisible` 里 `origin === 'subagent'` 直接 false，搜索也走同一处。而只改标记不行：
     `hasApiSessionSubagentOwner` 会把 origin=subagent 的会话交给 subagent 路由，
     普通 prompt 投递直接抛 `session/agent-busy`。所以必须是**真的**子会话。
   - 新增 `lib/ask/parent.ts`：配置读取（`qaParentSession` / `qaParentPreset`）、
     拉起父会话（冷着就 `agents.resume` + mount 预设）、建可续写子会话
     （`subagents.startActivation`，provider `spawn`，子会话保留 `agentPreset: qa`）。
   - `lib/ask/session.ts` 里加一条可选分支：配了母会话就走子会话，任何一步拿不到能力就
     **退回普通会话**并把原因写进回执的 `parentError`（不静默降级）。
   - 前提：建子会话时宿主要求「精确存活的父 agent」，所以母会话冷着时会自动 resume 一次；
     父会话被删或归档，它下面的答疑会话一起失效。
   - 测试：`tests/ask-parent.test.mjs` 7 项（配置、模型判据、resume、spawn 参数、失败原因）。

## 没有改什么（重要）

- **没有展平 3 个 `cordis:group` + `isolate`**（planning / compaction / delegation）。
  那 4 个服务（planMode、compaction、toolResultPruner、workflowEngine）必须待在 isolate realm；
  展平后挂载审计会报
  `Preset services require isolate realms: compaction, planMode, toolResultPruner, workflowEngine`。
  已在隔离 host 实测（`/tmp/sm-flat2` 对照实验）。
- `./list-agents` 那行删除后，`isolate: {workflowEngine: true}` 仍需保留，因为
  workflow-ptc 在该 group 内提供 workflowEngine。

## 回滚

```bash
cp ~/.dsh/backups/pre-studymate-local-20261105-1259/package.json ~/.dsh/profiles/desktop/package.json
rm ~/.dsh/profiles/desktop/node_modules/@yunmiao/studymate
cp -a ~/.dsh/backups/pre-studymate-local-20261105-1259/node_modules-@yunmiao/studymate \
      ~/.dsh/profiles/desktop/node_modules/@yunmiao/studymate
# 完全退出并重开 DSH Desktop
```

## 上游修复

给 `Miaotofu01/Study-Mate` 提 issue：把第 1 条与 0.2.2 的 exports 变化报给作者。
issue 草稿见 `dsh-plugin-market-submission/` 同级的工作区文件（本任务输出）。

6. **「无课件」改成黄字**（本地样式，2026-11-18）。
   - `lib/client.js`：侧栏树的 `.smb-node__none` 颜色从 `--smb-text-4` 换成 `--smb-learning`（宿主的警示黄，亮暗主题都跟）；
     依赖图节点与路线图卡脚注里的「无课件」加 `smb-nolesson` 类，同一个颜色。「有课件」保持灰。
   - 判据没动：仍是 `lesson_md` 为空（`lessons/` 里没有这个节点的课件文件）。配套的数据侧约定：
     没写正文的站位稿不放进 `lessons/`，放 `subjects/<科目>/站位稿/`。
   - 无课件的节点没有文件名前缀可取编号：`fillPlannedNumbers()` 在数据进 state 之前按大纲位次补一个计划编号
     （只补空的），否则它们在「列表」里会排到最前面、编号显示成「—」。只改了客户端，Host 的 payload 没动。
   - 改前备份：`lib/client.js.before-nolesson-yellow`。

## 2026-11-30 课件可读性与导出 PDF 排版（本地，`lib/client.js`；改前快照 `lib/client.js.bak-1130-readability`）

- 顶栏的小节跳转改成单独一行、不折行、横向滚动，两端渐隐；读到哪一节，那一节的按钮自动滚进视野。原来二三十个小节会把顶栏折成三四行。
- 第 0 节（第一个二级标题前的引言）不再画一个和课名重复的 h2，跳转里叫「开头」。
- 正文行高 1.65 → 1.8，段距改按字号（.95em）；从第二节起每节标题上方一条细线。
- 打印样式重写：在 `#smb-print-root` 上把颜色 token 定成固定亮色（暗色主题下导出也是白纸），保留目标框、表头、代码块、提示框、练习框的底色与边线；页脚页码「n / 总页数」；公式、表格行、代码、配图、提示框不跨页切开；配图限宽 11cm；「相关课件」的站内链接导出成文字。
- 字体仍是无衬线：试过宋体 + Times，Times 缺 C₁、10ᵐ 这类 Unicode 上下标字形，宋体粗体也看不出来。
- `__test` 多导出 `parseLesson`、`Blocks`，供离线渲染核对用。
