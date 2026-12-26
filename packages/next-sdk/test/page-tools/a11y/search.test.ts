import { describe, expect, it } from 'vitest'

import { searchA11yTree } from '../../../page-tools/a11y/search'

const search = (count: number, maxMatches: number) => {
  document.body.innerHTML = Array.from({ length: count }, (_, i) => `<button>保存${i}</button><p>说明${i}</p>`).join('')
  return searchA11yTree('button', document.body, { contextLines: 0, maxMatches }).text
}

describe('searchTree 的结果文字', () => {
  it('命中超过分组上限时，说明列出的分组数与未列出的命中行数', () => {
    const text = search(5, 2)
    expect(text).toContain('命中: 5 行 | 返回分组: 2')
    expect(text.trimEnd().split('\n').at(-1)).toBe('⚠️ 只列出前 2 个分组，另有 3 行命中未列出')
  })

  it('全部列出时，结果只包含命中的内容', () => {
    expect(search(2, 5).trimEnd().split('\n').at(-1)).toMatch(/保存1/)
  })
})
