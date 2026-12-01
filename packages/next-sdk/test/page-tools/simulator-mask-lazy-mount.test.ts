import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// mock ai-motion：jsdom 无 WebGL2，同时用构造计数验证 Motion 只在首次 show() 时创建
const { motionCtor } = vi.hoisted(() => ({ motionCtor: vi.fn() }))
vi.mock('ai-motion', () => ({
  Motion: class {
    element = document.createElement('div')
    constructor(options: unknown) {
      motionCtor(options)
    }
    autoResize() {}
    start() {}
    fadeIn() {}
    fadeOut() {}
    pause() {}
    dispose() {}
  }
}))

import { SimulatorMask } from '../../page-tools/page-agent-mask/SimulatorMask'

/** SimulatorMask.hide() 在 800ms 淡出后才移除 visible */
const HIDE_FADE_MS = 800

function maskWrappers() {
  return document.querySelectorAll('.webmcp-page-agent-wrapper')
}

function maskStyles() {
  return [...document.head.querySelectorAll('style')].filter((el) =>
    el.textContent?.includes('.webmcp-page-agent-wrapper')
  )
}

describe('SimulatorMask 懒挂载：第一次 show() 才插入页面', () => {
  let mask: SimulatorMask

  beforeEach(() => {
    vi.useFakeTimers()
    motionCtor.mockClear()
  })

  afterEach(() => {
    mask?.dispose()
    document.querySelectorAll('.webmcp-page-agent-wrapper').forEach((el) => el.remove())
    maskStyles().forEach((el) => el.remove())
    vi.useRealTimers()
  })

  it('复现：仅构造 SimulatorMask 就往页面插入全屏节点与样式 —— 前置 new SimulatorMask()；步骤 不调用 show()；期望 body 无遮罩 wrapper、head 无遮罩样式、mounted 为 false、未创建 Motion', () => {
    mask = new SimulatorMask()

    expect(mask.mounted).toBe(false)
    expect(mask.wrapper.isConnected).toBe(false)
    expect(maskWrappers()).toHaveLength(0)
    expect(maskStyles()).toHaveLength(0)
    expect(motionCtor).not.toHaveBeenCalled()
    expect(mask.motion).toBeNull()
  })

  it('第一次 show() 时挂载：wrapper 插入 body、样式注入 head、visible 生效、Motion 创建一次', () => {
    mask = new SimulatorMask()

    mask.show()

    expect(mask.mounted).toBe(true)
    expect(mask.wrapper.isConnected).toBe(true)
    expect(mask.wrapper.classList.contains('visible')).toBe(true)
    expect(maskWrappers()).toHaveLength(1)
    expect(maskStyles()).toHaveLength(1)
    expect(motionCtor).toHaveBeenCalledTimes(1)
  })

  it('复现：反复 show/hide 会重复插入节点或重复初始化 Motion —— 步骤 show、hide、淡出结束、再 show 两次；期望 始终只有一个 wrapper 与一份样式，Motion 只创建一次，hide 后节点保留仅去掉 visible', () => {
    mask = new SimulatorMask()

    mask.show()
    mask.hide()
    expect(mask.wrapper.isConnected).toBe(true)
    vi.advanceTimersByTime(HIDE_FADE_MS)
    expect(mask.wrapper.classList.contains('visible')).toBe(false)

    mask.show()
    mask.show({ showCursor: true })

    expect(mask.wrapper.classList.contains('visible')).toBe(true)
    expect(maskWrappers()).toHaveLength(1)
    expect(maskStyles()).toHaveLength(1)
    expect(motionCtor).toHaveBeenCalledTimes(1)
  })

  it('未挂载即 dispose() 安全：不抛错、不残留节点；dispose 后 show() 不再挂载', () => {
    mask = new SimulatorMask()

    expect(() => mask.dispose()).not.toThrow()
    mask.show()

    expect(mask.mounted).toBe(false)
    expect(maskWrappers()).toHaveLength(0)
    expect(maskStyles()).toHaveLength(0)
    expect(motionCtor).not.toHaveBeenCalled()
  })

  it('已挂载后 dispose() 移除 wrapper 与本实例样式', () => {
    mask = new SimulatorMask()
    mask.show()

    mask.dispose()

    expect(maskWrappers()).toHaveLength(0)
    expect(maskStyles()).toHaveLength(0)
  })
})