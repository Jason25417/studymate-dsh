# tools/：流水线的两个可移植脚本

真正的流水线脚本是绑定具体科目目录的（账号轮换、任务文件都在本机）。这里给的是**去掉个人依赖后**的两件核心：

| 脚本 | 干什么 |
| --- | --- |
| `step.sh <课> <writer\|editor\|quizzer\|cont\|audit\|figs>` | 把一课的一步交给一次性的 DSH headless 会话；带目录锁防重复启动 |
| `run-lesson.sh <课>` | 写稿 → 编辑 → 出题 连着跑，任一步失败就停 |
| `validate-lesson.mjs <课件.md>` | 用 StudyMate 自己的 `parseLesson` 校验格式、题库锚点对账、配图存在性 |

## 怎么用

```sh
export SM_WORKSPACE=~/StudyMate      # 学习工作区
export SM_SUBJECT=stat3301           # 科目目录名
export SM_MODEL=gemini:gemini-4-carbon-high   # 写稿用哪个模型，交给 dsh 的 provider:model

./step.sh 0023-multifactor writer     # 写稿
./step.sh 0023-multifactor editor     # 编辑（建议换便宜模型：改 SM_MODEL）
node validate-lesson.mjs ~/StudyMate/.learning/subjects/stat3301/lessons/0023-multifactor.md
```

`DRY=1 ./step.sh …` 只打印会执行的命令，不真跑。

## 前置约定

- 任务文本在 `<工作区>/.learning/tools/rewrite/tasks/<课>.<步>.md`；
- 报告写 `<工作区>/.learning/tools/rewrite/log/<课>.<步>.report`；
- 同一课同一步不许并发（脚本用 `log/<课>.<步>.lock` 目录做互斥，中断后残留的空目录要手动删）；
- 每步一个全新上下文——这是流水线的核心，不要把多步塞进一个会话。

七步各做什么、每步的约束、过线标准，见 [`../docs/课件流水线.md`](../docs/课件流水线.md)。

## 我们本地版本多出来的部分（没有放进这个仓库）

- **账号轮换**：多个订阅账号按剩余额度分配，额度错误自动换下一个；
- **多入口**：同一课可以交给 Codex / Antigravity，用 `WRITER_SPEC` / `CONT_SPEC` / `AUDIT_SPEC` 切换；
- **批量调度**：`run-batch.sh` 按 3 课并行，`check.py` 做验收装课。

这些和帐号、目录强绑定，搬走意义不大；要看各自在流程里的位置，读上面那份文档。
