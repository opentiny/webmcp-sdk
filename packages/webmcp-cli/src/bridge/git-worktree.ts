/**
 * 原生 Git Worktree 安全服务：全程使用参数数组调用 git，严禁 shell 拼接。
 *
 * 契约见 specs/REQ-20270101-agent-workbench-protocol。
 */

import fs from 'node:fs'
import path from 'node:path'
import { execa } from 'execa'
import { robotWxtHome } from './paths.js'
import type { GitRepoInfo, GitStatusSummary, GitWorktreeInfo } from './protocol.js'
import { BashInvalidParamsError } from './workspace-manager.js'

export type GitWorktreeBusinessCode =
  | 'WORKTREE_DIRTY'
  | 'WORKTREE_BRANCH_IN_USE'
  | 'WORKTREE_HAS_ACTIVE_SESSIONS'
  | 'WORKTREE_IS_MAIN'

export class GitWorktreeError extends Error {
  readonly businessCode: GitWorktreeBusinessCode

  constructor(businessCode: GitWorktreeBusinessCode, message: string) {
    super(`${businessCode}: ${message}`)
    this.name = 'GitWorktreeError'
    this.businessCode = businessCode
  }
}

export interface GitExecResult {
  exitCode: number
  stdout: string
  stderr: string
}

export type GitExec = (args: string[], options?: { cwd?: string; timeoutMs?: number }) => Promise<GitExecResult>

const INVALID_BRANCH_RE = /[\s~^:?*[\]\\@{}\r\n\0]|\.\.|\/\/|^\/|\/$|\.lock$|^-|^\./

export function validateGitRefName(ref: string, label = '分支名'): string {
  const trimmed = ref.trim()
  if (!trimmed) throw new BashInvalidParamsError(`${label}不能为空`)
  if (trimmed.length > 120) throw new BashInvalidParamsError(`${label}不能超过 120 个字符`)
  if (INVALID_BRANCH_RE.test(trimmed)) {
    throw new BashInvalidParamsError(`${label}包含非法字符或不符合 Git 引用命名规范`)
  }
  return trimmed
}

export function sanitizeSlug(input: string): string {
  const cleaned = input
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return cleaned || `wt-${Date.now().toString(36)}`
}

function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p)
  let probe = resolved
  const suffix: string[] = []
  while (probe) {
    try {
      const real = fs.realpathSync(probe)
      const full = suffix.length > 0 ? path.join(real, ...suffix.reverse()) : real
      return full.replace(/\\/g, '/').replace(/\/+$/, '')
    } catch {
      const parent = path.dirname(probe)
      if (parent === probe) break
      suffix.push(path.basename(probe))
      probe = parent
    }
  }
  return resolved.replace(/\\/g, '/').replace(/\/+$/, '')
}

export function isPathInside(targetPath: string, dirPath: string): boolean {
  const target = normalizePathForCompare(targetPath)
  const dir = normalizePathForCompare(dirPath)
  if (!target || !dir) return false
  return target === dir || target.startsWith(`${dir}/`)
}

const defaultGitExec: GitExec = async (args, options = {}) => {
  const res = await execa('git', args, {
    cwd: options.cwd,
    timeout: options.timeoutMs ?? 15_000,
    reject: false,
    windowsHide: true
  })
  return {
    exitCode: typeof res.exitCode === 'number' ? res.exitCode : 1,
    stdout: typeof res.stdout === 'string' ? res.stdout : '',
    stderr: typeof res.stderr === 'string' ? res.stderr : ''
  }
}

export function parseWorktreePorcelain(output: string): GitWorktreeInfo[] {
  const blocks = output
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)

  const list: GitWorktreeInfo[] = []
  for (const [index, block] of blocks.entries()) {
    let wtPath = ''
    let head = ''
    let branch: string | null = null
    let locked = false
    let prunable = false

    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) wtPath = line.slice('worktree '.length).trim()
      else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length).trim()
      else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim()
        branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref
      } else if (line === 'detached') branch = null
      else if (line === 'locked' || line.startsWith('locked ')) locked = true
      else if (line === 'prunable' || line.startsWith('prunable ')) prunable = true
    }

    if (!wtPath) continue
    list.push({ path: wtPath, head, branch, isMain: index === 0, locked, prunable })
  }
  return list
}

export function parseStatusPorcelainV1(output: string): GitStatusSummary {
  const lines = output.replace(/\r\n/g, '\n').split('\n').filter(Boolean)
  let branch: string | null = null
  let ahead = 0
  let behind = 0
  let staged = 0
  let unstaged = 0
  let untracked = 0

  for (const line of lines) {
    if (line.startsWith('## ')) {
      const header = line.slice(3).trim()
      const aheadMatch = /ahead (\d+)/.exec(header)
      const behindMatch = /behind (\d+)/.exec(header)
      if (aheadMatch) ahead = Number(aheadMatch[1])
      if (behindMatch) behind = Number(behindMatch[1])
      const branchPart = header.split('...')[0]?.split(' ')[0] ?? ''
      if (branchPart && branchPart !== 'HEAD' && !header.startsWith('HEAD (no branch)')) {
        branch = branchPart
      }
      continue
    }
    if (line.startsWith('??')) {
      untracked += 1
      continue
    }
    const x = line[0] ?? ' '
    const y = line[1] ?? ' '
    if (x !== ' ' && x !== '?') staged += 1
    if (y !== ' ' && y !== '?') unstaged += 1
  }
  return { branch, staged, unstaged, untracked, ahead, behind }
}

export async function getGitRepoInfo(
  params: { path?: string },
  execGit: GitExec = defaultGitExec
): Promise<GitRepoInfo> {
  const dir = typeof params.path === 'string' ? params.path.trim() : ''
  if (!dir) throw new BashInvalidParamsError('path 不能为空')
  const top = await execGit(['-C', dir, 'rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0 || !top.stdout.trim()) {
    return { isGitRepo: false }
  }
  const repoRoot = top.stdout.trim()
  const branchRes = await execGit(['-C', dir, 'symbolic-ref', '--short', 'HEAD'])
  let currentBranch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : ''
  if (!currentBranch) {
    const shortHead = await execGit(['-C', dir, 'rev-parse', '--short', 'HEAD'])
    currentBranch = shortHead.exitCode === 0 ? shortHead.stdout.trim() : ''
  }
  const defaultRef = await execGit(['-C', repoRoot, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  const defaultBranch =
    defaultRef.exitCode === 0 && defaultRef.stdout.trim()
      ? defaultRef.stdout.trim().replace(/^origin\//, '')
      : currentBranch || undefined

  return {
    isGitRepo: true,
    repoRoot,
    repoName: path.basename(repoRoot),
    currentBranch: currentBranch || undefined,
    defaultBranch
  }
}

export async function getGitStatusSummary(
  params: { path?: string },
  execGit: GitExec = defaultGitExec
): Promise<GitStatusSummary> {
  const dir = typeof params.path === 'string' ? params.path.trim() : ''
  if (!dir) throw new BashInvalidParamsError('path 不能为空')
  const res = await execGit(['-C', dir, 'status', '--porcelain', '--branch'])
  if (res.exitCode !== 0) {
    throw new Error((res.stderr || res.stdout || '读取 Git 状态失败').trim())
  }
  return parseStatusPorcelainV1(res.stdout)
}

export async function listGitWorktrees(
  params: { repoRoot?: string },
  execGit: GitExec = defaultGitExec
): Promise<{ worktrees: GitWorktreeInfo[] }> {
  const repoRoot = typeof params.repoRoot === 'string' ? params.repoRoot.trim() : ''
  if (!repoRoot) throw new BashInvalidParamsError('repoRoot 不能为空')
  const res = await execGit(['-C', repoRoot, 'worktree', 'list', '--porcelain'])
  if (res.exitCode !== 0) {
    throw new Error((res.stderr || res.stdout || '读取 Git Worktree 列表失败').trim())
  }
  const parsed = parseWorktreePorcelain(res.stdout)
  const enriched = await Promise.all(
    parsed.map(async (wt) => {
      if (wt.prunable) return { ...wt, dirtyCount: 0 }
      try {
        const st = await getGitStatusSummary({ path: wt.path }, execGit)
        return {
          ...wt,
          dirtyCount: st.staged + st.unstaged + st.untracked,
          ahead: st.ahead,
          behind: st.behind
        }
      } catch {
        return { ...wt, dirtyCount: 0 }
      }
    })
  )
  return { worktrees: enriched }
}

export interface CreateGitWorktreeParams {
  repoRoot?: string
  branch?: string
  baseRef?: string
  createBranch?: boolean
  targetPath?: string
}

export async function createGitWorktree(
  params: CreateGitWorktreeParams,
  execGit: GitExec = defaultGitExec
): Promise<{ worktree: GitWorktreeInfo }> {
  const repoRoot = typeof params.repoRoot === 'string' ? params.repoRoot.trim() : ''
  if (!repoRoot) throw new BashInvalidParamsError('repoRoot 不能为空')
  const branch = validateGitRefName(String(params.branch ?? ''), '分支名')
  const baseRef = params.baseRef?.trim() ? validateGitRefName(params.baseRef, '基础分支') : undefined
  const createBranch = params.createBranch !== false

  const existing = await listGitWorktrees({ repoRoot }, execGit)
  if (existing.worktrees.some((wt) => wt.branch === branch)) {
    throw new GitWorktreeError('WORKTREE_BRANCH_IN_USE', `分支 ${branch} 已被其他 Worktree 检出`)
  }

  const repoSlug = sanitizeSlug(path.basename(repoRoot))
  const branchSlug = sanitizeSlug(branch)
  const targetPath =
    typeof params.targetPath === 'string' && params.targetPath.trim()
      ? path.resolve(params.targetPath.trim())
      : path.join(robotWxtHome(), 'worktrees', repoSlug, branchSlug)

  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
  const args = ['-C', repoRoot, 'worktree', 'add']
  if (createBranch) {
    args.push('-b', branch, targetPath)
    if (baseRef) args.push(baseRef)
  } else {
    args.push(targetPath, branch)
  }

  const addRes = await execGit(args, { timeoutMs: 30_000 })
  if (addRes.exitCode !== 0) {
    const msg = (addRes.stderr || addRes.stdout || '创建 Git Worktree 失败').trim()
    if (/already checked out|already used by worktree/i.test(msg)) {
      throw new GitWorktreeError('WORKTREE_BRANCH_IN_USE', msg)
    }
    throw new Error(msg)
  }

  const headRes = await execGit(['-C', targetPath, 'rev-parse', '--short', 'HEAD'])
  return {
    worktree: {
      path: targetPath,
      branch,
      head: headRes.exitCode === 0 ? headRes.stdout.trim() : '',
      isMain: false,
      locked: false,
      prunable: false,
      dirtyCount: 0,
      ahead: 0,
      behind: 0
    }
  }
}

export interface RemoveGitWorktreeParams {
  repoRoot?: string
  worktreePath?: string
  force?: boolean
  deleteBranch?: boolean
}

export async function removeGitWorktree(
  params: RemoveGitWorktreeParams,
  options: { execGit?: GitExec; activeSessionCwds?: readonly string[] } = {}
): Promise<{ removed: true }> {
  const execGit = options.execGit ?? defaultGitExec
  const repoRoot = typeof params.repoRoot === 'string' ? params.repoRoot.trim() : ''
  const worktreePath = typeof params.worktreePath === 'string' ? params.worktreePath.trim() : ''
  if (!repoRoot || !worktreePath) throw new BashInvalidParamsError('repoRoot 与 worktreePath 不能为空')

  const { worktrees } = await listGitWorktrees({ repoRoot }, execGit)
  const matched = worktrees.find((wt) => normalizePathForCompare(wt.path) === normalizePathForCompare(worktreePath))
  if (matched?.isMain || normalizePathForCompare(repoRoot) === normalizePathForCompare(worktreePath)) {
    throw new GitWorktreeError('WORKTREE_IS_MAIN', '主工作区不支持删除')
  }

  const activeCwds = options.activeSessionCwds ?? []
  if (activeCwds.some((cwd) => isPathInside(cwd, worktreePath))) {
    throw new GitWorktreeError('WORKTREE_HAS_ACTIVE_SESSIONS', '该 Worktree 目录下仍有运行中的终端会话，请先关闭')
  }

  const force = Boolean(params.force)
  if (!force) {
    try {
      const status = await getGitStatusSummary({ path: worktreePath }, execGit)
      const dirty = status.staged + status.unstaged + status.untracked
      if (dirty > 0) {
        throw new GitWorktreeError('WORKTREE_DIRTY', `该 Worktree 存在 ${dirty} 处未提交改动`)
      }
    } catch (err) {
      if (err instanceof GitWorktreeError) throw err
    }
  }

  const args = ['-C', repoRoot, 'worktree', 'remove']
  if (force) args.push('--force')
  args.push(worktreePath)

  const rmRes = await execGit(args, { timeoutMs: 20_000 })
  if (rmRes.exitCode !== 0) {
    const msg = (rmRes.stderr || rmRes.stdout || '移除 Git Worktree 失败').trim()
    if (!force && /modified|untracked|dirty/i.test(msg)) {
      throw new GitWorktreeError('WORKTREE_DIRTY', msg)
    }
    throw new Error(msg)
  }

  if (params.deleteBranch && matched?.branch) {
    await execGit(['-C', repoRoot, 'branch', force ? '-D' : '-d', matched.branch])
  }
  return { removed: true }
}
