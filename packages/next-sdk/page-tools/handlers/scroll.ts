import {
  canScroll,
  describeScrollContainer,
  dispatchWheel,
  findClippingAncestor,
  findLargestScrollContainer,
  findScrollableAncestor,
  getScrollInfo,
  pageElementFromPoint,
  waitForScrollEnd
} from '../utils/scroll'
import { beginAction, withSettleNote, type ActionSettleResult } from '../utils/network'
import { REF_ACTION_LABELS, withStateFields, type ActionContext } from '../context'

/** 纵向位置百分比：已滚过的距离占可滚动范围的比例 */
function positionPercent(info: { pixelsAbove: number; pixelsBelow: number }): number {
  const range = info.pixelsAbove + info.pixelsBelow
  return range > 0 ? Math.round((info.pixelsAbove / range) * 100) : 0
}

export async function performScroll(
  args: any,
  ctx: ActionContext,
  settleAction?: () => Promise<ActionSettleResult | undefined>,
  deadlineMs = Infinity,
  check = () => {},
  onDispatched = () => {},
  onDeadline = () => {}
) {
  const percent: number | undefined = args.percent
  if (args.down === undefined && args.right === undefined && percent === undefined)
    return ctx.errContent(`${REF_ACTION_LABELS.scroll}结果: 缺少滚动参数，需要提供 down、right 或 percent`)

  // 确定滚动目标：有 index 时滚动该元素或其最近的可滚动祖先；没有 index 且文档本身不能沿该方向滚动时，
  // 改为滚动视口中央所在的可滚动容器（后台管理布局、聊天窗口常把 body 设为 overflow:hidden，内容在内部面板里滚动）
  // percent 只按纵向定位
  const vertical = percent !== undefined || args.right === undefined
  const forward = vertical ? args.down : args.right
  const page = getScrollInfo(window)
  // percent 不区分方向：页面本身有纵向滚动范围就滚页面
  const pageCanMove =
    percent !== undefined
      ? !(page.atTop && page.atBottom)
      : vertical
        ? forward
          ? !page.atBottom
          : !page.atTop
        : forward
          ? !page.atRight
          : !page.atLeft
  let scrollTarget: Element | Window = window
  let containerNote = ''
  let indexEl: Element | null = null
  if (args.index !== undefined) {
    const resolved = await ctx.resolveRefOrError('scroll', args.index)
    check()
    if (!resolved.ok) return resolved.error
    indexEl = resolved.el
    const ancestor = findScrollableAncestor(resolved.el, vertical)
    if (ancestor) {
      scrollTarget = ancestor
      if (ancestor !== resolved.el) containerNote = `（滚动的是所在容器 ${describeScrollContainer(ancestor)}）`
    } else if (!pageCanMove && canScroll(resolved.el, vertical, true)) {
      // 祖先和文档都滚不动时，才滚动 overflow:hidden 的元素本身（轮播、自绘滚动条容器）
      scrollTarget = resolved.el
    }
  } else if (!pageCanMove) {
    const center = pageElementFromPoint(window.innerWidth / 2, window.innerHeight / 2)
    const container = findScrollableAncestor(center, vertical) ?? findLargestScrollContainer(vertical)
    if (container) {
      scrollTarget = container
      containerNote = `（页面本身不能滚动，滚动的是容器 ${describeScrollContainer(container)}）`
    }
  }
  const pageSize = scrollTarget === window ? window.innerHeight : (scrollTarget as Element).clientHeight

  // 滚动前快照
  const before = getScrollInfo(scrollTarget)
  const action = settleAction ? undefined : beginAction()
  const wheelOnly = percent === undefined && scrollTarget === window && !pageCanMove
  let smoothPending = false
  let deadlineLimited = false
  const scrollEvents = scrollTarget === window ? document : scrollTarget
  const onEnd = () => {
    smoothPending = false
  }

  try {
    if (percent === undefined && !wheelOnly && settleAction) {
      scrollEvents.addEventListener('scrollend', onEnd, { once: true })
    }
    if (percent !== undefined) {
      // 长列表的目标位置可能在几万像素之外，直接跳转，不播放平滑滚动动画。
      // 不传 behavior 时按 auto 处理，会沿用目标 CSS 的 scroll-behavior: smooth。
      // 目标位置按到上边缘的距离换算，再折回 scrollTop：向上溢出的容器 scrollTop 取值范围是 [-范围, 0]
      const offset = (Math.min(100, Math.max(0, percent)) / 100) * (before.pixelsAbove + before.pixelsBelow)
      scrollTarget.scrollTo({ top: Math.round(before.scrollY + offset - before.pixelsAbove), behavior: 'instant' })
    } else if (!wheelOnly && args.right !== undefined) {
      const pixels = args.pixels ?? 300
      scrollTarget.scrollBy({ left: args.right ? pixels : -pixels, behavior: 'smooth' })
    } else if (!wheelOnly) {
      const pixels = args.pixels ?? Math.round((args.numPages ?? 1) * pageSize)
      scrollTarget.scrollBy({ top: args.down ? pixels : -pixels, behavior: 'smooth' })
    }

    smoothPending = Boolean(settleAction && percent === undefined && !wheelOnly)
    onDispatched()
    // 等待滚动动画完成后再采集状态（scrollend + 超时兜底）。
    // percent 的 instant 跳转同步更新位置：位置变化时仍等 scrollend，让虚拟列表在 scroll 事件里渲染出新行；
    // 位置没变时浏览器不派发 scrollend，直接采集，不等满超时
    // 在同一批次预算内为合成线程已经排队的滚动帧预留清理时间。
    const nativeWait = Math.min(2000, Math.max(0, deadlineMs - Date.now() - (smoothPending ? 100 : 0)))
    if (!wheelOnly && (percent === undefined || Math.abs(getScrollInfo(scrollTarget).scrollY - before.scrollY) >= 1))
      await waitForScrollEnd(scrollTarget, nativeWait, () => {
        try {
          check()
          return false
        } catch {
          return true
        }
      })
    check()
    deadlineLimited = smoothPending && nativeWait < 2000
    // 位移按滚动结束时的位置计算：之后等待请求期间，页面重渲染可能再次改变滚动位置
    const moved = getScrollInfo(scrollTarget)
    // 滚动或滚轮常触发「加载更多」请求；派发滚轮时在 dispatchWheel 观察期内等待，否则在下方等待，整个流程只执行一次
    let settling: Promise<ActionSettleResult | undefined> | undefined
    const settle = () => (settling ??= settleAction ? settleAction() : action!.settle())

    // 文档和容器都不能原生滚动：在目标元素（或视口中央的元素）上派发合成滚轮事件，供自行处理滚轮的区域使用。
    // percent 没有方向和距离，无法换算成滚轮增量，不派发
    let wheelMsg = ''
    let wheelNote = ''
    if (
      percent === undefined &&
      scrollTarget === window &&
      Math.abs(moved.scrollY - before.scrollY) < 1 &&
      Math.abs(moved.scrollX - before.scrollX) < 1
    ) {
      const hit = indexEl ?? pageElementFromPoint(window.innerWidth / 2, window.innerHeight / 2)
      if (hit) {
        const clip = findClippingAncestor(hit, vertical)
        const size = clip
          ? vertical
            ? clip.clientHeight
            : clip.clientWidth
          : vertical
            ? window.innerHeight
            : window.innerWidth
        const amount = args.pixels ?? (vertical ? Math.round((args.numPages ?? 1) * size) : 300)
        const delta = forward ? amount : -amount
        // 持续观察 DOM 变化直到请求等待结束：滚轮处理函数常拦截事件并等请求返回后才渲染新内容
        const { prevented, mutated } = await dispatchWheel(
          hit,
          vertical ? { deltaY: delta } : { deltaX: delta },
          settle
        )
        check()
        // 命中的常是区域里的一行文字，同时写出所在的裁剪区域，便于模型定位
        const where =
          clip && clip !== hit
            ? `${describeScrollContainer(clip)} 内的 ${describeScrollContainer(hit)}`
            : describeScrollContainer(hit)
        const dispatched = `页面和容器都不能原生滚动，已向 ${where} 派发滚轮事件（${vertical ? 'deltaY' : 'deltaX'}=${delta}）`
        const edge = vertical ? (forward ? '底部' : '顶部') : forward ? '右边界' : '左边界'
        if (mutated) wheelMsg = `${dispatched}，页面内容有变化`
        else if (prevented) wheelMsg = `${dispatched}，页面拦截了滚轮事件，但内容没有变化，该区域可能已到达${edge}`
        else wheelNote = `；在${indexEl ? '该元素' : '视口中央的元素'}上派发滚轮事件后页面也没有变化`
      }
    }

    // 等请求返回、新内容渲染后再采集位置和状态；边界与当前位置按等待后的快照判断，加载出新内容后不会误报已到达底部
    const settleNote = await settle()
    check()
    const after = getScrollInfo(scrollTarget)

    const deltaY = Math.round(moved.scrollY - before.scrollY)
    const deltaX = Math.round(moved.scrollX - before.scrollX)
    const isHorizontal = !vertical
    const drift = Math.round(isHorizontal ? after.scrollX - moved.scrollX : after.scrollY - moved.scrollY)
    const driftNote = drift !== 0 ? `；等待页面更新期间滚动位置变化了 ${drift}px` : ''
    if (percent !== undefined) args = { ...args, down: deltaY >= 0 }

    let scrollMsg: string
    if (percent !== undefined && before.atTop && before.atBottom) {
      // 目标没有纵向滚动范围，百分比无从换算；报「已到达底部」会让 Agent 以为内容已经看完
      scrollMsg = '⚠️ 没有可按百分比定位的滚动区域（页面和容器都不能原生滚动）'
    } else if (percent !== undefined && Math.abs(deltaY) < 1) {
      // percent 没有方向，目标位置就是当前位置时不能套用「已到达底部 / 顶部」
      scrollMsg = `✅ 已在目标位置，未发生滚动${containerNote}`
    } else if (Math.abs(deltaY) < 1 && Math.abs(deltaX) < 1) {
      // 实际未发生位移，说明已到达边界
      if (isHorizontal) {
        scrollMsg = args.right ? '⚠️ 已到达右边界，无法继续向右滚动' : '⚠️ 已到达左边界，无法继续向左滚动'
      } else {
        scrollMsg = args.down ? '⚠️ 已到达底部，无法继续向下滚动' : '⚠️ 已到达顶部，无法继续向上滚动'
      }
      scrollMsg += containerNote
    } else {
      const axis = isHorizontal ? `水平滚动 ${deltaX}px` : `垂直滚动 ${deltaY}px`
      let boundary = ''
      if (isHorizontal) {
        if (args.right && after.atRight) boundary = '，已到达右边界'
        else if (!args.right && after.atLeft) boundary = '，已到达左边界'
      } else {
        if (args.down && after.atBottom) boundary = '，已到达底部'
        else if (!args.down && after.atTop) boundary = '，已到达顶部'
      }
      scrollMsg = `✅ ${axis}${boundary}${containerNote}`
    }

    // 附加位置信息（参考 page-agent getPageInfo 格式）
    const posInfo = isHorizontal
      ? `当前水平滚动位置: scrollX=${Math.round(after.scrollX)}px，左侧 ${after.pagesAbove.toFixed(1)} 屏，右侧 ${after.pagesBelow.toFixed(1)} 屏`
      : `当前滚动位置: scrollY=${Math.round(after.scrollY)}px，上方 ${after.pagesAbove.toFixed(1)} 屏，下方 ${after.pagesBelow.toFixed(1)} 屏，位置 ${positionPercent(after)}%`
    const scrollResult = wheelMsg
      ? `[滚动结果] ${wheelMsg}${driftNote}`
      : `[滚动结果] ${scrollMsg}${wheelNote}${driftNote}\n${posInfo}`

    return { scrollResult, settled: settleNote }
  } finally {
    // The queue must never be released while a native smooth-scroll animation is still running.
    scrollEvents.removeEventListener('scrollend', onEnd)
    if (smoothPending) {
      const stop = () => {
        const left = scrollTarget === window ? window.scrollX : (scrollTarget as Element).scrollLeft
        const top = scrollTarget === window ? window.scrollY : (scrollTarget as Element).scrollTop
        scrollTarget.scrollTo({ left, top, behavior: 'instant' })
        return `${left},${top}`
      }
      let previous = stop()
      // A compositor scroll update can already be queued when instant scrollTo cancels it.
      // Drain those frames while still owning the page lock, then stop at the observed position.
      for (let frame = 0; frame < 3 && Date.now() < deadlineMs; frame++) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.min(50, Math.max(0, deadlineMs - Date.now())))
          requestAnimationFrame(() => {
            clearTimeout(timer)
            resolve()
          })
        })
        const current = stop()
        if (frame > 0 && current === previous) break
        previous = current
      }
      // 动画未完成且本步用尽可用时间时，不把清理预留时间当作下一步的可用预算。
      if (deadlineLimited) onDeadline()
    }
    action?.dispose()
  }
}

export async function handleScroll(args: any, ctx: ActionContext) {
  const result = await performScroll(args, ctx)
  if ('content' in result) return result
  const mode = args.responseMode ?? 'diff'
  const stateResult = await ctx.buildBrowserStateResponse(mode)
  stateResult.content[0].text = withStateFields(stateResult.content[0].text, { scrollResult: result.scrollResult })
  return withSettleNote(stateResult, result.settled!)
}
