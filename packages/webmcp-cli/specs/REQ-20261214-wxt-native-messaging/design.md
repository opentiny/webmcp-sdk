# 设计：WXT 桥接改用 Native Messaging

## 模块

```mermaid
flowchart LR
  Agent[外部 Agent] -- shell / MCP stdio --> Client[host-client]
  Client -- 本机 socket --> Host[native-host]
  Host -- stdio --> Ext[浏览器扩展]
  Host --> Bash[bash-executor]
  Host --> Term[terminal-session]
  Install[install / doctor] -. 清单 / 包装脚本 / env.json .-> Host
```

| 文件（`src/bridge/`）     | 职责                                                                                                                                                     |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protocol.ts`             | 协议版本、host 名称、帧上限、方法名、错误码                                                                                                              |
| `frame.ts`                | 4 字节小端长度 + JSON 的编码与流式解码，解码器带单帧上限                                                                                                 |
| `paths.ts`                | `~/.robot-wxt`（可由 `ROBOT_WXT_HOME` 替换）下的运行目录、安装目录、环境快照路径；Windows 运行目录与命名管道名                                           |
| `native-host.ts`          | `NativeHost`：扩展握手、客户端连接、路由表、反向调用、大小检查、终端背压、`host/restart`、退出清理。输入输出流、运行目录与执行器可注入，单元测试直接驱动 |
| `host-client.ts`          | `discoverHosts`（读元数据、校验权限、探活、去重）、`selectHost`（目标匹配与报错）、`HostConnection`（握手、请求、进度、断线报错）                        |
| `host-env.ts`             | 环境快照的采集、过滤、保存与应用                                                                                                                         |
| `install.ts`              | `install`、`--refresh-env`、`doctor`                                                                                                                     |
| `adapters/wxt-adapter.ts` | `WxtBrowserAdapter` 按需连接并固定实例；CLI 与 MCP 共用                                                                                                  |
| `session.ts`              | `resolveSession`：按 §13 的顺序取会话标识与取值来源                                                                                                      |

## 关键决策

| 决策                 | 选定                                                                                                   | 备选与不选的理由                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| 角色判定             | 由通道决定：只有 stdio 上的 JSON-RPC 请求会被执行                                                      | 由消息字段声明角色：原方案中客户端冒充扩展的成因                                                          |
| 客户端发来的反向调用 | host 按方法前缀提前回 `-32600`                                                                         | 直接转给扩展由其回 `-32601`：结果一样不会执行，但提前拒绝让调用方看到明确的原因                           |
| 路由 `id`            | `<随机前缀>:<客户端编号>:<host 序号>`，原 `id` 记入待回表以还原值与类型                                 | 只用客户端编号：host 重启后编号重来，迟到的旧响应会送给新客户端                                           |
| 大消息               | 发往扩展前按 UTF-8 字节数检查，按来源报错、截断或拆分                                                  | 通用分片：当前能超限的只有请求参数与 bash 输出，分片还要处理重组内存与断线清理                            |
| bash 截断            | 每轮从较长字段尾部去掉「超出字节数 + 64」个字符，直到不超限                                            | 二分查找：序列化后每个字符至少 1 字节，按超出量截断几轮即收敛，代码更少                                   |
| 终端背压             | 以 `stdout.writableLength` 代替 WebSocket 的 `bufferedAmount`，沿用 `applyTerminalBackpressure` 的水位 | 不做背压：浏览器读取慢时 host 内存无上限增长                                                              |
| host 退出时的 bash   | `executeBash` 接受 `AbortSignal`，中止时杀命令所在的进程组；`tty: true` 时 Python helper 收到 `SIGTERM` 后结束 PTY 会话的进程组 | 不处理：bash 以独立进程组运行，host 退出后仍会存活                                                        |
| 控制消息的答复       | 带 `id` 的控制消息以 JSON-RPC 响应答复                                                                 | 另设 `*_ok` 类型：客户端要多一套等待逻辑                                                                  |
| 会话能力由谁声明     | 扩展在 `hello` 中声明，host 转交给客户端                                                               | host 声明：隔离由扩展执行，未实现会话的扩展会忽略 `client`，客户端却以为已隔离                            |
| 默认会话             | 读 Agent 客户端注入的会话变量，显式参数优先                                                            | 只认显式参数：Bash 工具两次调用之间不保留 `export` 的变量，Agent 每条命令都要带参数，实际都会落到共享会话 |
| 能力缺失             | 显式会话报 `-32067`；自动取得的会话提示后继续                                                          | 一律报错：新客户端搭配旧扩展时，所有带会话变量的 Agent 都无法使用                                         |
| host 的环境          | 启动时把 `env.json` 写入 `process.env`                                                                 | 只给 bash 用：宿主终端也需要终端里的 `PATH`                                                               |
| 安装方式             | `npm install --prefix ~/.robot-wxt/host/<版本>`                                                        | 复制 npx 缓存目录：缓存布局随 npm 版本变化，且依赖可能被提升到别处                                        |
| 清单写到哪些浏览器   | 浏览器数据目录已存在的才写                                                                             | 全部写：会为没装的浏览器创建目录                                                                          |
| MCP 固定实例         | 按 `instanceId` 固定；host 重启（升级）后同一扩展实例仍可连上                                          | 按 socket 或 PID 固定：升级重启后会被当作实例消失                                                         |

## 风险与已知限制

- **信任边界是同一操作系统用户。** 同用户的其他进程能连 socket，与原先能读 0600 Token 文件相同。
- **Windows 未实现安装与权限校验。** Node 不能为命名管道设置 DACL，名称随机且只写在用户自己的目录下；注册表与 `.bat` 包装脚本未实现。
- **扩展需同时升级。** 协议主版本为 `2`，旧扩展（WebSocket）与新 CLI 不能互通。
- **旧守护进程。** 升级后旧守护进程不会自动退出，但不影响 host；`doctor` 提示用户手动停止。
