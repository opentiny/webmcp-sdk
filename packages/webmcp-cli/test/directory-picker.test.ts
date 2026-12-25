import { describe, it, expect } from 'vitest'
import {
  buildWindowsPickerScript,
  escapePowerShellString,
  runWindowsPickerScript
} from '../src/bridge/directory-picker.js'
import { isWindows } from './helpers/platform.js'

describe('Windows 文件夹选择器 PowerShell 特殊字符转义', () => {
  it('复现：title 与 defaultPath 中包含双引号、反引号、$ 符号时应被安全转义，路径反斜杠保留', () => {
    // 1. 普通字符串不受影响
    expect(escapePowerShellString('请选择项目目录')).toBe('请选择项目目录')

    // 2. 双引号转义为 `"
    expect(escapePowerShellString('选择"工作区"目录')).toBe('选择`"工作区`"目录')

    // 3. 反引号转义为 ``
    expect(escapePowerShellString('目录名含`反引号`')).toBe('目录名含``反引号``')

    // 4. $ 变量符号转义为 `$ 防止变量展开
    expect(escapePowerShellString('C:\\Users\\$admin\\Projects')).toBe('C:\\Users\\`$admin\\Projects')

    // 5. 组合包含反引号、双引号与变量符号
    const complex = 'Title: `Project "$NAME"`'
    expect(escapePowerShellString(complex)).toBe('Title: ``Project `"`$NAME`"``')
  })
})

describe.runIf(isWindows)('Windows 文件夹选择器的结果', () => {
  /** 用固定的 HRESULT 代替弹出对话框，其余脚本照常执行 */
  const withDialogResult = (hresult: string) => {
    const script = buildWindowsPickerScript('请选择项目目录', 'C:\\Windows')
    const replaced = script.replace('dialog.Show(IntPtr.Zero)', `unchecked((int)${hresult})`)
    expect(replaced).not.toBe(script)
    return runWindowsPickerScript(replaced)
  }

  it('复现：中文路径按系统代码页输出、按 UTF-8 读取后变成乱码；应原样返回', async () => {
    const script = buildWindowsPickerScript('标题').replace(/^\$result = .*$/m, "$result = 'D:\\用户\\项目资料'")
    expect(await runWindowsPickerScript(script)).toBe('D:\\用户\\项目资料')
  }, 30_000)

  it('用户取消时返回 null', async () => {
    expect(await withDialogResult('0x800704C7')).toBeNull()
  }, 30_000)

  it('复现：对话框出错时也返回 null，界面显示为已取消；应报错', async () => {
    await expect(withDialogResult('0x80004005')).rejects.toThrow('文件夹选择器执行失败')
  }, 30_000)
})
