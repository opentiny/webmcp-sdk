import path from 'node:path'

/** 检查指定 PID 的进程是否存活。EPERM 表示进程存在但属于其他用户 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Windows 自带程序的绝对路径：host 的 PATH 来自安装时的终端，不保证含 System32 */
export function windowsSystemExe(name: string): string {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name)
}
