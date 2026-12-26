import { afterEach, describe, expect, it, vi } from 'vitest'
import { BashTimeoutError, executeBash } from '../src/bridge/bash-executor.js'

// Windows 用 taskkill 结束进程，其他平台用 process.kill：两者都改为「没有结束任何进程」
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawnSync: () => ({ status: 1 })
}))

describe('命令超时但进程结束不了', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('复现：结束进程失败时 system/bash 一直等到命令自己退出；应在限定时间内返回超时，并说明命令可能仍在运行', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => true)
    const started = Date.now()

    const error = await executeBash({ command: 'sleep 9', timeoutMs: 200 }).catch((err) => err)

    expect(error).toBeInstanceOf(BashTimeoutError)
    expect(error.message).toContain('可能仍在运行')
    expect(Date.now() - started).toBeLessThan(6000)
  }, 15_000)
})
