import { vi } from 'vitest'

export const isWindows = process.platform === 'win32'

/** 让被测代码按指定平台执行，在 afterEach 中调用返回的函数还原 */
export function stubPlatform(platform: NodeJS.Platform): () => void {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...original, value: platform })
  return () => Object.defineProperty(process, 'platform', original)
}

/** 去掉本机所有能找到 bash 的位置，只留给定的 PATH */
export function stubWindowsLocations(root: string, pathDirs: string[]): void {
  const delimiter = isWindows ? ';' : ':'
  vi.stubEnv('PATH', pathDirs.join(delimiter))
  vi.stubEnv('SystemRoot', `${root}/Windows`)
  for (const name of ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)', 'LOCALAPPDATA']) {
    vi.stubEnv(name, `${root}/${name}`)
  }
}
