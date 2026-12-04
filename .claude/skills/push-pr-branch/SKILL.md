---
name: push-pr-branch
description: 把本地开发分支的功能提交先合并成一个提交，再导出为干净 PR 分支并推送到 fork：自动剔除 .claude/**、AGENTS.md、.custom-config/** 等本地配置路径和带 Local-Only: true 的提交。当用户说“合并 PR 提交并推送到远程”“推送 PR 分支”“整理要 PR 的提交”时使用。
---

# 合并 PR 提交并推送到远程

本仓库允许「本地配置」和「功能改动」共存在同一个开发分支上。本 skill 负责在发 PR 前，先把功能改动**合并成一个提交**，再导出到一条一次性分支 `pr/<topic>`，本地开发分支保持不变。

**顺序硬性要求：先 squash 成一个 commit，再新建/重置 PR 分支。** 不要先建好 `pr/<topic>` 再往里补提交。

## 前置

- 工作区干净（本地改动已提交）。
- 已变基到最新 `origin/main`，并剔除已合并提交；已合并的提交不得再次进入 PR。
- remote：`origin` = 上游源仓库，`fork` = 自己的 fork（以 `.custom-config/local-pr-policy.json` 为准）。
- 本地配置路径由 policy 的 `localOnlyPaths` 定义；默认 `.claude/**`、`AGENTS.md`、`.custom-config/**`。这些路径（包括本 skill 与规则文档）**任何时候都不进 PR**。
- 需要排除但路径又不在列表里的提交，在其 message 末尾加 trailer：`Local-Only: true`。

## 步骤

1. 先 dry-run 看清范围（默认导出 `origin/main..当前分支` 的全部提交）：

   ```bash
   node .custom-config/script/pr-flow.mjs export --dry-run --squash --title "<PR 标题>"
   ```

   用户指定提交时加 `--commits <range>`，例如 `--commits HEAD~3..HEAD`、`--commits abc123..def456`，或逗号分隔的 commit hash。

2. 正式导出并推送（固定带 `--squash --title`）：

   ```bash
   node .custom-config/script/pr-flow.mjs export --squash --title "<PR 标题>" \
     [--source <branch>] [--commits <range>] [--branch pr/<topic>]
   ```

   脚本默认会保留每个源提交的粒度；本仓库规则要求**始终显式传 `--squash`**，让 PR 分支只保留一个提交。

3. 脚本会：
   - 从 `origin/main` 拉出/重置 `pr/<topic>`；
   - 按 `localOnlyPaths` 过滤每个提交的 diff，并跳过 `Local-Only` 提交；
   - 把保留的改动合并成一个提交（`--squash`）；
   - 校验 PR 分支不包含任何本地配置路径（失败即中止）；
   - 用 `--force-with-lease` 推送到 `fork/pr/<topic>`；
   - 把导出信息写入 `.git/local-pr/last-export.json`，供 skill `open-pull-request` 使用。

4. 自检导出结果：
   - `git log --oneline origin/main..pr/<topic>` 应只有 1 个提交；
   - `git diff --name-only origin/main...pr/<topic>` 不应出现本地配置路径。

5. 转述结果：PR 分支、提交、compare URL。下一步调用 `open-pull-request`。

## 红线

- 必须先 squash 成一个 commit，再新建/重置 PR 分支。
- 「本地配置与 PR 隔离规则」是本仓库的本地规则，任何时候都不进 PR，也不要上游化。
- 绝不向 `origin`（源仓库）push；只推 `fork`。
- 不要绕过脚本的泄漏校验；校验失败时先修 policy 或提交内容。
- `pr/*` 是一次性产物，不要在它上面继续开发；继续改本地开发分支后重新导出。
