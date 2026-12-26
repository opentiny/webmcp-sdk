# Spec：WXT 桥接改用 Native Messaging

## 元信息

- 状态：已实现（Windows 尚未在有界面的真机上验证，见 `tasks.md`）
- 主责包：`packages/webmcp-cli`
- 取代：`REQ-20260921-wxt-bridge-merge` 中的 WebSocket 传输、Token 鉴权、守护进程与 `token` / `stop` 命令；该 Spec 的 JSON-RPC 方法与参数继续有效。`REQ-20261110-host-terminal`、`REQ-20261204-multi-session-terminal` 的终端语义不变，只是承载通道从 WebSocket 换成 stdio；其中「新扩展连接替换旧连接」不再适用（每个扩展连接对应一个 host 进程），背压改按 stdout 的 `writableLength` 计算。

## 背景

WXT 模式原先由 CLI 在 `127.0.0.1:18999` 拉起守护进程，扩展与 CLI 客户端都以 WebSocket 连入，并用同一个预共享 Token 做 HMAC 握手：

- 扩展不验证端口上的进程，本机任意进程先占端口即可冒充守护进程。
- 连接角色（扩展或客户端）由对方自报，持 Token 的客户端可以声明自己是扩展，接收页面请求并让守护进程执行本机命令。
- Token 以明文出现在命令输出、命令行参数与守护进程派生的终端环境变量里。

改为浏览器的 Native Messaging 后，本机进程（下称 host）由浏览器按清单启动，只与清单 `allowed_origins` 中的扩展通信；CLI 与 MCP server（下称客户端）经 host 开放的本机 socket 连入。扩展一侧与客户端一侧是两条不同的通道，角色由通道决定，不再需要 Token。

## 范围

### In Scope

- `native-host`：浏览器启动的 host 进程。stdio 一侧对扩展，本机 socket 一侧对客户端；转发页面请求、执行扩展的反向调用、检查发往扩展的帧大小。
- 客户端：发现、校验与选择 host，断线即报错；CLI 命令与 MCP server 改用它。
- `install`：安装 host、写包装脚本与清单（Windows 另写注册表）、保存终端环境。`doctor`：输出安装与运行状态。
- 删除守护进程、Token、18999 端口与 `token`、`stop`、`daemon` 命令。

### Out of Scope

- `fs/*` 反向调用：CLI 从未实现，host 声明 `capabilities.fs: false`，收到时回 `-32601`。
- 分片传输：host → 扩展只做大小检查（§5），不切分大消息。
- 对每个新客户端弹确认：信任边界与原 Token 文件相同，都是同一操作系统用户。
- WebSocket 回退。
- Windows 命名管道的额外身份验证：沿用随机管道名与系统默认权限，其他普通用户不能写入。
- Windows 的 `.exe` 启动器：浏览器默认同样经 `cmd.exe` 启动 `.exe`，不能绕过对 `cmd.exe` 的限制。

## 契约

### 1. 组件与连接

| 组件                                                  | 启动方                                                          | 连接                                 |
| ----------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------ |
| host（`webmcp-cli --mode wxt native-host`，隐藏命令） | 浏览器，在扩展调用 `connectNative('com.opentiny.robot_wxt')` 时 | 对扩展：stdio；对客户端：本机 socket |
| 客户端（`--mode wxt` 的 CLI 命令、`--mode wxt mcp`）  | 外部 Agent                                                      | 连 host 的 socket                    |

每个浏览器 profile 中启用了桥接的扩展对应一个 host 进程。

### 2. 帧

扩展 ⇄ host 与客户端 ⇄ host 使用同一种帧：4 字节小端无符号长度，后接 UTF-8 编码的 JSON。

| 方向          | 单帧上限       | 超限处理          |
| ------------- | -------------- | ----------------- |
| host → 扩展   | 1,000,000 字节 | 见 §5             |
| 扩展 → host   | 64 MiB         | host 退出         |
| 客户端 → host | 64 MiB         | host 断开该客户端 |

### 3. 消息

载荷分两类：带 `type` 字段的控制消息，和 JSON-RPC 2.0 消息。

**扩展 ⇄ host**

| 方向        | 消息                                                                                                    | 字段与处理                                                                                                                                                                                                                                                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 扩展 → host | `{ type: 'hello' }`                                                                                     | `protocolVersion`、`extensionVersion`、`instanceId`、`browser.brands`、可选的 `capabilities`（`session: true` 表示扩展按会话隔离，§13）。必须是第一条消息，否则 host 退出                                                                                                                                                                               |
| host → 扩展 | `{ type: 'hello_ok' }`                                                                                  | `protocolVersion`、`hostVersion`、`capabilities`                                                                                                                                                                                                                                                                                                        |
| host → 扩展 | `{ type: 'hello_error' }`                                                                               | `reason: 'protocol_mismatch'`、`protocolVersion`、`hostVersion`。发出后 host 退出                                                                                                                                                                                                                                                                       |
| host → 扩展 | `{ type: 'clients' }`                                                                                   | `clients: { clientId, name, pid?, connectedAt }[]`。`hello_ok` 后发一次，之后每次客户端完成 `hello` 或断开时发                                                                                                                                                                                                                                          |
| 扩展 → host | `{ type: 'client/disconnect' }`                                                                         | `clientId`。host 断开该客户端                                                                                                                                                                                                                                                                                                                           |
| host → 扩展 | JSON-RPC 请求                                                                                           | 客户端的页面请求，`id` 改写为路由 `id`（§6），并写入 `client: { id, name, session? }`（§13）                                                                                                                                                                                                                                                            |
| 扩展 → host | JSON-RPC 响应、`notification/sub_agent_progress`                                                        | 按路由 `id`（进度用 `params.requestId`）送回发起的客户端                                                                                                                                                                                                                                                                                                |
| 扩展 → host | JSON-RPC 请求                                                                                           | 反向调用：`system/bash`、`system/pick_directory`、`terminal/open`、`terminal/input`、`terminal/resize`、`terminal/close`。其他方法回 `-32601`。`id` 须为字符串、有限数字或 `null`；其他值不执行，回 `{ id: null, error: { code: -32602 } }`，不回显原 `id`（沿用 `REQ-20261110-host-terminal` 用户故事 5 的错误码）。不带 `id` 的请求按通知处理，不执行 |
| host → 扩展 | JSON-RPC 响应、`notification/bash_output`、`notification/terminal_output`、`notification/terminal_exit` | 反向调用的结果与流式输出                                                                                                                                                                                                                                                                                                                                |

**客户端 ⇄ host**

| 方向          | 消息                                             | 处理                                                                                                                                                                                                                                                                                                        |
| ------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 客户端 → host | `{ type: 'hello' }`                              | `protocolVersion`、`name`、`pid`、可选的 `session`（§13）。host 回 `{ type: 'hello_ok', protocolVersion, hostVersion, capabilities, extension }`，`extension` 是扩展 `hello` 中的 `extensionVersion`、`instanceId`、`browser`。主版本不同时回 `{ type: 'hello_error', reason: 'protocol_mismatch' }` 并断开 |
| 客户端 → host | JSON-RPC 请求                                    | `hello` 之前，或方法以 `system/`、`terminal/`、`fs/` 开头时回 `-32600`，不执行、不转发；否则改写 `id` 后转给扩展                                                                                                                                                                                            |
| 客户端 → host | `{ type: 'host/restart', id }`                   | 只接受完成 `hello` 后带 `id` 的请求：`hello` 之前回 `-32600`，不带 `id` 时忽略。有活跃终端会话、运行中的 `system/bash`（已返回超时的不计入，即使进程未能结束）或等待扩展响应的页面请求时回 `-32062` 并继续运行；否则回 `{ ok: true }` 后退出                                                                |
| 客户端 → host | 其他带 `id` 的消息                               | 回 `-32600`                                                                                                                                                                                                                                                                                                 |
| host → 客户端 | JSON-RPC 响应、`notification/sub_agent_progress` | 只发给发起请求的客户端，`id` 与 `requestId` 还原为客户端的原值                                                                                                                                                                                                                                              |

host 对带 `id` 的控制消息以 JSON-RPC 响应答复（`{ jsonrpc: '2.0', id, result | error }`）。

### 4. 协议版本与能力

- 协议版本 `2.0.0`。扩展或客户端的主版本不同时 host 回 `hello_error`。
- `capabilities`：`{ fs: false, terminal: { maxSessions: 12 }, clientList: true }`。发给扩展的 `hello_ok` 另带 `shells`（§14）。发给客户端的 `hello_ok` 另带 `session`：扩展在 `hello` 中声明 `capabilities.session: true` 时为 `true`，否则为 `false`。

### 5. host → 扩展的大小检查

每条发往扩展的帧都按序列化后的 UTF-8 字节数检查 1,000,000 字节上限：

| 来源                                                       | 处理                                                              |
| ---------------------------------------------------------- | ----------------------------------------------------------------- |
| 客户端的页面请求                                           | 回该客户端 `-32060`，不转发                                       |
| `system/bash` 的结果                                       | 截断 `stdout` / `stderr` 尾部直到不超限，结果带 `truncated: true` |
| `notification/bash_output`、`notification/terminal_output` | 拆成多条通知，每条都是完整 JSON                                   |
| 其他反向调用结果                                           | 回扩展 `-32060` 错误响应                                          |

### 6. 路由

- host 启动时生成随机前缀，为每个客户端分配编号，把客户端请求的 `id` 改写为 `<前缀>:<客户端编号>:<序号>`（序号由 host 递增分配），原 `id` 记入待回表，回复时按原值与原类型还原。同一连接内请求 `id` 不得复用。
- 响应与进度按路由 `id` 找回客户端；路由 `id` 不在本 host 的待回表中（例如 host 重启前发出的请求）或客户端已断开时丢弃。
- 每条路由最长保留 10 分钟（内置客户端最长等待 180 秒）。到期时 host 删除路由，给客户端回 `-32000`（「等待扩展响应超时，操作是否已执行未知」），之后迟到的响应与进度丢弃。
- 只有 stdio 上收到的 JSON-RPC 请求会被当作反向调用执行。

### 7. 错误码

| 码       | 名称                    | 产生方     | 含义                                                              |
| -------- | ----------------------- | ---------- | ----------------------------------------------------------------- |
| `-32060` | `REQUEST_TOO_LARGE`     | host、扩展 | 单帧超过 §2 的上限                                                |
| `-32061` | `CONNECTION_LOST`       | 客户端     | 等待响应时与 host 的连接断开，操作是否已执行未知                  |
| `-32062` | `HOST_BUSY`             | host       | 有活跃终端、运行中的 bash 或等待中的页面请求，拒绝 `host/restart` |
| `-32063` | `BROWSER_NOT_CONNECTED` | 客户端     | 没有可用的 host                                                   |
| `-32064` | `BROWSER_AMBIGUOUS`     | 客户端     | 有多个 host 且未指定目标                                          |
| `-32065` | `BROWSER_NOT_FOUND`     | 客户端     | 指定的目标或会话已固定的实例不存在                                |
| `-32066` | `HOST_ACCESS_DENIED`    | 客户端     | 有运行中的 host，但 socket 拒绝当前进程连接                       |
| `-32067` | `SESSION_UNSUPPORTED`   | 客户端     | 显式指定了会话，但扩展未声明会话能力                              |

`-32000 REQUEST_TIMEOUT` 原先只由客户端在自己的等待超时时产生，现在 host 的路由保留时间到期（§6）时也产生。`-32050`～`-32053` 由扩展产生，含义不变。原 `-32051 EXTENSION_NOT_CONNECTED`（守护进程产生）随守护进程删除。

### 8. host 生命周期

- 收到扩展 `hello` 后才在运行目录写 `<pid>.sock` 与 `<pid>.json`，然后回 `hello_ok`。运行目录为 `~/.robot-wxt/run/`（0700），socket 为 0600；Windows 为随机名命名管道，元数据写在 `%LOCALAPPDATA%\robot-wxt\run\`（设置了 `ROBOT_WXT_HOME` 时为其下的 `run\`）。写入前删除 PID 已不存在的元数据与 socket。发布过程中退出（例如 `hello` 与无效帧在同一块到达）时删除已创建的 socket，不写元数据。
- stdin EOF、`SIGTERM`、`SIGINT`、`SIGHUP` 时结束全部终端会话与运行中的 bash，删除自己的 socket 与元数据后退出。bash 按命令所在的进程组结束（`tty: true` 的命令也一样，包括忽略 `SIGHUP` 的命令）；命令自行 `setsid` 或另建进程组的后代不在范围内。Windows 上用 `taskkill /T /F` 结束进程树；host 自身卡死时浏览器只能结束外层的 `cmd.exe`，host 进程会残留。
- 来自扩展的畸形帧使 host 退出；来自客户端的只断开该客户端。
- 启动时把 `~/.robot-wxt/host/env.json` 中的变量写入自身环境，`system/bash` 与宿主终端以此为基础。宿主终端在 macOS、Linux 上以登录式交互 shell（`-il`）启动。Windows 上的 shell 见 §14。
- 日志只写 stderr；stdout 只承载帧。

### 9. 客户端

- **连接前校验**（macOS、Linux）：运行目录属主是当前用户、是目录、权限不宽于 0700；socket 在运行目录内、属主是当前用户、是 socket、权限不宽于 0600。否则拒绝连接。
- **发现与选择**：只认 PID 存活、socket 可连通且已写元数据的 host，按 `instanceId` 去重（保留最新启动的）。目标来自 `--browser <值>` 或环境变量 `WEBMCP_BROWSER`，按 `instanceId`（完整值，或至少 4 个字符的前缀）或浏览器品牌名（不区分大小写的子串；品牌取去掉 GREASE 品牌与 `Chromium` 后的第一个，只剩 `Chromium` 时用 `Chromium`）匹配。前缀至少 4 个字符，避免 `ed` 这类短串同时命中 `instanceId` 前缀与品牌名：
  - 没有任何 host：`-32063`。存在旧版的 `~/.robot-wxt/bridge-token` 且没有 `~/.robot-wxt/host/install.json`（只用过 0.1.x）时，错误信息改为提示安装本机组件；扩展面板没有「复制安装命令」时，提示升级扩展或改用 `@opentiny/webmcp-cli@0.1`。
  - 没有可连通的 host，且至少一个 socket 的连接返回 `EPERM` 或 `EACCES`（Agent 沙箱拦截 Unix socket 时的常见表现）：`-32066`，错误信息写明运行目录与放行方式：macOS 上为 Claude Code 的 `sandbox.network.allowUnixSockets`；Linux / WSL2 上该设置不生效，提示经用户批准在沙箱外执行；Codex 为 `workspace-write` 模式下的 `sandbox_workspace_write.network_access`。Windows 上提示命令需与浏览器使用同一个用户，在沙箱中运行时经用户批准在沙箱外执行。
  - 指定了目标：唯一匹配则使用；没有匹配报 `-32065`，多个匹配报 `-32064`，不改选。
  - 未指定、只有一个 host：使用它；有多个：报 `-32064`，错误信息列出各候选的品牌与 `instanceId`。
- **断线**：连接断开时所有等待中的请求以 `-32061` 结束，客户端不自动重试。
- **命令行参数**：全局选项 `--mode`、`--browser`、`--session` 可写在命令前后，命令的选项写在命令之后，命令之前出现其他选项时报错；支持 `--name <值>` 与 `--name=<值>`：
  - 带值的选项缺值，或后面紧跟以 `--` 开头的参数（包括全局选项）时报错，不跳过中间的全局选项去取后面的参数（以 `--` 开头的值写成 `--name=<值>`）；显式空值（如 `--browser=`、`--user-data-dir=`）报错，不回退到环境变量或默认值；`--session=` 在使用会话的命令中按 §13 报 `-32602`。除 `--extension-id` 外，同一选项（含开关）出现两次报错。
  - 各命令只接受全局选项与自己的选项，未知选项与多余的位置参数报错：`install` 接受 `--extension-id`、`--user-data-dir`、`--package`、`--force`、`--refresh-env`；`doctor` 接受 `--user-data-dir`；`mcp` 接受 `--agent`；`state` 接受 `--tab`、`--json`；`run` 接受 `--tab` 与 `--json`，参数须是一个 JSON 对象；`agent run` 恰好一个指令，接受 `--max-steps`（1–20 的整数）、`--tab`、`--json`。`tabs`、`skills` 沿用原有解析。
  - `--tab` 须是安全整数范围内的十进制数字。
  - `state`、`run`、`agent run` 的参数在发现与连接 host 之前校验，参数错误不会被 `-32063` 掩盖，也不会发出请求。
- **MCP server**：启动时不连接 host，直接完成初始化与工具注册。第一次工具调用时发现并固定实例（按 `instanceId`），之后实例消失报 `-32065`，不改选；固定之前找不到 host 报 `-32063`，下次调用重新发现。扩展握手没有提供 `instanceId` 时，当前连接照常使用，连接断开后报 `-32065`，不重新选择。每次连接都核对元数据与握手 `hello_ok.extension` 中的 `instanceId`，不一致时关闭连接、报 `-32065`，不发请求。客户端名称取 MCP 客户端在 `initialize` 中声明的名称。

### 10. 安装

```
webmcp-cli --mode wxt install --extension-id <ID> [--extension-id <ID> ...] [--user-data-dir <目录>] [--force] [--package <npm 包规格>]
webmcp-cli --mode wxt install --refresh-env
```

- 把当前版本装到 `~/.robot-wxt/host/<版本>/`（`npm install --prefix`，默认包规格为 `@opentiny/webmcp-cli@<当前版本>`；`--package` 供本地验证指定 tarball）。不指向 npx 缓存。
- 写包装脚本 `~/.robot-wxt/host/native-host`：以安装时的 node 绝对路径执行该版本的 `dist/bin.js --mode wxt native-host`。
- 把清单 `com.opentiny.robot_wxt.json` 写入 Chrome、Chromium、Edge 的用户级 `NativeMessagingHosts` 目录（只写浏览器数据目录已存在的；都不存在时写 Chrome 的）。`--user-data-dir` 时只写 `<目录>/NativeMessagingHosts/`。`allowed_origins` 与已有清单合并；已有清单无法读取、不是有效的 JSON 或 `allowed_origins` 不是数组时报错，不覆盖该文件，也不写包装脚本。清单、包装脚本与 `install.json` 先写同目录的临时文件再改名替换。
- 已安装版本高于当前版本时不改包装脚本，只合并清单；`--force` 才降级。版本按 SemVer 2.0.0 的优先级比较（预发布标识逐段比较，数字段按数值）。npm 安装完成后、写包装脚本前重读 `install.json` 再比较一次。`install.json` 存在但无法解析时报错，加 `--force` 才覆盖。
- 包装脚本内容变化时，向运行中的每个 host 发 `host/restart`；未变化时，只向版本与包装脚本所指版本不同的 host 发送（上次安装中断后重跑时补发）。返回 `-32062` 的 host 在下次重连时使用新版本。发现 host 出错不影响安装结果，在输出中记为一次通知失败。
- 保存当前终端的 `PATH`、`LANG`、`LC_*` 到 `~/.robot-wxt/host/env.json`，`PATH` 去掉含 `/_npx/` 或 `node_modules/.bin` 的项。参数与已有清单校验通过后才写入。`--refresh-env` 只做这一步，输出也只报告环境快照；与 `--extension-id`、`--user-data-dir`、`--package`、`--force` 同时使用时报错。
- Windows 上的差异：
  - 包装脚本为 `native-host.cmd`（UTF-8 无 BOM、CRLF），先执行 `chcp 65001` 再出现含路径的内容；启动 node 与退出写在同一行，host 运行期间脚本被替换时不会执行新文件的内容。
  - 清单只有一份，位于 `~/.robot-wxt/host/com.opentiny.robot_wxt.json`。Chrome、Chromium、Edge 的 `HKCU\Software\…\NativeMessagingHosts\com.opentiny.robot_wxt` 默认值都写为该路径，不论浏览器是否已安装。键原先指向其他清单时，合并其中的 `allowed_origins`；该清单损坏时同样报错。
  - 注册表无法读取时在安装前报错，不写任何文件。任一浏览器的键不能确认不存在（无权访问、导出失败或 `reg.exe` 超时）都按无法读取处理。
  - 不支持 `--user-data-dir`（浏览器只查注册表），`install` 与 `doctor` 带该选项时报错。
  - 变量名不区分大小写，`Path` 保存为 `PATH`。
- 环境变量 `ROBOT_WXT_HOME` 可替换 `~/.robot-wxt`，`install` 把它写进包装脚本，供隔离验证。它只隔离安装文件与运行目录，不隔离浏览器登记：macOS 与 Linux 上需同时指定 `--user-data-dir`；Windows 上会改写当前用户的注册表键，并把验证用的扩展 ID 合并进之后的正式安装，需要使用单独的 Windows 用户或虚拟机。
- 安装完成后检测旧版残留并输出 §11 的提示，检测失败不影响安装结果；`--refresh-env` 不检测。

### 11. `doctor`

输出：安装的版本与包装脚本指向的 node、入口是否存在；各清单的位置、`path` 与 `allowed_origins`（Windows 上按注册表键查找，区分未登记、登记的清单不存在与注册表无法读取）；环境快照的保存时间；运行中的 host 及扩展信息；当前会话及其取值来源（§13）；旧守护进程（`~/.robot-wxt/daemon.pid`）是否仍在运行：按进程命令行确认是旧守护进程才提示可以结束；该 PID 已被其他进程复用时说明 PID 文件已过期；读不到该进程的命令行时说明不能确认；PID 文件存在但无法读取时说明原因，继续其余检查；旧版 Token 文件（`~/.robot-wxt/bridge-token`）仍存在时提示可以删除，并提示重新复制从旧版扩展得到的 MCP 配置，不输出文件内容。不结束任何进程，不删除文件。

### 12. 删除

`daemon`、`server`、`stop`、`token` 子命令与 `--token`、`--ws-port` 选项、18999 端口、Token 文件、PID 文件。执行已删除的命令时提示改用 `install`；旧版扩展的面板没有安装命令，所以已删除的命令与选项的提示都写明另一种处理：升级扩展，或改用 `@opentiny/webmcp-cli@0.1`。命令行出现 `--token`、`--ws-port`（含 `--name=<值>` 写法，位置不限）时，在连接 host、安装、写环境快照与 MCP 初始化之前报错退出；提示只含选项名，stdout、stderr 与日志都不包含参数值。

### 13. 会话

扩展按会话隔离外部 Agent 打开的 Tab、目标 Tab 与护栏授权，扩展侧契约见 TinyRobot 扩展的外部会话范围 Spec。本节规定客户端与 host 的部分。

- **取值顺序**：`--session <标识>`、环境变量 `WEBMCP_SESSION`（显式）；`CODEX_THREAD_ID`、`CLAUDE_CODE_SESSION_ID`、`DSH_SESSION_ID`（Agent 客户端注入，自动），自动取得的值加前缀 `codex:`、`claude-code:`、`dsh:`；MCP server 都没取到时每个进程生成 `mcp:<UUID>`；CLI 都没取到时不带会话，归入扩展的共享会话。
- **格式**：1–128 个字符，只含字母、数字与 `.` `_` `:` `-`。显式值不合法时报 `-32602`（`--session` 给出空值也算不合法，`WEBMCP_SESSION` 为空视为未设置）；自动取得的值不合法时跳过，取下一个来源。host 收到不合法的 `session` 时按未带处理。
- **host**：记录扩展 `hello` 的 `capabilities.session`，写入发给客户端的 `hello_ok.capabilities.session`；转给扩展的每个页面请求写入 `client: { id, name, session? }`，`id` 为 host 分配的客户端编号，`name`、`session` 取自客户端 `hello`，覆盖请求中的同名字段。
- **能力缺失**：客户端带了会话而 `hello_ok.capabilities.session` 不为 `true` 时，显式会话报 `-32067`、断开且不发请求；自动取得的会话在 stderr 提示一次，照常发送请求（扩展按共享会话处理）。
- 嵌套启动时子进程会继承外层客户端的会话变量，按上述顺序取值可能取到外层的标识；会话隔离只防误操作，接受这一偏差，由 `doctor` 显示取值来源。

### 14. Windows 上的反向调用

- **`system/bash`** 的可选参数 `shell` 指定执行命令的程序：`bash`、`pwsh`（PowerShell 7）、`powershell`（Windows PowerShell 5.1），缺省为 `bash`。host 在发给扩展的 `hello_ok.capabilities.shells` 中列出这台电脑可用的取值；macOS 与 Linux 上只有 `bash`（实际使用 `$SHELL`）。选择哪一种、按哪种语法写命令由扩展与模型决定。
  - 指定或缺省的 shell 不可用时不执行，回 `-32602` 并列出可用的 shell，不换用另一种：命令与扩展的风险判断都按指定 shell 的语法，`echo (Remove-Item …)` 这类文本在 bash 中是语法错误，在 PowerShell 中会执行删除。
  - bash 依次查找：`PATH` 中 `git.exe` 所在的 Git for Windows、常见安装目录、`PATH` 中其他 `bash.exe`；系统目录与 `WindowsApps` 下的 `bash.exe` 是 WSL 的启动器，不使用。
  - PowerShell 不加载用户配置，不改变执行策略；输出与传给外部程序的管道内容使用 UTF-8；最后一条语句成功时退出码为 0；失败时为最近一次外部程序的非零退出码，没有时为 1。命令可以用 `using`、`param` 或 `param` 的特性（如 `[CmdletBinding()]`）开头；这类命令在顶层语句失败后执行 `return` 时退出码为 0。
- **宿主终端**按同样的顺序查找 bash，找不到时使用 PowerShell。关闭终端时先用 `taskkill` 结束进程树，再不带信号参数关闭 node-pty；进程树已结束时，node-pty 不再按 PID 结束进程，避免 PID 被复用后误结束其他进程。
- **`system/pick_directory`** 的脚本以 UTF-8 输出路径；只有 `0x800704C7`（`ERROR_CANCELLED`）按取消处理，其他失败回 `-32002`。

`system/bash` 超时后，结束进程失败时也在约 3 秒内（另加 `taskkill` 自身最多两次、每次 3 秒的等待）返回 `-32001`，错误信息说明命令可能仍在运行。该规则适用于所有平台。Windows 上 Git Bash 启动的部分进程（如用 `&` 放到后台的命令）不在 Windows 进程树中，`taskkill /T` 结束不到，超时时同样返回这一说明。

## 验收标准（AC）

1. 当客户端发送 `system/`、`terminal/`、`fs/` 开头的方法，或 `type` 不被允许的带 `id` 消息时，host 应该回 `-32600`，不执行、不转发给扩展。
2. 当客户端请求改写后的帧超过 1,000,000 字节时，host 应该只回该客户端 `-32060`，扩展与其他客户端不受影响。
3. 当 `system/bash` 结果超限时，host 应该截断输出并置 `truncated: true`，发出的帧不超限；超限的 `bash_output` 拆成多条。
4. 当扩展回复的路由 `id` 不在待回表中（旧前缀或客户端已断开）时，host 应该丢弃；进度只发给发起请求的客户端，`id` 与 `requestId` 还原为原值（`1` 与 `"1"` 分别还原）；路由保留时间到期时客户端得到 `-32000`。
5. 当扩展 `hello` 的主版本不同时，host 应该回 `hello_error` 并退出，不写 socket 与元数据。
6. 当客户端完成 `hello` 或断开时，host 应该向扩展发送更新后的 `clients`；收到 `client/disconnect` 时断开对应客户端。
7. 当 host 有活跃终端会话或等待扩展响应的页面请求时，`host/restart` 应该得到 `-32062` 且 host 继续运行；空闲时得到成功并退出；未完成 `hello` 的连接发来的 `host/restart` 得到 `-32600`。
8. 当 host 的 stdin 关闭时，host 应该删除 socket 与元数据并退出；发布 socket 的过程中退出时，退出后运行目录中不留下该 host 的 socket 与元数据。
9. 当运行目录权限宽于 0700 时，客户端应该拒绝连接；socket 权限宽于 0600（包括 0700）时跳过该 host。
10. 当有多个 host 且未指定目标时，客户端应该报 `-32064` 并列出候选；指定的目标不存在时报 `-32065`，不改选。
11. 当客户端等待响应期间 host 退出时，请求应该以 `-32061` 结束且不自动重试。
12. 当浏览器在 MCP server 之后启动时，MCP 初始化应该成功，首次工具调用报 `-32063`，host 出现后的调用成功；固定实例消失后报 `-32065`；扩展没有提供 `instanceId` 时，连接断开后报 `-32065` 而不是改连其他浏览器；元数据与握手的 `instanceId` 不一致时报 `-32065` 且不发请求。
13. `install` 应该合并已有清单的 `allowed_origins`、不隐式降级（`0.2.0-alpha.10` 高于 `0.2.0-alpha.2`；npm 安装期间更高版本完成安装时保留更高版本），保存的 `PATH` 不含 `/_npx/` 与 `node_modules/.bin` 项；包装脚本未变时仍通知运行旧版本的 host 重启；已有清单损坏时报错并保留原文件，`install.json` 损坏时不加 `--force` 报错；参数错误时不改写 `env.json`。
14. 当 host 在运行而 socket 拒绝当前进程连接时，客户端应该报 `-32066`（不是 `-32063`），错误信息包含运行目录；Linux 上的提示不包含只在 macOS 生效的 `allowUnixSockets`。
15. 客户端应该依次取 `--session`、`WEBMCP_SESSION`、`CODEX_THREAD_ID`、`CLAUDE_CODE_SESSION_ID`、`DSH_SESSION_ID`，自动取得的值加客户端前缀；都没有时 CLI 不带会话，MCP server 每个进程生成不同的随机会话；显式值不合法时报 `-32602`。
16. 当扩展在 `hello` 中声明 `capabilities.session: true` 时，host 转给扩展的请求应该带 `client`，其中 `name`、`session` 取自客户端 `hello`。
17. 当客户端请求自带 `client` 字段时，扩展收到的 `client` 应该是 host 写入的值。
18. 当客户端显式指定了会话而扩展未声明会话能力时，客户端应该报 `-32067` 且不发出请求。
19. 当客户端的会话是自动取得的而扩展未声明会话能力时，客户端应该在 stderr 提示一次，请求照常发出。
20. `doctor` 应该显示当前会话与取值来源；没有会话时说明归入共享会话。
21. 当命令行带 `--token` 或 `--ws-port`（含 `=<值>` 写法）时，CLI 应该报选项已移除并以非零码退出，不连接 host、不启动 MCP server，输出与日志不包含该选项的值。
22. 当 `install` 的 `--user-data-dir` 后紧跟另一个选项、带值的选项与其后的参数之间夹着全局选项（如 `install --user-data-dir --browser edge /tmp/X`、`state --tab --mode wxt 12`）、`--browser=` 给出空值、同一选项出现两次、`run` 或 `agent run` 带未知选项或多余的位置参数时，CLI 应该报参数错误，且在没有浏览器时也先报参数错误而不是 `-32063`。
23. 当扩展的反向调用 `id` 为数组、对象或布尔值时，host 应该回 `id` 为 `null`、错误码 `-32602` 的响应，不执行命令；`id` 为 `null` 时照常执行。
24. 当执行已删除的命令或带已删除的选项时，提示应该包含升级扩展与改用 `@opentiny/webmcp-cli@0.1` 两种处理；只用过旧版 CLI 时 `-32063` 应该包含同样的处理，没有旧版 Token 文件或已安装本机组件时不包含。
25. 当旧守护进程仍在运行或旧版 Token 文件存在时，`install` 与 `doctor` 应该给出清理提示，不结束进程、不删除文件、不输出 Token；`install` 按安装完成后的状态提示。旧 PID 文件无法读取时，`install`、`--refresh-env` 与 `doctor` 应该照常完成，`install` 与 `doctor` 说明原因。
26. 当在 Windows 上执行 `install` 时，三个浏览器的注册表键应该指向同一份清单，清单合并已登记的 `allowed_origins`；路径含中文、空格与 `& % ! ^` 时包装脚本应该能启动 host；host 运行期间替换包装脚本，旧 `cmd.exe` 不应该执行新文件的内容。
27. 当 Windows 注册表或其中任一浏览器的键无法读取，或带 `--user-data-dir` 时，`install` 应该报错且不写任何文件。
28. 当在 Windows 上执行 `doctor` 时，应该按注册表报告各浏览器的清单，不查找 `.config` 目录。
29. 当 Windows 的环境变量名为 `Path` 时，环境快照应该保存 `PATH`，写回后只有一个该变量。
30. 当终端尚未就绪就被关闭时，Windows 上的 host 应该继续运行；关闭终端后不应该再按已结束的 PID 结束进程。
31. 当 `PATH` 只有 `System32` 与 `Git\cmd` 时，`system/bash` 应该使用 Git for Windows 的 bash。请求的 shell 不可用，或缺省时没有 bash，应该不执行命令并回 `-32602`，错误信息列出可用的 shell。
32. 当 Windows 文件夹选择器返回中文路径时应该原样返回；对话框失败时应该报错，不当作取消。
33. 当命令超时而进程结束不了，或 Windows 上仍有脱离进程树的进程占用输出时，`system/bash` 应该在 §14 的时限内返回 `-32001`，并说明命令可能仍在运行。
34. 当扩展握手时，`hello_ok.capabilities.shells` 应该列出这台电脑可用的 shell。
35. 当 Windows 上的请求指定 `pwsh` 或 `powershell` 时，应该按 PowerShell 语法执行；中文输出不乱码，外部程序的退出码原样返回，以 `using` 或 `param` 开头的命令能够执行，超时后结束命令启动的进程。

## 完成定义

- [x] `design.md`、`tasks.md` 已齐
- [x] AC1–AC35 有对应单元测试（见 `tasks.md`）并通过
- [x] 旧 Spec 与 `README.md`、`docs/` 中的 Token、端口、守护进程描述已更新
- [x] macOS 端到端验证通过（见 `tasks.md` T8）

### 与顺序批处理的兼容

`HostConnection.call` 发送 `page-agent-tool` 的 `tool/call` 前，将客户端响应截止时间（Unix 毫秒）写入 `toolArgs.dispatchDeadlineMs`，若调用方已提供更早的截止时间则保留较早值；其他工具及原始参数对象不变。SDK 按该绝对时间拒绝过期排队动作，批次失败和脚本失败保持非零退出码。
