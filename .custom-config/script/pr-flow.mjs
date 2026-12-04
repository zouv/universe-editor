#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *
 *  Local-only PR helper. Excluded from upstream PRs by `.custom-config/local-pr-policy.json`
 *  (`.custom-config/**`). Two commands:
 *
 *    export  取本地分支的提交，过滤本地配置路径 / `Local-Only` 提交，
 *            生成一条干净的 PR 分支并推送到 fork（本地开发分支不变）。
 *    open    为刚导出的分支创建或更新上游 Pull Request。
 *
 *  Usage:
 *    node .custom-config/script/pr-flow.mjs export [--source <branch>] [--commits <range>]
 *      [--branch pr/<topic>] [--squash --title "..."] [--dry-run] [--no-push] [--stay]
 *    node .custom-config/script/pr-flow.mjs open [--branch pr/<topic>] [--commits <range>]
 *      [--title "..."] [--body "..."] [--draft] [--dry-run]
 *--------------------------------------------------------------------------------------------*/

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const POLICY_PATH = join(REPO_ROOT, '.custom-config', 'local-pr-policy.json')

const DEFAULT_POLICY = {
  upstreamRemote: 'origin',
  forkRemote: 'fork',
  baseBranch: 'main',
  localOnlyPaths: ['.claude/**', 'AGENTS.md', '.custom-config/**'],
  localOnlyTrailer: 'Local-Only',
}

function info(message) {
  console.log(`[pr-flow] ${message}`)
}

function die(message, code = 1) {
  console.error(`[pr-flow] ${message}`)
  process.exit(code)
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: REPO_ROOT, encoding: 'utf8', ...options })
  if (result.error) die(`${command} failed: ${result.error.message}`)
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim()
    die(`\`${command} ${args.join(' ')}\` failed${detail ? `:\n${detail}` : ''}`)
  }
  return (result.stdout ?? '').trim()
}

function git(...args) {
  return run('git', args)
}

function gitBuffer(args) {
  const result = spawnSync('git', args, { cwd: REPO_ROOT, maxBuffer: 256 * 1024 * 1024 })
  if (result.error) die(`git failed: ${result.error.message}`)
  if (result.status !== 0) {
    const detail = (result.stderr ?? Buffer.alloc(0)).toString('utf8').trim()
    die(`\`git ${args.join(' ')}\` failed${detail ? `:\n${detail}` : ''}`)
  }
  return result.stdout ?? Buffer.alloc(0)
}

function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      args._.push(arg)
      continue
    }
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) {
      args[key] = true
    } else {
      args[key] = next
      i++
    }
  }
  return args
}

function loadPolicy() {
  if (!existsSync(POLICY_PATH)) return { ...DEFAULT_POLICY }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(POLICY_PATH, 'utf8'))
  } catch (error) {
    die(`无法解析 ${POLICY_PATH}: ${error.message}`)
  }
  const policy = { ...DEFAULT_POLICY, ...parsed }
  if (!Array.isArray(policy.localOnlyPaths)) die('localOnlyPaths 必须是数组')
  return policy
}

function currentBranch() {
  return git('rev-parse', '--abbrev-ref', 'HEAD')
}

function ensureClean() {
  const dirty = git('status', '--porcelain')
  if (dirty) die(`工作区不干净，请先提交或 stash：\n${dirty}`)
}

function branchExists(branch) {
  return (
    spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], {
      cwd: REPO_ROOT,
    }).status === 0
  )
}

function short(commit) {
  return commit.slice(0, 7)
}

function subject(commit) {
  return git('log', '-1', '--format=%s', commit)
}

function isMerge(commit) {
  return git('rev-list', '--parents', '-n', '1', commit).trim().split(/\s+/).length > 2
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isLocalOnlyCommit(commit, policy) {
  const message = git('log', '-1', '--format=%B', commit)
  const trailer = escapeRegExp(policy.localOnlyTrailer)
  return new RegExp(`^${trailer}:\\s*(true|yes|1)\\s*$`, 'im').test(message)
}

function resolveCommits(spec, base, source) {
  const range = spec || `${base}..${source}`
  if (range.includes('..')) {
    const output = git('rev-list', '--reverse', '--no-merges', range)
    return output ? output.split(/\r?\n/).filter(Boolean) : []
  }
  return range
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((ref) => git('rev-parse', ref))
}

function excludePathspecs(policy) {
  return policy.localOnlyPaths.map((pattern) => `:(exclude,glob)${pattern}`)
}

function localPathspecs(policy) {
  return policy.localOnlyPaths.map((pattern) => `:(glob)${pattern}`)
}

function commitPatch(commit, policy) {
  return gitBuffer([
    'diff-tree',
    '--no-commit-id',
    '--patch',
    '--binary',
    '-r',
    '--root',
    commit,
    '--',
    '.',
    ...excludePathspecs(policy),
  ])
}

function applyPatch(patch) {
  return spawnSync('git', ['apply', '--index', '--binary', '-'], {
    cwd: REPO_ROOT,
    input: patch,
  })
}

function defaultPrBranch(source) {
  const name = source.split('/').filter(Boolean).pop() || source
  return `pr/${name}`
}

function parseGitHubRemote(url) {
  const match = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url.trim())
  if (!match) return null
  return { owner: match[1], repo: match[2] }
}

function statePath() {
  return join(git('rev-parse', '--absolute-git-dir'), 'local-pr', 'last-export.json')
}

function readState() {
  const path = statePath()
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function writeState(state) {
  const path = statePath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

function restoreBranch(original, stay) {
  if (stay) return
  if (currentBranch() !== original) git('switch', original)
}

function deleteBranchIfNew(branch, existed) {
  if (existed) return
  if (currentBranch() === branch) return
  if (branchExists(branch)) git('branch', '-D', branch)
}

function compareUrl(policy, branch) {
  try {
    const upstream = parseGitHubRemote(git('remote', 'get-url', policy.upstreamRemote))
    const fork = parseGitHubRemote(git('remote', 'get-url', policy.forkRemote))
    if (!upstream || !fork) return null
    return (
      `https://github.com/${upstream.owner}/${upstream.repo}/compare/` +
      `${policy.baseBranch}...${fork.owner}:${branch}?expand=1`
    )
  } catch {
    return null
  }
}

function exportCommits(options) {
  const policy = options.policy ?? loadPolicy()
  const dryRun = Boolean(options.dryRun)
  const stay = Boolean(options.stay)
  const push = options.push !== false
  const original = currentBranch()
  const source = options.source || original
  const prBranch = options.branch || defaultPrBranch(source)
  const base = options.base || `${policy.upstreamRemote}/${policy.baseBranch}`

  if (source === prBranch) die('source 与 PR 分支不能相同')
  if (!dryRun) ensureClean()

  git('fetch', '--prune', policy.upstreamRemote)
  git('rev-parse', '--verify', `${base}^{commit}`)

  const commits = resolveCommits(options.commits, base, source)
  if (commits.length === 0) die(`没有找到提交：${options.commits || `${base}..${source}`}`)

  const selected = []
  const skipped = []
  for (const commit of commits) {
    if (isMerge(commit)) {
      die(`不支持 merge commit ${short(commit)}（${subject(commit)}），请先线性化分支`)
    }
    if (isLocalOnlyCommit(commit, policy)) skipped.push(commit)
    else selected.push(commit)
  }

  if (dryRun) {
    info(`来源分支: ${source}`)
    info(`基线: ${base}`)
    info(`PR 分支: ${prBranch}`)
    info(`本地配置路径: ${policy.localOnlyPaths.join(', ')}`)
    if (skipped.length > 0) {
      info(`按 ${policy.localOnlyTrailer} 标记跳过 ${skipped.length} 个提交:`)
      for (const commit of skipped) info(`  - ${short(commit)} ${subject(commit)}`)
    }
    const exportable = []
    const empty = []
    for (const commit of selected) {
      if (commitPatch(commit, policy).length === 0) empty.push(commit)
      else exportable.push(commit)
    }
    if (empty.length > 0) {
      info(`过滤后无改动 ${empty.length} 个提交:`)
      for (const commit of empty) info(`  - ${short(commit)} ${subject(commit)}`)
    }
    info(`将导出 ${exportable.length} 个提交:`)
    for (const commit of exportable) info(`  - ${short(commit)} ${subject(commit)}`)
    return null
  }

  const existed = branchExists(prBranch)
  git('switch', '-C', prBranch, base)

  const exported = []
  try {
    for (const commit of selected) {
      const patch = commitPatch(commit, policy)
      if (patch.length === 0) {
        info(`跳过 ${short(commit)}（过滤后无改动）`)
        continue
      }
      const applied = applyPatch(patch)
      if (applied.status !== 0) {
        const detail = (applied.stderr ?? Buffer.alloc(0)).toString('utf8').trim()
        restoreBranch(original, stay)
        deleteBranchIfNew(prBranch, existed)
        die(`应用 ${short(commit)}（${subject(commit)}）失败，请先解决冲突：\n${detail}`, 2)
      }
      exported.push(commit)
      if (!options.squash) git('commit', '-C', commit)
    }

    if (options.squash) {
      if (!git('diff', '--cached', '--name-only')) {
        restoreBranch(original, stay)
        deleteBranchIfNew(prBranch, existed)
        die('过滤后没有可导出的改动')
      }
      const title = options.title || subject(exported[exported.length - 1])
      const body = options.body || exported.map((c) => `- ${subject(c)}`).join('\n')
      git('commit', '-m', title, '-m', body)
    }

    if (exported.length === 0) {
      restoreBranch(original, stay)
      deleteBranchIfNew(prBranch, existed)
      die('过滤后没有可导出的改动')
    }

    const leaked = git(
      'diff',
      '--name-only',
      `${base}...${prBranch}`,
      '--',
      ...localPathspecs(policy),
    )
    if (leaked) {
      restoreBranch(original, stay)
      deleteBranchIfNew(prBranch, existed)
      die(`PR 分支仍包含本地配置路径，已中止：\n${leaked}`)
    }

    if (push) {
      git(
        'push',
        '--force-with-lease',
        '--set-upstream',
        policy.forkRemote,
        `${prBranch}:${prBranch}`,
      )
    }

    const state = {
      sourceBranch: source,
      prBranch,
      base,
      upstreamRemote: policy.upstreamRemote,
      forkRemote: policy.forkRemote,
      baseBranch: policy.baseBranch,
      commits: exported.map((commit) => ({
        source: commit,
        subject: subject(commit),
      })),
      pushed: push,
      exportedAt: new Date().toISOString(),
      compareUrl: compareUrl(policy, prBranch),
    }
    writeState(state)

    restoreBranch(original, stay)

    info(`已导出 ${exported.length} 个提交到 ${prBranch}`)
    for (const commit of exported) info(`  - ${short(commit)} ${subject(commit)}`)
    if (skipped.length > 0) info(`跳过 ${skipped.length} 个本地配置提交`)
    if (push) info(`已推送到 ${policy.forkRemote}/${prBranch}`)
    if (state.compareUrl) info(`PR 预览: ${state.compareUrl}`)
    info('下一步：调用 open-pull-request skill 发起 PR')
    return state
  } catch (error) {
    restoreBranch(original, stay)
    deleteBranchIfNew(prBranch, existed)
    throw error
  }
}

function defaultPrBody(subjects) {
  return [
    '## 变更',
    ...subjects.map((line) => `- ${line}`),
    '',
    '## 验证',
    '- [ ] `pnpm check`',
  ].join('\n')
}

function openPullRequest(options) {
  const policy = options.policy ?? loadPolicy()
  const state = readState()
  const source = options.source || state?.sourceBranch || currentBranch()
  const prBranch = options.branch || state?.prBranch || defaultPrBranch(source)
  const dryRun = Boolean(options.dryRun)

  if (options.commits) {
    exportCommits({
      policy,
      source,
      commits: options.commits,
      branch: prBranch,
      squash: options.squash,
      title: options.title,
      body: options.body,
      dryRun,
      push: true,
    })
  }

  if (!dryRun && !branchExists(prBranch)) {
    die(`本地不存在分支 ${prBranch}，请先运行 export`)
  }
  if (!dryRun) {
    const remoteHead = git('ls-remote', '--heads', policy.forkRemote, `refs/heads/${prBranch}`)
    if (!remoteHead) die(`${prBranch} 尚未推送到 ${policy.forkRemote}，请先运行 export`)
  }

  const upstream = parseGitHubRemote(git('remote', 'get-url', policy.upstreamRemote))
  const fork = parseGitHubRemote(git('remote', 'get-url', policy.forkRemote))
  if (!upstream || !fork) die('无法从 remote URL 解析 GitHub 仓库')
  const repo = `${upstream.owner}/${upstream.repo}`
  const head = `${fork.owner}:${prBranch}`

  const base = options.base || `${policy.upstreamRemote}/${policy.baseBranch}`
  const subjects = git('log', '--reverse', '--format=%s', `${base}..${prBranch}`)
    .split(/\r?\n/)
    .filter(Boolean)
  if (subjects.length === 0) die(`${prBranch} 相对 ${base} 没有提交`)

  const title = options.title || subjects[subjects.length - 1]
  const body = options.body || defaultPrBody(subjects)

  const existing = JSON.parse(
    run('gh', [
      'pr',
      'list',
      '--repo',
      repo,
      '--head',
      head,
      '--state',
      'open',
      '--json',
      'number,url,title',
    ]) || '[]',
  )

  if (dryRun) {
    info(`仓库: ${repo}`)
    info(`base: ${policy.baseBranch}  head: ${head}`)
    info(`标题: ${title}`)
    if (existing.length > 0) info(`将更新已有 PR #${existing[0].number}: ${existing[0].url}`)
    else info('将创建新的 Pull Request')
    return null
  }

  if (existing.length > 0) {
    const pr = existing[0]
    if (options.title || options.body) {
      const editArgs = ['pr', 'edit', String(pr.number), '--repo', repo]
      if (options.title) editArgs.push('--title', options.title)
      if (options.body) editArgs.push('--body', options.body)
      run('gh', editArgs)
    }
    info(`已有 PR #${pr.number}: ${pr.url}`)
    return pr.url
  }

  const createArgs = [
    'pr',
    'create',
    '--repo',
    repo,
    '--base',
    policy.baseBranch,
    '--head',
    head,
    '--title',
    title,
    '--body',
    body,
  ]
  if (options.draft) createArgs.push('--draft')
  const url = run('gh', createArgs)
  info(`已创建 PR: ${url}`)
  return url
}

function usage() {
  console.error(
    [
      '用法:',
      '  node .custom-config/script/pr-flow.mjs export [--source <branch>] [--commits <range>]',
      '    [--branch pr/<topic>] [--squash --title "..."] [--dry-run] [--no-push] [--stay]',
      '  node .custom-config/script/pr-flow.mjs open [--branch pr/<topic>] [--commits <range>]',
      '    [--title "..."] [--body "..."] [--draft] [--dry-run]',
    ].join('\n'),
  )
  process.exit(2)
}

const [command, ...rest] = process.argv.slice(2)
const args = parseArgs(rest)

if (command === 'export') {
  exportCommits({
    source: args.source,
    commits: args.commits,
    branch: args.branch,
    squash: Boolean(args.squash),
    title: args.title,
    body: args.body,
    dryRun: Boolean(args['dry-run']),
    push: !args['no-push'],
    stay: Boolean(args.stay),
  })
} else if (command === 'open') {
  openPullRequest({
    source: args.source,
    commits: args.commits,
    branch: args.branch,
    squash: Boolean(args.squash),
    title: args.title,
    body: args.body,
    base: args.base,
    draft: Boolean(args.draft),
    dryRun: Boolean(args['dry-run']),
  })
} else {
  usage()
}
