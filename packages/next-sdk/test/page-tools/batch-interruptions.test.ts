import { afterEach, expect, it, vi } from 'vitest'
import { observeBatchInterruptions } from '../../page-tools/utils/batch-interruptions'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

it('复现：属性高频变化不重复遍历 document，新增嵌套 ShadowRoot 仍能拦截错误', async () => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100))
  document.body.innerHTML = '<input>'
  const input = document.querySelector('input')!
  const monitor = observeBatchInterruptions(true)
  const walker = vi.spyOn(document, 'createTreeWalker')
  try {
    for (let i = 0; i < 12; i++) {
      input.setAttribute('data-tick', String(i))
      await Promise.resolve()
    }
    expect(walker.mock.calls.filter(([root]) => root === document)).toHaveLength(0)
    const host = document.createElement('div')
    const inner = document.createElement('div')
    host.attachShadow({ mode: 'open' }).append(inner)
    inner.attachShadow({ mode: 'open' }).innerHTML = '<div role="alert">失败</div>'
    document.body.append(host)
    expect(monitor.check()).toBe('validation_error')
  } finally {
    monitor.dispose()
  }
})

it.each(['iframe', 'document'])('复现：%s 空 alert 填入错误文案时中断', (scope) => {
  const doc = scope === 'iframe' ? document.body.appendChild(document.createElement('iframe')).contentDocument! : document
  const alert = doc.createElement('div')
  alert.setAttribute('role', 'alert')
  alert.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
  doc.body.append(alert)
  const monitor = observeBatchInterruptions(true)
  try {
    expect(monitor.check()).toBeUndefined()
    alert.textContent = '格式错误'
    expect(monitor.check()).toBe('validation_error')
  } finally {
    monitor.dispose()
  }
})
