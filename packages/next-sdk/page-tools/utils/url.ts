/**
 * 发给模型的地址（请求地址、iframe 来源）：查询串、hash、用户信息与路径参数常包含 token、签名或会话标识，不能发给模型。
 * 不带用户信息的同源地址只保留路径，其他地址保留 origin + 路径，超过 80 个字符时截断；删去内容的位置标出 `…`，
 * 让模型知道这不是完整地址。
 * 只接受绝对地址：相对地址要按发出请求时的 base URL 解析，输出时的页面地址可能已经不同，按无法解析处理
 */
export function displayUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    // 原文在查询串之前也可能带用户信息，不输出原文的任何部分
    return '[无效地址]'
  }
  // data: 的路径就是内容本身，blob: 的路径内嵌另一个地址
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return `${parsed.protocol}…`
  // 路径参数常带会话标识（;jsessionid=…）；`;` 后为空时没有删去内容，不加标记
  const path = parsed.pathname.replace(/;[^/]+/g, ';…')
  const hasUserInfo = Boolean(parsed.username || parsed.password)
  const origin = hasUserInfo ? `${parsed.protocol}//…@${parsed.host}` : parsed.origin
  // origin 不含用户信息：同源地址只输出路径时，用户信息的省略无处标记
  let shown = parsed.origin === location.origin && !hasUserInfo ? path : origin + path
  if (shown.length > 80) shown = `${shown.slice(0, 79)}…`
  return shown + (parsed.search ? '?…' : '') + (parsed.hash ? '#…' : '')
}
