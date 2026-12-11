/**
 * 发给模型的地址（请求地址、iframe 来源）：查询串、hash 与用户信息常包含 token 或签名，不能发给模型。
 * 同源地址只保留路径，跨域地址保留 origin + 路径，超过 80 个字符时截断
 */
export function displayUrl(url: string): string {
  let shown: string
  try {
    const parsed = new URL(url, location.href)
    shown = parsed.origin === location.origin ? parsed.pathname : parsed.origin + parsed.pathname
  } catch {
    shown = url.split(/[?#]/)[0]
  }
  return shown.length > 80 ? `${shown.slice(0, 77)}...` : shown
}
