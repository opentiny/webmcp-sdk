/**
 * 扩展的宿主文件反向调用：fs/write、fs/read、fs/list、fs/reveal。
 *
 * 所有路径都相对会话工作区根目录。host 独立复检路径，不依赖扩展侧的校验；
 * 根目录以下的任何一段是符号链接都拒绝。契约见 specs/REQ-20261215-host-fs。
 */

import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { BRIDGE_ERROR_CODE } from './protocol.js'
import { resolveWorkspaceDir } from './workspace-manager.js'

export const HOST_FS_METHODS = {
  WRITE: 'fs/write',
  READ: 'fs/read',
  LIST: 'fs/list',
  REVEAL: 'fs/reveal'
} as const

/** fs/write 单文件上限（解码后的字节数） */
export const HOST_FS_WRITE_LIMIT_BYTES = 32 * 1024 * 1024
/** fs/read 上限：Base64 后约 933 KB，留在发往浏览器的 1,000,000 字节帧上限内 */
export const HOST_FS_READ_LIMIT_BYTES = 700 * 1024
/** fs/list 最多返回的条目数 */
export const HOST_FS_LIST_LIMIT = 10_000

const MAX_REL_PATH_LENGTH = 1024
const MAX_SEGMENT_BYTES = 255
// eslint-disable-next-line no-control-regex
const FORBIDDEN_SEGMENT_CHARS = /[\\:*?"<>|\u0000-\u001f\u007f]/
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i
const STRICT_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

export class HostFsError extends Error {
  constructor(
    readonly code: number,
    message: string
  ) {
    super(message)
    this.name = 'HostFsError'
  }
}

const invalid = (message: string) => new HostFsError(BRIDGE_ERROR_CODE.INVALID_PARAMS, message)
const tooLarge = (message: string) => new HostFsError(BRIDGE_ERROR_CODE.REQUEST_TOO_LARGE, message)
const failed = (message: string) => new HostFsError(BRIDGE_ERROR_CODE.EXECUTION_FAILED, message)

export interface HostFsDeps {
  revealPath: (absPath: string) => Promise<void>
}

export function isHostFsMethod(method: unknown): boolean {
  return Object.values(HOST_FS_METHODS).includes(method as any)
}

/** 校验相对路径并拆成段；allowEmpty 只用于 fs/list 的 relDir（空串表示工作区根） */
function parseRelPath(raw: unknown, field: string, allowEmpty = false): string[] {
  if (typeof raw !== 'string') throw invalid(`${field} 必须是字符串`)
  if (raw === '') {
    if (allowEmpty) return []
    throw invalid(`${field} 不能为空`)
  }
  if (raw.length > MAX_REL_PATH_LENGTH) throw invalid(`${field} 超过 ${MAX_REL_PATH_LENGTH} 个字符`)
  if (raw.startsWith('/')) throw invalid(`${field} 不能是绝对路径`)
  const segments = raw.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') throw invalid(`${field} 含空段、. 或 ..`)
    if (FORBIDDEN_SEGMENT_CHARS.test(segment)) throw invalid(`${field} 含非法字符`)
    if (/[. ]$/.test(segment)) throw invalid(`${field} 的路径段不能以点或空格结尾`)
    if (WINDOWS_RESERVED_NAME.test(segment)) throw invalid(`${field} 含系统保留名称`)
    if (Buffer.byteLength(segment, 'utf8') > MAX_SEGMENT_BYTES) {
      throw invalid(`${field} 的路径段超过 ${MAX_SEGMENT_BYTES} 字节`)
    }
  }
  return segments
}

function errnoCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException)?.code
}

/** 不把宿主绝对路径与原始系统错误带回浏览器 */
function toHostFsError(err: unknown): HostFsError {
  if (err instanceof HostFsError) return err
  const code = errnoCode(err)
  if (code === 'ENOENT') return failed('文件或目录不存在')
  return failed(`宿主文件操作失败${code ? `（${code}）` : ''}`)
}

async function lstatOrNull(target: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.lstat(target)
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return null
    throw err
  }
}

/** 解析根目录：沿用 bash 的工作区规则（会话目录或绑定目录，必要时创建），再取真实路径 */
async function resolveRoot(params: Record<string, any>): Promise<string> {
  const dir = resolveWorkspaceDir({ workspacePath: params.workspacePath, conversationId: params.conversationId })
  try {
    return await fs.promises.realpath(dir)
  } catch (err) {
    throw toHostFsError(err)
  }
}

function assertWithinRoot(root: string, target: string): void {
  const relative = path.relative(root, target)
  if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') throw invalid('路径超出工作区')
}

/**
 * 从根目录逐段走到 segments 指向的目录，任何一段是符号链接或不是目录都拒绝。
 * create 为真时逐级创建缺失的目录；为假时遇到缺失返回 null。
 */
async function walkDirs(root: string, segments: string[], create: boolean): Promise<string | null> {
  let current = root
  for (const segment of segments) {
    const next = path.join(current, segment)
    let stat = await lstatOrNull(next)
    if (!stat) {
      if (!create) return null
      try {
        await fs.promises.mkdir(next)
      } catch (err) {
        if (errnoCode(err) !== 'EEXIST') throw err
      }
      stat = await fs.promises.lstat(next)
    }
    if (stat.isSymbolicLink()) throw invalid('路径中包含符号链接')
    if (!stat.isDirectory()) throw invalid('路径中的某一段不是目录')
    current = next
  }
  assertWithinRoot(root, current)
  return current
}

/** 定位已存在的普通文件或目录（叶子也不能是符号链接） */
async function resolveExisting(root: string, segments: string[]): Promise<{ target: string; stat: fs.Stats }> {
  const dir = await walkDirs(root, segments.slice(0, -1), false)
  if (!dir) throw failed('文件或目录不存在')
  const target = path.join(dir, segments[segments.length - 1])
  const stat = await lstatOrNull(target)
  if (!stat) throw failed('文件或目录不存在')
  if (stat.isSymbolicLink()) throw invalid('路径中包含符号链接')
  return { target, stat }
}

function decodeContent(params: Record<string, any>): Buffer {
  const { encoding, content } = params
  if (typeof content !== 'string') throw invalid('content 必须是字符串')
  if (encoding === 'utf8') {
    if (Buffer.byteLength(content, 'utf8') > HOST_FS_WRITE_LIMIT_BYTES) throw tooLarge('文件超过 32 MiB 写入上限')
    return Buffer.from(content, 'utf8')
  }
  if (encoding === 'base64') {
    if (content.length % 4 !== 0 || !STRICT_BASE64.test(content)) throw invalid('content 不是合法的 Base64')
    if ((content.length / 4) * 3 > HOST_FS_WRITE_LIMIT_BYTES + 2) throw tooLarge('文件超过 32 MiB 写入上限')
    const bytes = Buffer.from(content, 'base64')
    if (bytes.byteLength > HOST_FS_WRITE_LIMIT_BYTES) throw tooLarge('文件超过 32 MiB 写入上限')
    return bytes
  }
  throw invalid('encoding 只支持 utf8 与 base64')
}

async function writeFile(root: string, params: Record<string, any>): Promise<Record<string, never>> {
  const segments = parseRelPath(params.relPath, 'relPath')
  const data = decodeContent(params)
  const dir = await walkDirs(root, segments.slice(0, -1), true)
  const target = path.join(dir as string, segments[segments.length - 1])
  const existing = await lstatOrNull(target)
  if (existing?.isSymbolicLink()) throw invalid('路径中包含符号链接')
  if (existing && !existing.isFile()) throw invalid('目标已存在且不是普通文件')

  // 'wx' 在临时文件已存在（包括符号链接）时失败；rename 替换的是目标目录项本身，不会写到链接指向的文件
  const temp = path.join(dir as string, `.wmc-${randomBytes(6).toString('hex')}.tmp`)
  const handle = await fs.promises.open(temp, 'wx')
  try {
    try {
      await handle.writeFile(data)
    } finally {
      await handle.close()
    }
    await fs.promises.rename(temp, target)
  } catch (err) {
    // 只在本次成功创建临时文件之后清理，open 失败时不会删除同名的既有文件
    await fs.promises.unlink(temp).catch(() => {})
    throw err
  }
  return {}
}

async function readFile(root: string, params: Record<string, any>): Promise<{ content: string }> {
  const segments = parseRelPath(params.relPath, 'relPath')
  if (params.encoding !== 'utf8' && params.encoding !== 'base64') throw invalid('encoding 只支持 utf8 与 base64')
  const { target, stat } = await resolveExisting(root, segments)
  if (!stat.isFile()) throw invalid('目标不是普通文件')
  if (stat.size > HOST_FS_READ_LIMIT_BYTES) throw tooLarge('文件超过 700 KB 读取上限')

  const handle = await fs.promises.open(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
  try {
    // 按上限加 1 字节读取：文件在 stat 之后变大时同样拒绝
    const buffer = Buffer.alloc(HOST_FS_READ_LIMIT_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (bytesRead === 0) break
      length += bytesRead
    }
    if (length > HOST_FS_READ_LIMIT_BYTES) throw tooLarge('文件超过 700 KB 读取上限')
    return { content: buffer.subarray(0, length).toString(params.encoding) }
  } finally {
    await handle.close()
  }
}

interface ListedEntry {
  name: string
  path: string
  kind: 'file' | 'directory'
  size?: number
  mtimeMs?: number
}

async function listDir(root: string, params: Record<string, any>): Promise<{ entries: ListedEntry[] }> {
  if (params.recursive !== undefined && typeof params.recursive !== 'boolean') throw invalid('recursive 必须是布尔值')
  const segments = parseRelPath(params.relDir, 'relDir', true)
  const dir = await walkDirs(root, segments, false)
  if (!dir) return { entries: [] }

  const entries: ListedEntry[] = []
  const visit = async (absDir: string, relDir: string) => {
    for (const dirent of await fs.promises.readdir(absDir, { withFileTypes: true })) {
      // 只列普通文件与目录；符号链接与其他类型不列出、不跟随
      if (!dirent.isFile() && !dirent.isDirectory()) continue
      if (entries.length >= HOST_FS_LIST_LIMIT) throw tooLarge(`目录项超过 ${HOST_FS_LIST_LIMIT} 个`)
      const relPath = relDir ? `${relDir}/${dirent.name}` : dirent.name
      const absPath = path.join(absDir, dirent.name)
      if (dirent.isDirectory()) {
        entries.push({ name: dirent.name, path: relPath, kind: 'directory' })
        if (params.recursive) await visit(absPath, relPath)
      } else {
        const stat = await fs.promises.lstat(absPath)
        entries.push({ name: dirent.name, path: relPath, kind: 'file', size: stat.size, mtimeMs: stat.mtimeMs })
      }
    }
  }
  await visit(dir, segments.join('/'))
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { entries }
}

async function reveal(root: string, params: Record<string, any>, deps: HostFsDeps): Promise<Record<string, never>> {
  const segments = parseRelPath(params.relPath, 'relPath')
  const { target, stat } = await resolveExisting(root, segments)
  if (!stat.isFile() && !stat.isDirectory()) throw invalid('目标不是普通文件或目录')
  try {
    await deps.revealPath(target)
  } catch {
    throw failed('无法打开系统文件管理器')
  }
  return {}
}

export async function handleHostFsCall(
  method: string,
  params: Record<string, any>,
  deps: HostFsDeps
): Promise<unknown> {
  try {
    const root = await resolveRoot(params)
    switch (method) {
      case HOST_FS_METHODS.WRITE:
        return await writeFile(root, params)
      case HOST_FS_METHODS.READ:
        return await readFile(root, params)
      case HOST_FS_METHODS.LIST:
        return await listDir(root, params)
      case HOST_FS_METHODS.REVEAL:
        return await reveal(root, params, deps)
      default:
        throw new HostFsError(BRIDGE_ERROR_CODE.METHOD_NOT_FOUND, `不支持的方法: ${method}`)
    }
  } catch (err) {
    throw toHostFsError(err)
  }
}

/** 在系统文件管理器中显示路径。以参数数组启动，不经过 shell；进程启动即视为成功 */
export function revealInFileManager(absPath: string): Promise<void> {
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', ['-R', absPath]]
      : process.platform === 'win32'
        ? ['explorer.exe', [`/select,${absPath}`]]
        : ['xdg-open', [fs.statSync(absPath).isDirectory() ? absPath : path.dirname(absPath)]]
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
