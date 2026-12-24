import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

/** ~/.robot-wxt；ROBOT_WXT_HOME 可替换，install 会把它写进包装脚本，供隔离验证 */
export function robotWxtHome(): string {
  return process.env.ROBOT_WXT_HOME || path.join(os.homedir(), '.robot-wxt')
}

/** host 发布 socket 与元数据的目录 */
export function defaultRunDir(): string {
  if (process.platform === 'win32' && !process.env.ROBOT_WXT_HOME) {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    return path.join(localAppData, 'robot-wxt', 'run')
  }
  return path.join(robotWxtHome(), 'run')
}

export function hostInstallRoot(): string {
  return path.join(robotWxtHome(), 'host')
}

/** 已安装本机组件的版本与入口 */
export function installStatePath(): string {
  return path.join(hostInstallRoot(), 'install.json')
}

export function envSnapshotPath(): string {
  return path.join(hostInstallRoot(), 'env.json')
}

/** host 的 socket 路径。Windows 用随机名命名管道，避免被其他用户预先注册 */
export function socketPathFor(runDir: string, id: string): string {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\robot-wxt-${randomBytes(16).toString('hex')}`
  }
  return path.join(runDir, `${id}.sock`)
}
