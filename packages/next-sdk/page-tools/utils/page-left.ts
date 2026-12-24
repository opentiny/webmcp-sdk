import { REF_ACTION_LABELS, type ActionContext } from '../context'
import { displayUrl } from './url'

const MAX_LISTED_WRITES = 3

/**
 * 动作执行期间页面离开时返回给模型的说明：只写已确认的事实和检查范围，没有观察到的内容省略，不建议下一步操作。
 */
export function describePageLeft(actionName: string, action: ActionContext['currentAction']): string {
  const parts = [describeProgress(actionName, action)]
  const { leavingTo, writeRequests: writes } = action?.observed() ?? { writeRequests: [] }
  if (leavingTo) parts.push(`，跳转目标 ${displayUrl(leavingTo)}`)
  parts.push('。')
  if (writes.length > 0) {
    const more = writes.length > MAX_LISTED_WRITES ? `，另有 ${writes.length - MAX_LISTED_WRITES} 项不同的请求未列出` : ''
    parts.push(`期间发出的请求：${writes.slice(0, MAX_LISTED_WRITES).join('、')}${more}。`)
  }
  parts.push('新页面的内容未检查，原页面的 #N 编号在新页面中无效。')
  return parts.join('')
}

function describeProgress(actionName: string, action: ActionContext['currentAction']): string {
  if (actionName === 'executeJavascript') return '脚本已开始执行，返回结果前当前页面已离开'
  // hover 不登记动作，与只读动作一样只能确认没有返回结果
  if (actionName === 'hover' || !(actionName in REF_ACTION_LABELS)) return `${actionName} 返回结果前当前页面已离开`
  const label = REF_ACTION_LABELS[actionName as keyof typeof REF_ACTION_LABELS]
  if (!action) return `${label}尚未执行，当前页面已离开`
  if (action.performed) return `${label}已执行，当前页面随后离开`
  // click 在派发鼠标按下、抬起等事件前标记为已执行，此前只移动了光标
  return actionName === 'click' ? `${label}尚未执行，当前页面已离开` : `${label}已开始，尚未完成，当前页面已离开`
}
