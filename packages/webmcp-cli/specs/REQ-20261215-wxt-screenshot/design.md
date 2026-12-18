# 设计：WXT 模式截取页面画面

## 模块

| 模块 | 职责 |
| --- | --- |
| `bridge/protocol.ts` | `BRIDGE_METHODS.BROWSER_SCREENSHOT` |
| `adapters/wxt-adapter.ts` | `screenshot(tabId?)`：发 `browser/screenshot`；`-32601` 改写为提示升级扩展的 `BridgeError`（码不变） |
| `mcp/server.ts` | tools 模式注册 `browser_screenshot`，把结果转成 `text` + `image` 内容块 |
| `commands/screenshot.ts` | 解析 `--tab`、`--out`，写文件，返回绝对路径 |
| `bin.ts` | WXT 手动分发加 `screenshot`；帮助文本 |

## 关键设计决策

| 决策 | 选定 | 理由 |
| --- | --- | --- |
| MCP 结果形态 | `text`（回执）+ `image` 内容块 | 把整个结果 stringify 进 `text` 会让 base64 作为文字再传一遍，模型拿到的是文本而不是图片 |
| 截图失败 | `isError: true` 的工具结果，不抛异常 | 失败码与说明（如「不要自动重试」）要原样交给模型 |
| 命令输出 | stdout 只有绝对路径，回执写 stderr | Agent 的 Bash 工具可以直接把 stdout 当路径传给读图工具；回执里的涂黑说明仍可见 |
| 写文件 | `open(..., 'wx', 0o600)` | `wx` 在路径已存在时失败（不跟随符号链接），不覆盖已有文件 |
| `--tab` 校验 | 只接受 `^[1-9]\d*$` | 现有 `toTabId` 用 `parseInt(...) \|\| undefined`，非法值会变成未指定，截图会落到目标 Tab |
| `-32601` | 在 adapter 改写提示，MCP 与命令共用 | 新 CLI 连旧扩展时只能靠这个错误码判断；扩展在握手时声明方法能力留待协议 2.1 |

## 约束

- 图片约 70 万字符，客户端入站帧上限 64 MiB，不分片。
- Claude Code、Codex 是否把 MCP `image` 内容块交给模型、能否接受这个尺寸，要用真实客户端验证；`--out` 文件路径不依赖客户端是否支持 MCP 图片。
