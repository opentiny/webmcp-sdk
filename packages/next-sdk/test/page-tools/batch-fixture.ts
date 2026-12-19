import { vi } from 'vitest'
import { initializeBuiltinWebMCP } from '../../page-tools/initialize-builtin-WebMCP'
import { registerPageAgentTool } from '../../page-tools/page-agent-tool'
import type { PageAgentToolOptions } from '../../page-tools/tool-config'

export function captureTool(options: PageAgentToolOptions = {}) {
  initializeBuiltinWebMCP()
  const mcp = (document as any).modelContext
  let execute: (args: any) => Promise<any>
  const original = mcp.registerTool.bind(mcp)
  const spy = vi.spyOn(mcp, 'registerTool').mockImplementation((tool: any, options: any) => {
    execute = tool.execute
    return original(tool, options)
  })
  const handle = registerPageAgentTool({ executionMode: 'fast', ...options })
  spy.mockRestore()
  return { execute: (args: any) => execute(args), handle }
}
export const read = (result: any) => JSON.parse(result.content[0].text)
export const ref = (state: any, label: string) => {
  const line = state.content.split('\n').find((line: string) => line.includes(`"${label}"`))
  if (!line?.match(/#(\d+)/)) throw new Error(`Missing ref: ${label}`)
  return Number(line.match(/#(\d+)/)[1])
}
export function mockGeometry() {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const hidden = (el: Element): boolean => {
      for (
        let cur: Element | null = el;
        cur;
        cur = cur.parentElement ?? (cur.getRootNode() as ShadowRoot).host ?? null
      ) {
        if (
          (cur as HTMLElement).style.display === 'none' ||
          cur.matches('.closed,[data-state="closed"]') ||
          cur.hasAttribute('hidden') ||
          getComputedStyle(cur).display === 'none'
        )
          return true
      }
      return false
    }
    return hidden(this) ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 0, innerWidth, innerHeight)
  })
}
