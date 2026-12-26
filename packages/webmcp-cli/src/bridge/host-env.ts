import fs from 'node:fs'
import path from 'node:path'
import { envSnapshotPath } from './paths.js'

/**
 * 终端环境快照。
 * 浏览器从 Dock / 启动器打开时，host 继承的 PATH 只有系统目录、没有 LANG；
 * install 在用户终端里运行时保存这些变量，host 启动时写回自身环境。
 */
export interface EnvSnapshot {
  savedAt: string
  env: Record<string, string>
}

/** npx 临时目录与项目内 node_modules/.bin 只对安装时所在目录有意义，留在快照里会让 bash 优先使用它们 */
export function filterPathEntries(pathValue: string, delimiter = path.delimiter): string {
  return pathValue
    .split(delimiter)
    .filter((entry) => {
      if (!entry) return false
      const normalized = entry.replace(/\\/g, '/')
      return !normalized.includes('/_npx/') && !normalized.includes('node_modules/.bin')
    })
    .join(delimiter)
}

export function captureEnvSnapshot(source: NodeJS.ProcessEnv = process.env): EnvSnapshot {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue
    // Windows 的变量名不区分大小写，PATH 通常写作 Path
    const key = process.platform === 'win32' ? name.toUpperCase() : name
    if (key === 'PATH' || key === 'LANG' || key.startsWith('LC_')) env[key] = value
  }
  if (env.PATH !== undefined) env.PATH = filterPathEntries(env.PATH)
  return { savedAt: new Date().toISOString(), env }
}

export function saveEnvSnapshot(snapshot: EnvSnapshot, file = envSnapshotPath()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, JSON.stringify(snapshot, null, 2), { mode: 0o600 })
}

export function loadEnvSnapshot(file = envSnapshotPath()): EnvSnapshot | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as EnvSnapshot
    if (!parsed || typeof parsed.env !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

export function applyEnvSnapshot(snapshot: EnvSnapshot | null, target: NodeJS.ProcessEnv = process.env): void {
  if (!snapshot) return
  for (const [key, value] of Object.entries(snapshot.env)) {
    if (typeof value === 'string') target[key] = value
  }
}
