import { afterEach, describe, expect, it } from 'vitest'
import { frameOffset } from '../../../page-tools/a11y/frame'

afterEach(() => {
  document.body.innerHTML = ''
})

interface FrameBox {
  left: number
  top: number
  borderLeft: number
  borderTop: number
  paddingLeft: number
  paddingTop: number
}

/** 在 parentDoc 中插入一个 iframe：位置、边框宽度用 stub 给出（jsdom 没有布局），内边距用行内样式 */
function addFrame(parentDoc: Document, box: FrameBox) {
  const frame = parentDoc.createElement('iframe')
  frame.style.paddingLeft = `${box.paddingLeft}px`
  frame.style.paddingTop = `${box.paddingTop}px`
  parentDoc.body.append(frame)
  frame.getBoundingClientRect = () => ({ left: box.left, top: box.top }) as DOMRect
  Object.defineProperty(frame, 'clientLeft', { value: box.borderLeft })
  Object.defineProperty(frame, 'clientTop', { value: box.borderTop })
  return frame.contentDocument!
}

describe('frameOffset', () => {
  it('嵌套两层同源 iframe 时，逐层累加 iframe 的位置、边框与内边距', () => {
    // 横纵取不同的值，横向字段误用纵向数据时断言失败
    const outerDoc = addFrame(document, {
      left: 100,
      top: 50,
      borderLeft: 2,
      borderTop: 5,
      paddingLeft: 3,
      paddingTop: 7
    })
    const innerDoc = addFrame(outerDoc, {
      left: 10,
      top: 20,
      borderLeft: 1,
      borderTop: 6,
      paddingLeft: 4,
      paddingTop: 9
    })
    const el = innerDoc.createElement('button')
    innerDoc.body.append(el)

    expect(frameOffset(el)).toEqual({ x: 100 + 2 + 3 + 10 + 1 + 4, y: 50 + 5 + 7 + 20 + 6 + 9 })
  })

  it('当前文档里的元素偏移为 0', () => {
    const el = document.createElement('button')
    document.body.append(el)
    expect(frameOffset(el)).toEqual({ x: 0, y: 0 })
  })
})
