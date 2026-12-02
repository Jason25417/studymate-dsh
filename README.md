# StudyMate for DeepSeek Harness（补丁分支）

把 [StudyMate](https://github.com/Miaotofu01/Study-Mate) 装进 DeepSeek Harness（DSH），得到一个**能自己排课、自己写课件、自己改状态**的学习面板。

这是 **fork**：上游是 Cattofu 的 MIT 项目 `@yunmiao/studymate`（2.0.3），本仓库在上游基础上打了 DSH 0.2.2 的兼容补丁与三个本地功能。上游协议、目录格式、设计文档都在上游仓库；这里只记录**差异**与**安装**。

> 上游仍在更新（npm 上已有 2.1.0）。本分支基线是 2.0.3，没有跟进 2.1.0。

## 装到 DSH

```sh
# 1) 把本仓库装成一个 bundle（把 Jason25417 换成仓库地址）
dsh plugin --profile desktop add github:Jason25417/studymate-dsh

# 2) 指定学习工作区（放课件的目录，自己新建一个空目录即可）
dsh plugin --profile desktop studymate install --workspace ~/StudyMate

# 3) 重启 DSH
```

装好后侧栏面板列表里会多一个「学习」图标。点进去是阅读端：主页、科目页、课件页三层。

想先看效果，把 `demo/StudyMate` 复制出来当工作区：

```sh
cp -R demo/StudyMate ~/StudyMate-demo
dsh plugin --profile desktop studymate install --workspace ~/StudyMate-demo
```

`demo/StudyMate` 是**虚构的示例数据**（一个「简单线性回归」科目、两个节点、两条进度），只为了让阅读端一打开就有东西看。真正的课程内容由学习模式里的 agent 按上游的建课流程生成。

## 相比上游改了什么

全部在 [`PATCH-NOTES.md`](PATCH-NOTES.md)，摘要：

| 改动 | 为什么 |
| --- | --- |
| 删掉 `tool-subagent-list-agents` 那一行 | DSH 0.2.2 把 `list_agents` 并进主入口，单列这行会让整条预设挂载失败，「学习模式」直接消失 |
| `modelSelectionSettings` → `modelSelection` | 0.2.2 改名；旧名被静默忽略，子 agent 的模型选择参数会消失 |
| 新增 `lib/progress-write.ts` + `POST /api/studymate/tier` | 阅读端的**状态 chip 可以点着改**（未开始 → 学习中 → 已学完），只改 `progress.yaml` 里那一行，不重写整份 YAML |
| 新增「导出 PDF」按钮 | 课件页顶部右端，克隆正文 → 系统打印 → 存为 PDF；文件名自动是「科目 · 第 N 课 · 标题」 |
| 答疑页撑满高度并接手滚动 | 原来宿主会话正文被压成 240px 一条，面板下半截滚不动 |
| 课件页顶栏在窄画布下单独占一行 | 小节一多会把顶栏折成三四行、压掉正文 |

## 数据与隐私

- **本仓库不含任何真实学习数据**。`demo/` 里的科目、节点、进度都是编的。
- 插件只读写你指定的那个工作区（`<workspace>/.learning/`），不发网络请求，不收集任何东西。
- 你的学习记录就是本地几个 YAML / Markdown 文件，可以用 git 自己管起来（本仓库的 `.gitignore` 就是这么建议的，见下）。

## 许可

MIT。上游版权归 Cattofu（见 [`LICENSE`](LICENSE)），本仓库的补丁部分同样以 MIT 发布。详见 [`NOTICE.md`](NOTICE.md)。
