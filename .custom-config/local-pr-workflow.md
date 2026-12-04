# 本地配置与 PR 隔离（LOCAL-ONLY）

> 本目录 `.custom-config/**`、`AGENTS.md`、`.claude/**` 均属于本地配置，**任何时候都不进入上游 PR**——包括本规则文档和 PR 相关 skill 本身。不要以「共享流程」为由把这份规则上游化。

本仓库允许本地配置和功能改动共存在同一个开发分支。发 PR 时，先把功能改动整理成**一个提交**，再导出到一次性分支 `pr/<topic>`；本地开发分支保持不变。

**顺序是硬性的：先把修改合并到一个 commit，再新建 PR 分支。** PR 分支只承载一个功能提交；过程提交、本地配置提交、已合并提交都不进入。

## 路径规则

权威配置：`.custom-config/local-pr-policy.json`。

- **本地配置路径**（永不 PR）：
  - `.claude/**`
  - `AGENTS.md`
  - `.custom-config/**`
- **功能改动**：上述路径以外的仓库内容。

需要本地修改、但路径属于功能区的提交（例如 `CLAUDE.md`），在 commit message 末尾加 trailer：

```text
Local-Only: true
```

## 提交约定

- 功能改动与本地配置尽量拆成不同 commit；同一个 commit 混合两类改动时，导出只能按路径整文件过滤，无法按 hunk 拆分，容易误伤功能文件里的本地内容。
- 本地配置提交可以留在开发分支上；导出时会被整条过滤。
- 新建/重置 PR 分支前，必须把功能改动 squash 成一个 commit（`export --squash --title "<PR 标题>"`），保留一条有意义的提交信息；不要在 `pr/<topic>` 上保留多个过程提交。
- PR 合并后，把本地开发分支重置/变基到最新 `origin/main`，剔除已合并提交；不要用已合并的提交再次新建 PR 分支。

## 发 PR 流程

1. 本地开发、提交。
2. 同步整理：变基到最新 `origin/main`，剔除已合并提交；确认要发的功能改动能合成一个 commit。
3. 调 skill `push-pr-branch`：
   - 用 `--squash --title "<PR 标题>"` 导出，PR 分支只保留一个提交；
   - 默认范围 `origin/main..当前分支`，按 policy 过滤本地配置路径和 `Local-Only: true` 提交；
   - 生成/重置 `pr/<topic>`，校验无本地配置泄漏；
   - 用 `--force-with-lease` 推送到 `fork/pr/<topic>`。
4. 自检导出结果：
   - `git log --oneline origin/main..pr/<topic>` 应只有 1 个提交；
   - `git diff --name-only origin/main...pr/<topic>` 不应出现任何本地配置路径。
5. 调 skill `open-pull-request`：向上游 `main` 发起或更新 PR，支持用 `--commits` 指定提交范围。
6. PR 合并后回到步骤 2，先同步本地分支，再开始下一轮。

命令行入口（skill 内部使用）：

```bash
node .custom-config/script/pr-flow.mjs export --dry-run --squash --title "..."
node .custom-config/script/pr-flow.mjs export --squash --title "..."
node .custom-config/script/pr-flow.mjs open --title "..." --body "..."
```

## 红线

- 「本地配置与 PR 隔离规则」本身是本地配置，任何时候都不进 PR，也不随规则文档上游化。
- 必须先 squash 成一个 commit，再新建/重置 PR 分支；不要先建分支再往里补提交。
- 禁止直接向源仓库 remote（当前为 `origin`）push；只推 `fork`。
- 不要绕过导出脚本的泄漏校验。
- `pr/*` 是一次性产物，不要在上面继续开发；继续改本地开发分支后重新导出。
