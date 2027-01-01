import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GitWorktreeError,
  createGitWorktree,
  getGitRepoInfo,
  getGitStatusSummary,
  listGitWorktrees,
  removeGitWorktree
} from '../src/bridge/git-worktree.js'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

describe('git-worktree 原生安全 RPC (REQ-20270101 AC4)', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('端到端支持仓库识别、创建 Worktree、分支占用拦截、脏改动拦截与强制安全清理', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webmcp-git-wt-'))
    dirs.push(tmpRoot)
    const repoDir = path.join(tmpRoot, 'demo-repo')
    fs.mkdirSync(repoDir, { recursive: true })

    git(repoDir, 'init', '-b', 'main')
    git(repoDir, 'config', 'user.email', 'test@example.com')
    git(repoDir, 'config', 'user.name', 'Test User')
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# demo\n')
    git(repoDir, 'add', '.')
    git(repoDir, 'commit', '-m', 'init')

    const info = await getGitRepoInfo({ path: repoDir })
    expect(info.isGitRepo).toBe(true)
    expect(info.currentBranch).toBe('main')
    expect(info.repoName).toBe('demo-repo')

    // 创建隔离 Worktree
    const wtTarget = path.join(tmpRoot, 'wt-feat-orca')
    const created = await createGitWorktree({
      repoRoot: info.repoRoot!,
      branch: 'feat/orca',
      baseRef: 'main',
      createBranch: true,
      targetPath: wtTarget
    })
    expect(created.worktree.branch).toBe('feat/orca')
    expect(fs.existsSync(wtTarget)).toBe(true)

    // 分支已被占用时返回 WORKTREE_BRANCH_IN_USE
    await expect(
      createGitWorktree({
        repoRoot: info.repoRoot!,
        branch: 'feat/orca',
        createBranch: false,
        targetPath: path.join(tmpRoot, 'wt-dup')
      })
    ).rejects.toMatchObject({ businessCode: 'WORKTREE_BRANCH_IN_USE' })

    // 在新 Worktree 制造未提交改动，检查列表与状态汇总
    fs.writeFileSync(path.join(wtTarget, 'dirty.txt'), 'uncommitted')
    const summary = await getGitStatusSummary({ path: wtTarget })
    expect(summary.branch).toBe('feat/orca')
    expect(summary.untracked).toBe(1)

    const listed = await listGitWorktrees({ repoRoot: info.repoRoot! })
    expect(listed.worktrees).toHaveLength(2)
    expect(listed.worktrees[0]?.isMain).toBe(true)
    const wtItem = listed.worktrees.find((item) => item.branch === 'feat/orca')
    expect(wtItem?.dirtyCount).toBe(1)

    // 保护 1：主工作区禁止删除
    await expect(
      removeGitWorktree({ repoRoot: info.repoRoot!, worktreePath: info.repoRoot! })
    ).rejects.toMatchObject({ businessCode: 'WORKTREE_IS_MAIN' })

    // 保护 2：存在活跃终端会话禁止删除
    await expect(
      removeGitWorktree(
        { repoRoot: info.repoRoot!, worktreePath: wtTarget },
        { activeSessionCwds: [path.join(wtTarget, 'sub')] }
      )
    ).rejects.toMatchObject({ businessCode: 'WORKTREE_HAS_ACTIVE_SESSIONS' })

    // 保护 3：非强制删除脏 Worktree 返回 WORKTREE_DIRTY
    await expect(removeGitWorktree({ repoRoot: info.repoRoot!, worktreePath: wtTarget })).rejects.toBeInstanceOf(
      GitWorktreeError
    )
    await expect(removeGitWorktree({ repoRoot: info.repoRoot!, worktreePath: wtTarget })).rejects.toMatchObject({
      businessCode: 'WORKTREE_DIRTY'
    })

    // 二次确认后 force=true 成功移除
    const removed = await removeGitWorktree({
      repoRoot: info.repoRoot!,
      worktreePath: wtTarget,
      force: true,
      deleteBranch: true
    })
    expect(removed).toEqual({ removed: true })
    expect(fs.existsSync(wtTarget)).toBe(false)
  })
})
