---
name: open-pull-request
description: 为刚导出的 PR 分支创建或更新上游 Pull Request，支持用 --commits 指定要纳入的提交范围。当用户说“发起 PR”“创建 Pull Request”“把刚才合并好的提交发 PR”“更新 PR”时使用。
---

# 发起 Pull Request

前置：先调用 `push-pr-branch`（或本 skill 带 `--commits` 自动重新导出），确保功能改动已 squash 成一个提交，且 `pr/<topic>` 已推送到 `fork`。

## 默认流程

1. 读取上次导出状态：`.git/local-pr/last-export.json` 提供 `prBranch`、`sourceBranch`、`base`。
2. 生成标题/正文（用户没指定时）：

   ```bash
   git log --reverse --format=%s origin/main..pr/<topic>
   ```

   - 标题：用该提交的 subject，遵循 [提交信息规范](../../../docs/development/git-commit-msg-rule.md)。
   - 正文：变更摘要 + 验证项（至少 `pnpm check`）。
   - 如果范围里出现多个提交，说明违反「先 squash 再建 PR 分支」的规则；先重跑 `export --squash`，不要直接发 PR。

3. 创建或更新：

   ```bash
   node .custom-config/script/pr-flow.mjs open \
     [--branch pr/<topic>] [--commits <range>] \
     --title "<title>" --body "<body>" [--draft]
   ```

4. 汇报 PR URL；已有 PR 时脚本会更新而不是重复创建。

## 用户指定提交时

`--commits` 支持 `HEAD~3..HEAD`、`abc..def` 或逗号分隔的 commit hash：

```bash
node .custom-config/script/pr-flow.mjs open --commits <range> --squash --title "..." --body "..."
```

脚本会先按同样的规则重新导出并推送 PR 分支，再创建/更新 PR。

## 红线

- 只对上游 `main` 发起 PR；head 固定为 `forkOwner:pr/<topic>`。
- PR 分支必须只有一个提交；先 squash 再发 PR。
- 不直接向源仓库 push。
- 不把 `.claude/**`、`AGENTS.md`、`.custom-config/**` 等本地配置带进 PR；脚本会自动校验。
