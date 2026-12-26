# Tiny Robot Chrome 扩展对接第三方 Agent 架构设计与实现方案

## 一、 背景与核心挑战

为了使第三方 AI Agent（如 Claude Desktop、Cursor、Cline、OpenAI Operator、本地终端 Agent 等）能够直接控制并协同浏览器的自动化操作，Tiny Robot 引入了基于标准 **MCP（Model Context Protocol）** 与 **Native Messaging 本机组件** 的双模融合架构。

在 Chrome Extension Manifest V3（MV3）环境下对接外部 Agent，面临以下四个核心架构挑战：

1. **MV3 Service Worker 生命周期限制**：Chrome MV3 下 Background 变为 Service Worker，若无持续事件流或网络通信，最长 30 秒即被浏览器强制挂起销毁。
2. **本机通道的身份边界**：外部进程与扩展之间需要一个本机通道。若通道是任何进程都能抢占的端口，或连接角色由对方自报，本机其他程序就能冒充扩展或冒充本机服务。因此改用浏览器的 Native Messaging：本机组件由浏览器按清单启动，只与清单登记的扩展通信；外部客户端经只有当前用户可访问的本机 socket 连入，角色由所在通道决定。
3. **多浏览器实例**：开发者常同时运行多个 Chromium 实例（如日常 Chrome 与 `wxt dev` 的独立 Profile）。每个启用了桥接的实例各有一个本机组件；有多个时客户端报错并列出候选，由调用方指定，避免指令落到错误的账号。
4. **脚本注入安全风险**：传统的任意 `execute_script` 具有极高注入风险。系统需将能力约束在标准化、受控的 WebMCP 工具及端侧自主规划子代理（Sub-Agent）闭环内。

---

## 二、 整体架构拓扑图

系统分为三层：**外部 Agent 接入层**、**本地中间件 CLI 桥接层**、以及 **Chrome 浏览器端侧扩展层**，支持**默认多工具模式（Tools 模式）**与**子 Agent 委托模式（Sub-Agent 模式）**灵活切换：

```mermaid
flowchart TB
    subgraph Layer1["外部 Agent 接入层 (Claude Desktop / Cursor / Cline / Agent CLI)"]
        direction LR
        subgraph ModeTools["模式 A: 细粒度工具调度 (默认 Tools 模式)"]
            AgentTools["主 Agent 亲自规划每一个动作<br/>• 单步调度页面原子工具<br/>• 细粒度标签页管理与导航"]
        end
        subgraph ModeAgent["模式 B: 高层任务委托 (mcp --agent 子代理模式)"]
            AgentSub["主 Agent 委托端侧自主闭环<br/>• 仅下发高层自然语言目标<br/>• 监听 progressToken 实时流式进度<br/>• 视觉截图与状态结果观测"]
        end
    end

    subgraph Layer2["本地 CLI 桥接层 (@opentiny/webmcp-cli)"]
        subgraph MCPServer["MCP Server (JSON-RPC over stdio)"]
            direction TB
            ModeRouter{"模式决策与工具收敛<br/>parseMcpServerMode"}
            ToolsSetFull["全量工具集: 10 Tools<br/>• browser_sub_agent_run<br/>• browser_state<br/>• browser_tool_call<br/>• browser_tabs_*<br/>• browser_skills_*"]
            ToolsSetAgent["收敛工具集: 2 Core Tools<br/>• browser_sub_agent_run<br/>• browser_state"]
            StaticResources["MCP Resources: 静态知识<br/>• skills://index: L1 技能清单索引<br/>• skills://name/detail: L2 SOP 规范"]
        end

        BridgeClient["host-client (发现与连接)<br/>• 读取 ~/.robot-wxt/run/ 下的元数据，校验目录 0700、socket 0600<br/>• 多个浏览器时报错并列出候选，--browser 指定<br/>• MCP 首次调用时才连接，并固定浏览器实例<br/>• 断线时等待中的请求以 -32061 结束，不自动重试"]
        NativeHost["native-host (浏览器启动的本机组件)<br/>• stdio 对扩展，本机 socket 对客户端<br/>• 改写请求 id 并路由响应与进度<br/>• 只执行来自扩展的 system/bash、terminal/*<br/>• 发往扩展的单帧不超过 1,000,000 字节"]
    end

    subgraph Layer3["Chrome 浏览器端侧扩展层 (tiny-robot-wxt)"]
        subgraph BrowserInstance["Chromium 浏览器实例 (每个启用桥接的扩展对应一个本机组件)"]
            BG["Background Service Worker (Native Messaging 端口与路由)<br/>• connectNative 端口存在期间 SW 不被回收<br/>• 只接受七个页面侧方法<br/>• Tabs 与 Skills 原生处理<br/>• runtime.connect 长连接端口感知 Sidepanel 存活，卸载时立即快速失败"]

            subgraph Sidepanel["Sidepanel 运行时环境 (Tiny Robot Runtime)"]
                direction TB
                BadgeControl["桥接面板 (WsBridgeStatusBadge)<br/>• 默认停用 (defaultEnabled: false)<br/>• 复制安装命令、列出并断开已连接的客户端"]
                WebmcpProxy["WebMCP Proxy (页面原子工具执行器)<br/>• 负责注入与调用页面端 WebMCP 工具"]
                PageAgent["Tiny Robot PageAgent (自主子代理内核)<br/>• 基于 ToolLoopAgent 的端侧自主规划<br/>• A11y 树检索 (searchTree) 与精准 DOM 操作<br/>• 实时回传 notification/sub_agent_progress 进度"]
            end
        end

        Page["前台目标网页 (DOM 树 / 页面 WebMCP / 可交互表单)"]
    end

    %% 连接关系
    AgentTools -.->|stdio: tools 模式| ModeRouter
    AgentSub ==>|stdio: agent 模式| ModeRouter

    ModeRouter -->|tools 模式| ToolsSetFull
    ModeRouter -->|agent 模式| ToolsSetAgent
    ModeRouter --- StaticResources

    ToolsSetFull --> BridgeClient
    ToolsSetAgent --> BridgeClient
    StaticResources --> BridgeClient

    BridgeClient <==>|本机 socket| NativeHost
    NativeHost <==>|Native Messaging stdio| BG
    BG <-->|runtime.connect 长连接端口 & 存活感知| Sidepanel

    Sidepanel -.->|原子工具执行| WebmcpProxy
    Sidepanel ==>|高层任务委托| PageAgent

    WebmcpProxy <-->|WebMCP 标准协议 / 脚本代理| Page
    PageAgent <==>|A11y 树观测 / click / fill / hover| Page
```

---

## 三、 核心机制实现详解

### 1. 本机组件由浏览器启动

- **安装**：用户在终端执行一次 `webmcp-cli --mode wxt install --extension-id <ID>`。命令把本机组件装到 `~/.robot-wxt/host/<版本>/`，写一个以绝对路径 node 启动它的包装脚本，并把 Native Messaging 清单（`com.opentiny.robot_wxt`）写入各浏览器的 `NativeMessagingHosts` 目录（Windows 上写一份清单，并登记到 Chrome、Chromium、Edge 的当前用户注册表键），`allowed_origins` 只列出登记的扩展 ID。
- **启动与保活**：扩展启用桥接后调用 `connectNative`，浏览器按清单启动本机组件并核对扩展 ID。端口存在期间 Service Worker 不被回收，不需要心跳；扩展停用桥接或浏览器退出时，本机组件收到 stdin 结束，结束终端会话、删除 socket 与元数据后退出。
- **Sidepanel 存活感知与未就绪拦截**：
  Sidepanel 挂载时通过 `browser.runtime.connect({ name: 'ws-bridge-sidepanel' })` 建立专有长连接通道。Background 监听 `port.onDisconnect`，在侧边栏关闭时立即让未决请求失败（`-32050`）。
- **默认停用**：`ws-bridge` 内置插件默认停用（`defaultEnabled: false`）。用户开启前，扩展不连接本机组件。

### 2. 角色由通道决定

- **扩展一侧**：只有浏览器核对过 ID 的扩展能连上 stdio。本机组件只执行这一侧发来的 `system/bash`、`system/pick_directory`、`terminal/*`。
- **客户端一侧**：CLI 与 MCP server 连接 `~/.robot-wxt/run/<pid>.sock`（目录 0700、socket 0600，连接前客户端检查属主与权限；Windows 上为随机名的命名管道，权限为系统默认）。客户端只能发页面请求；发送 `system/`、`terminal/`、`fs/` 开头的方法会收到 `-32600`，不执行、不转发。
- **路由**：本机组件把客户端请求的 `id` 改写为 `<随机前缀>:<客户端编号>:<序号>`，响应与 `notification/sub_agent_progress` 只送回发起的客户端并还原原 `id`。同一连接内请求 `id` 不得复用。扩展 10 分钟内没有回复时本机组件回 `-32000` 并丢弃迟到的响应；本机组件重启后前缀改变，旧请求迟到的响应同样被丢弃。
- **信任边界**：同一操作系统用户的其他进程可以连接 socket，与读取本地凭据文件的边界相同。扩展面板列出已连接的客户端，并可逐个断开。
- **协议版本**：握手双方携带 `protocolVersion`（当前 `2.0.0`），主版本不同时本机组件回 `hello_error` 并退出，扩展提示重新安装。

### 3. CLI / MCP 的连接方式

- **CLI 命令**：每条命令读取运行目录中的元数据，找到唯一的浏览器后连接；没有浏览器时立即返回 `-32063`，有多个时返回 `-32064` 并列出候选，用 `--browser` 或 `WEBMCP_BROWSER` 指定。本机组件在运行但 socket 拒绝当前进程连接（`EPERM` / `EACCES`，通常是 Agent 沙箱拦截）时返回 `-32066`，错误信息写明运行目录，并按平台给出放行方式（Claude Code 的 `allowUnixSockets` 只在 macOS 生效，Linux / WSL2 上请用户批准在沙箱外执行）。
- **会话**：客户端在握手时带上会话标识，依次取 `--session`、`WEBMCP_SESSION`，以及 Codex、Claude Code、dsh 注入的 `CODEX_THREAD_ID`、`CLAUDE_CODE_SESSION_ID`、`DSH_SESSION_ID`（加客户端前缀）；都没取到有效值时，MCP server 每个进程生成一个随机会话，其他命令不带会话、归入共享会话；需要隔离时为不同会话显式指定不同的标识。本机组件把 `client: { id, name, session? }` 写入转给扩展的请求，扩展按会话隔离 Tab 与护栏授权。扩展在握手中声明会话能力；未声明时，显式指定的会话报 `-32067`，自动取得的会话提示后按共享会话继续。
- **MCP server**：启动时不连接，浏览器晚于 Agent 打开也能初始化。第一次工具调用时连接并按扩展 `instanceId` 固定实例，之后该实例消失返回 `-32065`，不会改连其他浏览器。
- **单帧上限**：浏览器限制发往扩展的单条消息为 1 MiB。本机组件发送前检查：请求过大回 `-32060`，bash 结果截断并标记 `truncated`，流式输出拆成多条。

### 4. 逻辑 targetTab 语义与无干扰浏览

- `browser/tabs` 的 `switch` 操作默认仅维护后台的 `logicalTargetTabId`，**不强行切换**用户正在前台浏览的可见活动标签，避免破坏用户的工作流，并规避 Edge 侧边栏重新挂载导致的状态重置。
- 仅在显式传入 `activateVisible: true` 时才将标签页带到前台。

---

## 四、 消息传递时序图

### 时序图 1：本机组件启动与握手

```mermaid
sequenceDiagram
    autonumber
    participant BG as Background Service Worker
    participant Browser as 浏览器
    participant Host as native-host
    participant CLI as webmcp-cli (客户端)

    BG->>Browser: connectNative("com.opentiny.robot_wxt")
    alt 清单不存在或未登记本扩展 ID
        Browser-->>BG: onDisconnect: host not found / forbidden
        Note over BG: 面板提示复制安装命令
    else 清单有效
        Browser->>Host: 按清单启动包装脚本，stdio 接到端口
        BG->>Host: { type: "hello", protocolVersion: "2.0.0", instanceId, browser }
        alt 主版本不同
            Host-->>BG: { type: "hello_error" } 后退出
        else 版本兼容
            Host->>Host: 创建 ~/.robot-wxt/run/<pid>.sock 与 <pid>.json
            Host-->>BG: { type: "hello_ok", capabilities }
        end
    end

    CLI->>CLI: 读取 <pid>.json，校验目录与 socket 权限
    CLI->>Host: { type: "hello", name: "claude-code" }
    Host-->>CLI: { type: "hello_ok", extension }
    Host->>BG: { type: "clients", clients: [...] }
```

---

### 时序图 2：子代理端侧自主执行与流式进度回传（以打开百度输入框填充为例）

```mermaid
sequenceDiagram
    autonumber
    participant Agent as 外部主 Agent (Claude / Cursor)
    participant CLI as webmcp-cli (MCP Server)
    participant Host as native-host
    participant BG as Background Service Worker
    participant SP as Sidepanel (PageAgent 内核)
    participant Page as 目标页面 (百度)

    Agent->>CLI: tools/call: browser_sub_agent_run { instruction: "打开百度填充：我是超人" }<br/>_meta: { progressToken: "token-1" }
    CLI->>Host: JSON-RPC 请求 { method: "sub_agent/run", id: 1, params: { ... } }
    Host->>BG: 改写 id 为 "k9:3:1" 后转发

    alt Sidepanel 端口未连接或已卸载 (runtime.connect 毫秒级感知)
        BG-->>Host: 立即返回错误 {-32050, "Chrome 扩展尚未就绪，请确保 Chrome 扩展侧边栏已打开"}
        Host-->>CLI: 还原 id 后转回
        CLI-->>Agent: 快速失败报错，无需等待 15/30 秒超时
    else Sidepanel 已就绪
        BG->>SP: WS_BRIDGE_SIDEPANEL_REQUEST

        Note over SP,Page: 端侧 PageAgent 启动 ToolLoop 自主规划循环
        SP->>Page: 1. 读取页面无障碍树 (action: "browserState")
        Page-->>SP: 返回页面 ARIA 语义树 (含 textbox #14)

        opt 流式进度推送 (带有 progressToken)
            SP->>BG: WS_BRIDGE_PROGRESS { step: 1, message: "已定位百度搜索输入框..." }
            BG->>Host: notification/sub_agent_progress { requestId: "k9:3:1" }
            Host->>CLI: 只发给 3 号客户端，requestId 还原为 1
            CLI-->>Agent: MCP 协议通知: notifications/progress { progress: 1, total: 8 }
        end

        SP->>Page: 2. 聚焦输入框并填充文本 (action: "fill", index: 14, text: "我是超人")
        SP->>Page: 3. 搜索树节点校验变更 (action: "searchTree", query: "textbox")
        Page-->>SP: 确认 textbox 值为 "我是超人"

        SP-->>BG: WS_BRIDGE_SIDEPANEL_RESPONSE { success: true, data: "文本已成功填充到搜索框..." }
        BG-->>Host: JSON-RPC 成功响应 { id: "k9:3:1" }
        Host-->>CLI: 还原 id 为 1
        CLI-->>Agent: MCP 工具调用完成返回 (Task Completed)
    end
```

---

## 五、 协议报文样例

### 1. 握手报文

- **扩展 → 本机组件**（端口建立后第一条消息）：
  ```json
  {
    "type": "hello",
    "protocolVersion": "2.0.0",
    "extensionVersion": "1.4.0",
    "instanceId": "3f628c68-2b81-42cb-b46f-c1f0d3b6fcf0",
    "browser": { "brands": ["Chromium", "Google Chrome", "Not=A?Brand"] }
  }
  ```
- **本机组件 → 扩展**：
  ```json
  {
    "type": "hello_ok",
    "protocolVersion": "2.0.0",
    "hostVersion": "0.2.0",
    "capabilities": { "fs": false, "terminal": { "maxSessions": 12 }, "clientList": true, "shells": ["bash"] }
  }
  ```
  `shells` 是扩展执行本机命令时可以指定的 shell：`bash`、`pwsh`、`powershell`，Windows 上按实际安装情况列出。
- **客户端 → 本机组件**：`{ "type": "hello", "protocolVersion": "2.0.0", "name": "claude-code", "pid": 12345 }`，本机组件回 `hello_ok` 并附上扩展 `hello` 中的 `extensionVersion`、`instanceId`、`browser`。

完整的消息表与错误码见 [`specs/REQ-20261214-wxt-native-messaging/requirements.md`](../specs/REQ-20261214-wxt-native-messaging/requirements.md)。

### 2. 工具调用请求与响应（JSON-RPC 2.0）

- **请求报文（委托子代理任务）**：
  ```json
  {
    "jsonrpc": "2.0",
    "id": "1",
    "method": "sub_agent/run",
    "params": {
      "instruction": "打开百度填充：我是超人",
      "tabId": 1318349110,
      "maxSteps": 8,
      "progressToken": "token-xyz"
    }
  }
  ```
- **过程进度推送报文（Server -> Client 流式通知）**：
  ```json
  {
    "jsonrpc": "2.0",
    "method": "notification/sub_agent_progress",
    "params": {
      "requestId": "1",
      "progressToken": "token-xyz",
      "step": 1,
      "total": 8,
      "message": "正在获取页面状态并定位输入框..."
    }
  }
  ```
- **成功响应报文**：
  ```json
  {
    "jsonrpc": "2.0",
    "id": "1",
    "result": {
      "success": true,
      "status": "completed",
      "data": "文本\"我是超人\"已成功填充到百度搜索框（textbox #14 的值为\"我是超人\"）。",
      "stepsUsed": 4,
      "maxSteps": 8
    }
  }
  ```

---

## 六、 支持的标准化能力与模式收敛一览

| 类别 | MCP 方法 / 工具名 | 功能说明 | 默认 Tools 模式 | 子 Agent 模式 | 依赖组件 |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **子代理委托** | `browser_sub_agent_run` | 将高层长流程任务委托给扩展内 Tiny Robot 子代理端侧自主规划执行，支持 MCP progressToken 流式通知 | ✅ 暴露 | ✅ 暴露 | Sidepanel PageAgent |
| **页面状态** | `browser_state` | 快速采集当前标签页 URL、标题、所有打开页签及注入的 WebMCP 工具列表 | ✅ 暴露 | ✅ 暴露 | Background (3s 降级保护) |
| **原子工具调用** | `browser_tool_call` | 执行网页通过 WebMCP 标准暴露的受控原子工具（如 click、fill 等） | ✅ 暴露 | ❌（收敛） | Sidepanel 运行时 |
| **标签页管理** | `browser_tabs_*` | 细粒度控制标签页：`open`、`close`、`switch`、`back`、`forward` | ✅ 暴露 | ❌（收敛） | Background 原生极速处理 |
| **技能清单索引** | `browser_skills_list` | 检索扩展中已维护的所有 Skills 技能简短清单（极低 Token） | ✅ 暴露 | ❌（收敛） | Background 原生 |
| **技能详情读取** | `browser_skills_read` | 按需获取特定技能的完整 SOP 执行指令与规范契约 | ✅ 暴露 | ❌（收敛） | Background 原生 |
| **MCP Resource** | `skills://index` | 静态只读资源：技能清单索引（连接即可读，极低 Token 消耗） | ✅ 保留 | ✅ 保留 | Background 缓存 |
| **MCP Resource** | `skills://{name}/detail` | 静态只读资源：特定技能的完整 SOP 规则与执行指南 | ✅ 保留 | ✅ 保留 | Background 缓存 |

---

## 七、 验证范围

- **自动化测试**：`pnpm -F @opentiny/webmcp-cli test` 覆盖 Spec `REQ-20261214-wxt-native-messaging` 的验收标准，包括客户端发起的反向调用被拒、路由与进度只回到发起的客户端、单帧大小限制、浏览器选择与实例固定、安装与 `doctor`。
- **端到端**：在 macOS 上用 Playwright Chromium、扩展生产构建与 `pnpm pack` 的包验证过安装与清单、启用插件后本机组件启动、目录与 socket 权限、CLI 与 MCP 调用、扩展反向调用 bash、大输出截断、客户端列表、关闭浏览器后本机组件退出。终端会话、`host/restart` 与多浏览器只有单元测试覆盖（见 Spec `tasks.md` T8）。
- **工具模式**：默认暴露全量工具；`webmcp-cli --mode wxt mcp --agent` 收敛为子代理委托与状态查询两个工具。
- **多浏览器**：不按窗口焦点路由。只有一个浏览器时直接使用；有多个时返回 `-32064` 并列出候选，用 `--browser` 或 `WEBMCP_BROWSER` 指定；MCP server 固定首次连接的实例，实例消失后返回 `-32065`。
