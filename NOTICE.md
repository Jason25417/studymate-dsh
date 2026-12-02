# 来源与署名

本仓库是 [StudyMate](https://github.com/Miaotofu01/Study-Mate) 的一个分支。

- **上游项目**：Study-Mate（StudyMate 学习系统）
- **上游作者**：Cattofu
- **上游仓库**：https://github.com/Miaotofu01/Study-Mate
- **上游 npm 包**：`@yunmiao/studymate`
- **本分支基线版本**：`@yunmiao/studymate@2.0.3`
- **上游许可**：MIT（完整文本见 `LICENSE`，版权声明为 `Copyright (c) 2026 Cattofu`）

## 本分支做了什么

- DSH 0.2.2 的兼容补丁（预设行、配置项改名）——见 `PATCH-NOTES.md`。
- 三个本地功能：可点的状态 chip（写回 `progress.yaml`）、课件导出 PDF、答疑页布局修复。
- 为了让 fork 不和上游 npm 包混淆，`package.json` 的名字改成 `studymate-dsh`，
  `cordis.patch.yml` 与 `preset/qa/agent.cordis.yml` 里的自引用同步改名。
- 移除上游仓库里与本分支无关的文档站图片（`docs/`）与变更历史（`CHANGELOG.md`），
  它们仍可在上游仓库查看。

## 未包含的内容

- 任何真实的学习数据、课程大纲、课件、笔记。
- 任何个人配置（工作区绝对路径、会话 id、账号信息）。

## 如果你要再分发

保留 `LICENSE` 与本 `NOTICE.md` 即可；MIT 不要求你必须公开修改，但要求保留版权声明。
