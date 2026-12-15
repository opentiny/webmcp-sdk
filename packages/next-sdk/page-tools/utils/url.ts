/**
 * 发给模型的地址（请求地址、iframe 来源）：查询串、hash、用户信息与路径参数常包含 token、签名或会话标识，不能发给模型。
 * 同源地址只保留路径，跨域地址保留 origin + 路径，超过 80 个字符时截断；删去内容的位置标出 `…`，
 * 让模型知道这不是完整地址
 */
export function displayUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url, location.href)
  } catch {
    // 原文在查询串之前也可能带用户信息，不输出原文的任何部分
    return '[无效地址]'
  }
  // data: 的路径就是内容本身，blob: 的路径内嵌另一个地址
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return `${parsed.protocol}…`
  // 路径参数常带会话标识（;jsessionid=…）
  const path = parsed.pathname.replace(/;[^/]*/g, ';…')
  const origin = parsed.username || parsed.password ? `${parsed.protocol}//…@${parsed.host}` : parsed.origin
  let shown = parsed.origin === location.origin ? path : origin + path
  if (shown.length > 80) shown = `${shown.slice(0, 79)}…`
  return shown + (parsed.search ? '?…' : '') + (parsed.hash ? '#…' : '')
}
