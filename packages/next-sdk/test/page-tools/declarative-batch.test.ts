import { expect, it, vi } from 'vitest'
import { initializeBuiltinWebMCP } from '../../page-tools/initialize-builtin-WebMCP'

it('复现：声明式表单不能抢占 page-agent-tool，无关属性变化不重扫全页', async () => {
  document.body.innerHTML = '<form toolname="page-agent-tool" tooldescription="conflict"></form><form id="ok" toolname="other" tooldescription="other"></form><div></div>'
  initializeBuiltinWebMCP()
  const tools = () => (document as any).modelContext.getTools()
  const names = (await tools()).map((t: any) => t.name)
  expect(names).toContain('other')
  expect(names).not.toContain('page-agent-tool')
  const query = vi.spyOn(document, 'querySelectorAll')
  try {
    document.querySelector('div')!.className = 'unrelated'
    await Promise.resolve()
    expect(query).not.toHaveBeenCalledWith('*')
    document.body.insertAdjacentHTML('beforeend', '<fieldset><label>City<input form="ok" name="city"></label></fieldset>')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect((await tools()).find((t: any) => t.name === 'other').inputSchema.properties).toHaveProperty('city')
    // 复现：外部控件隐式 label 的字符变化和 fieldset 禁用都会更新表单定义。
    const schema = async () => (await tools()).find((t: any) => t.name === 'other').inputSchema.properties
    // 复现：插入同 ID 子树后，外部控件不再归属于原表单，移除后恢复。
    const duplicate = document.createElement('section')
    duplicate.innerHTML = '<div id="ok"></div>'
    document.body.prepend(duplicate)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(await schema()).not.toHaveProperty('city')
    duplicate.remove()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(await schema()).toHaveProperty('city')
    document.querySelector('label')!.firstChild!.nodeValue = 'NewCity'
    await new Promise(resolve => setTimeout(resolve, 0))
    expect((await schema()).city.description).toBe('NewCity')
    document.querySelector('fieldset')!.disabled = true
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(await schema()).not.toHaveProperty('city')
    // 复现：外层 fieldset 的 disabled 改变内部 form 的隐式关联控件。
    const form = document.getElementById('ok')!
    const wrapper = document.body.appendChild(document.createElement('fieldset'))
    wrapper.append(form)
    form.innerHTML = '<input name="region">'
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(await schema()).toHaveProperty('region')
    wrapper.disabled = true
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(await schema()).not.toHaveProperty('region')
    wrapper.disabled = false
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(await schema()).toHaveProperty('region')
    form.remove()
    await Promise.resolve()
    expect((await tools()).some((t: any) => t.name === 'other')).toBe(false)
  } finally {
    query.mockRestore()
    document.body.innerHTML = ''
  }
})
