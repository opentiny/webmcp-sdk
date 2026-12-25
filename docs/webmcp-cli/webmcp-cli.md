# CLI 使用指南

## 概述

`@opentiny/webmcp-cli` 是一个命令行工具，能帮你用命令控制 Chrome 浏览器。你告诉它"打开某个网页"，它就会自动打开页面、注入一套 AI 能用的工具，让 AI 像人一样操作网页——点击按钮、填写表单、滚动页面。

简单说：**它把任何网页变成 AI 可以遥控的"提线木偶"**。

## 适用场景

假设你想让 AI 帮你在百度搜索、在掘金发文章、在 Excalidraw 画图。传统做法是修改网站源码，但百度的代码你改不了。

`webmcp-cli` 换了个思路——不改网站代码，而是在页面加载时自动注入一套操作工具（叫 `page-agent-tool`）。AI 通过命令行调用这套工具，就能点击、输入、滚动，就像人在操作一样。

它还内置了一些网站的专属工具（比如百度的搜索工具、掘金的发文章工具），用起来比模拟鼠标更可靠。

## 两种连接方式

CLI 支持两种连接浏览器的方式，用全局参数 `--mode` 切换（也可设置环境变量 `WEBMCP_MODE=wxt`）：

```bash
webmcp-cli <命令>              # CDP 直连模式（默认，等价于 --mode cdp）
webmcp-cli --mode wxt <命令>   # WXT 扩展桥接模式
```

### 方式一：CDP 直连（默认）

CLI 基于 Puppeteer，通过 **CDP（Chrome DevTools Protocol）** 直接连接或启动一个**独立的 Chrome 实例**：

1. **启动浏览器**：CLI 探测本地 `9222` 调试端口（可用 `WEBMCP_CDP_PORT` 改端口），没有就自动拉起一个 Chrome，使用独立的用户目录（默认 `~/.webmcp_chrome_profile`），跟你日常浏览器隔离，多次打开之间 Cookie 和登录状态可以保留。**若端口上已有 Chrome 在监听，CLI 会直接接管该实例**——包括它的标签页与登录态，隔离仅对 CLI 自行启动的浏览器成立
2. **注入工具**：每次页面加载好时，CLI 自动注入 `page-agent-tool` 和 WebMCP 运行环境（polyfill）。对于有专属工具的网站，还会注入对应的领域工具
3. **命令转发**：AI 调用 `run` 命令时，CLI 通过 CDP 协议把请求转发到页面内执行，拿到结果后返回给 AI

特点：**无需安装任何扩展、全自动、可无头运行**（`WEBMCP_HEADLESS=1`），适合自动化脚本、批量任务、CI 回归测试。CLI 自行启动的独立实例**不复用你日常浏览器的登录态**——需要登录的网站得在这个独立实例里重新登录。

> [!WARNING]
> 如果你手动以 `--remote-debugging-port=9222` 启动了日常 Chrome，CLI 会接管它，自动化即可访问该浏览器的所有标签页与登录态。要保持隔离，请让 CLI 自行启动浏览器，或为调试实例使用独立的用户目录。

### 方式二：WXT 扩展桥接（`--mode wxt`）

CLI 经**本机组件**连接 **TinyRobot AI 助手扩展（robot-wxt）**，由扩展操控你**正在使用的真实浏览器**：

```
webmcp-cli ──本机 socket──→ 本机组件（浏览器启动） ──Native Messaging──→ TinyRobot AI 助手扩展 ──→ 真实浏览器页面
```

1. **一次安装**：在终端执行扩展面板复制的安装命令（`install --extension-id <扩展 ID>`），把本机组件登记到浏览器的 Native Messaging 清单
2. **浏览器启动本机组件**：扩展启用桥接后，浏览器按清单启动本机组件，并只允许清单登记的扩展连接；不监听网络端口，也不需要配对凭据
3. **扩展执行**：CLI 命令经本机组件发给扩展，由扩展注入/调用页面工具，结果原路返回

特点：**完美继承你日常浏览器的登录态、Cookie 和企业内网 SSO 会话**，告别验证码和重新登录（外部 Agent 只操作自己打开的标签页，不操作你已打开的标签页）；还支持把复杂任务整包委托给扩展内的 Tiny Robot 子代理自主执行（`agent run`）。代价是需要用户先安装并启用 TinyRobot AI 助手扩展。

### 两种模式对比

| 对比项 | CDP 直连（默认） | WXT 扩展桥接（`--mode wxt`） |
| :--- | :--- | :--- |
| 连接方式 | Puppeteer + CDP 调试协议 | 本机组件（Native Messaging）+ TinyRobot AI 助手扩展 |
| 浏览器实例 | 自动启动独立 Chrome（独立 profile）；若 9222 端口已有实例则直接接管 | 复用用户正在使用的真实浏览器 |
| 登录态 / Cookie | CLI 自启实例不复用日常浏览器数据；接管已有实例时继承其登录态 | 完整继承（含内网 SSO） |
| 前置条件 | 本机有 Chrome 即可 | 需安装并启用 TinyRobot AI 助手扩展，并执行一次安装命令 |
| Tab ID 格式 | 32 位 UUID 字符串（如 `2EA73ED3...`） | 纯数字（Chrome Tab ID，如 `1024`） |
| 指定标签页参数 | `-t <tabid>`（`state` / `run`） | `--tab <id>`（`state` / `run`；`tabs` 子命令用位置参数传 Tab ID） |
| 无头 / CI | 支持（`WEBMCP_HEADLESS=1`） | 不适用（依赖真实浏览器） |
| 子代理委托 `agent run` | 不支持 | 支持 |
| 扩展 Skills 查询 `skills` | 不支持 | 支持 |
| 剪贴板命令 `clipboard` | 支持 | 不支持（扩展原生处理） |
| 典型场景 | 自动化脚本、批量提取、CI 测试 | 需要真实登录态的业务系统、内网运维 |

> [!TIP]
> 怎么选：**要登录态选 WXT，要全自动选 CDP**。遇到验证码、扫码登录、内网 SSO 时，切到 `--mode wxt` 让扩展用你已登录的浏览器干活。

## 安装

```bash
# 全局安装（发布后）
npm install -g @opentiny/webmcp-cli
# 或
pnpm add -g @opentiny/webmcp-cli

# 本地开发联调（在项目 packages/webmcp-cli 目录下）
npm run build
# 或
pnpm build

# 本地全局安装，确保可在终端直接使用 webmcp-cli 软链接
npm install -g .
# 或
pnpm link --global
```

安装后在终端输入 `webmcp-cli` 就能用了。

## 命令一览

**两种模式通用**的命令：

| 命令 | 干什么用的 | 例子 |
| :--- | :--- | :--- |
| `tabs open <url>` | 打开一个网页 | `webmcp-cli tabs open "https://baidu.com"` |
| `tabs close <tabid>` | 关掉某个标签页 | `webmcp-cli tabs close ABC123` |
| `tabs switch <tabid>` | 切到某个标签页 | `webmcp-cli tabs switch ABC123` |
| `tabs back` / `forward` | 后退 / 前进 | `webmcp-cli tabs back` |
| `state` | 看看浏览器现在啥情况 | `webmcp-cli state` |
| `run <工具名> '<参数>'` | 让页面执行某个操作 | `webmcp-cli run page-agent-tool '{"action":"click","index":5}'` |
| `mcp` | 以标准 MCP Server 方式启动（stdio） | `webmcp-cli mcp` |

**CDP 模式专属**：

| 命令 / 参数 | 干什么用的 |
| :--- | :--- |
| `clipboard <内容>` | 把内容写入系统剪贴板 |
| `state -t <tabid>` / `run ... -t <tabid>` | 指定标签页（UUID 字符串） |
| `run ... -f <file>` | 从 JSON 文件读取整个参数 |
| `-w, --workspace <路径>` | 指定浏览器用户数据目录（默认 `~/.webmcp_chrome_profile`） |
| `--ignore-certificate-errors` | 关闭受控浏览器的 HTTPS 证书校验 |

**WXT 模式专属**：

| 命令 / 参数 | 干什么用的 |
| :--- | :--- |
| `agent run "<指令>"` | 委托扩展内 Tiny Robot 子代理自主执行高层任务 |
| `skills list` / `skills get <name>` | 查询 / 读取扩展中注册的业务技能 |
| `install --extension-id <ID>` | 安装本机组件并授权扩展（可重复 `--extension-id`；`--user-data-dir <目录>` 只写该 profile） |
| `install --refresh-env` | 重新保存当前终端的 `PATH`、`LANG`，供扩展执行本机命令时使用 |
| `doctor` | 检查本机组件的安装、清单与运行状态 |
| `state --tab <id>`、`run <tool> '<json>' --tab <id>` | 指定标签页（纯数字 Chrome Tab ID；`run` 的 `--tab` 写在 JSON 前后均可） |
| `--browser <品牌或 instanceId>` | 多个浏览器同时连接时指定目标（也可设置环境变量 `WEBMCP_BROWSER`） |
| `--session <标识>` | 指定外部会话（也可设置环境变量 `WEBMCP_SESSION`）。不指定时依次读取 `CODEX_THREAD_ID`、`CLAUDE_CODE_SESSION_ID`、`DSH_SESSION_ID`；都没取到有效 ID 时，普通命令使用共享会话，MCP Server 每个进程用一个随机会话。扩展支持会话隔离时，不同会话互相看不到对方打开的 Tab；需要隔离时，为不同会话显式指定不同的标识。扩展不支持时，自动取得的会话提示一次后共用 Tab，显式指定的会话报 `-32067`。`doctor` 显示当前会话及来源 |
| `--json` | 输出纯 JSON 格式（便于程序解析） |

## CDP 模式命令详解

以下命令默认走 CDP 直连模式，无需额外参数。

### tabs —— 管理标签页

跟你在浏览器里操作标签页一样，只不过用命令行：

```bash
# 打开网页（自动注入 AI 操作工具）
webmcp-cli tabs open "https://github.com/opentiny/tiny-vue"

# 关闭指定标签页（tabid 从 state 命令获取，UUID 字符串）
webmcp-cli tabs close <tabid>

# 切到指定标签页
webmcp-cli tabs switch <tabid>

# 后退 / 前进（不传 tabid 就操作当前页）
webmcp-cli tabs back
webmcp-cli tabs forward
```

> [!TIP]
> 打开自签名、证书过期或主机名不匹配的站点报 `net::ERR_CERT_*` 时，加上全局参数 `--ignore-certificate-errors`（或设置环境变量 `WEBMCP_IGNORE_CERTIFICATE_ERRORS=1`）。默认仍校验证书。该开关对 CDP 模式连接的受控浏览器生效，**包括通过 CDP 端口接管的已有 Chrome**；CLI 新拉起的 Chrome 会在进程退出前保持该设置。仅 CDP 模式有效。

### state —— 查看浏览器状态

`state` 告诉你当前浏览器的状态：打开了哪些标签页、当前页面的 URL 和标题、页面上有哪些工具可以用。

> [!IMPORTANT]
> `state` **不返回页面内容**（DOM 元素）。它只告诉你"页面上有哪些工具可用"。要获取页面上的按钮、输入框等具体元素，需要用下面的 `run page-agent-tool` 命令。

```bash
webmcp-cli state
webmcp-cli state -t <tabid>   # 查看指定标签页
```

返回长这样：

```json
{
  "url": "https://www.baidu.com/",
  "title": "百度一下，你就知道",
  "activeTabid": "2EA73ED323E46E5E108D4E46DA4E4AA7",
  "webmcpTools": [
    { "name": "page-agent-tool" },
    { "name": "baidu_search" }
  ],
  "tabs": [
    { "tabid": "2EA73ED3...", "title": "百度一下", "url": "https://www.baidu.com/" }
  ]
}
```

- **`url` / `title`**：当前页面的网址和标题
- **`webmcpTools`**：这个页面上可用的工具列表。每个页面都会有 `page-agent-tool`，某些网站还有专属工具
- **`tabs`**：所有打开的标签页，每个有个唯一 ID（`tabid`），操作指定标签页时要用
- **`activeTabid`**：当前活跃标签页的 ID

### run —— 执行页面工具

`run` 是最核心的命令——让页面上的某个工具执行操作。

```bash
webmcp-cli run <工具名> '<JSON 参数>' [-t tabid]
```

**JSON 参数的引号规则**（不同终端不一样，踩坑重灾区）：

| 终端 | 写法 | 例子 |
| :--- | :--- | :--- |
| **Bash**（推荐） | 单引号包裹，里面正常双引号 | `'{"action": "click", "index": 5}'` |
| **CMD** | 双引号包裹，里面的双引号要转义 | `"{\"action\": \"click\", \"index\": 5}"` |
| **PowerShell** | 单引号包裹，里面正常双引号 | `'{"action": "click", "index": 5}'` |

> [!WARNING]
> 如果控制台报错 `参数不是有效的 JSON`，99% 是引号格式不对。对照上面的表检查一下。

**从文件读取参数**：如果参数很长（比如文章正文），可以用 `-f` 从文件读取：

```bash
webmcp-cli run create_article -f ./article-args.json
```

也可以在 JSON 里用占位符引用文件内容：

```bash
# 直接读取文件文本
webmcp-cli run create_article '{"title":"标题","content":"@file:./article.md"}'

# 读取文件并 Base64 编码（某些平台需要）
webmcp-cli run create_article '{"title":"标题","content":"@base64file:./article.md"}'
```

### clipboard —— 写系统剪贴板

```bash
webmcp-cli clipboard "需要复制的内容"
```

> [!NOTE]
> 该命令仅 CDP 模式提供。读取剪贴板可以用 `page-agent-tool` 的 `clipboard` 动作（见下文）；WXT 模式下剪贴板由扩展原生能力处理。

## WXT 扩展桥接模式详解

### 前置准备：安装扩展与本机组件

> [!IMPORTANT]
> 本节适用于 webmcp-cli 0.2.0 及以上版本，并需要支持本机组件的 TinyRobot AI 助手扩展：扩展的桥接面板显示「CLI 待连接」并提供「复制安装命令」。面板显示「WS 待连接」、复制的是 `token set` 命令时，扩展是配对 Token 的旧版本，请使用 webmcp-cli 0.1.x，用法见 [0.1.x 版本的使用指南](https://github.com/opentiny/webmcp-sdk/blob/release/webmcp-cli-0.1/docs/webmcp-cli/webmcp-cli.md)中「前置准备：安装扩展与配对 Token」一节。

1. 安装并启用 **TinyRobot AI 助手扩展（robot-wxt）**，完整步骤见官方 [安装指南](https://docs.opentiny.design/tiny-robot-ai/install.html)。概要：
   - 从 [更新日志](https://docs.opentiny.design/tiny-robot-ai/changelog.html) 下载对应版本的扩展压缩包，解压到一个**固定文件夹**（安装后请勿移动或删除）
   - 打开 `chrome://extensions/`（Edge 为 `edge://extensions/`），开启右上角「开发者模式」，点击「加载已解压的扩展程序」选择该文件夹（要求 Chrome / Edge >= 120）
   - 在扩展配置页的「功能管理」中开启 **CLI 桥接**（默认关闭）
2. 安装本机组件：将鼠标悬停在侧边栏顶部的「CLI 待连接」徽章上展开桥接面板，点击「复制安装命令」，在本地终端执行：

```bash
npx -y @opentiny/webmcp-cli@<版本> --mode wxt install --extension-id <扩展 ID>
```

Windows 的 PowerShell 提示禁止运行脚本时，把 `npx` 换成 `npx.cmd`。安装命令把本机组件装到 `~/.robot-wxt/host/<版本>/`，把清单写入 Chrome、Chromium、Edge 的 `NativeMessagingHosts` 目录（只写已安装的浏览器；Windows 上登记到当前用户的注册表，不需要管理员权限），并保存当前终端的 `PATH`、`LANG`。扩展会在 30 秒内自动重新检测，徽章变为「CLI 已连接」即成功，不需要重启浏览器。再次执行安装命令即升级；已安装更高版本时不会降级，需要降级时加 `--force`。

> [!TIP]
> 命令报 `-32063 浏览器未连接` 时：① 确认浏览器已打开、扩展的 CLI 桥接已开启；② 执行 `webmcp-cli --mode wxt doctor`，检查清单是否登记了当前扩展 ID、包装脚本指向的 node 是否还存在；③ 升级或切换 Node 版本后重新执行安装命令。多个浏览器同时连接时命令报 `-32064` 并列出候选，用 `--browser <品牌或 instanceId>` 指定。
>
> 命令报 `-32066` 时，浏览器的本机组件在运行，但当前进程无权连接 `~/.robot-wxt/run/` 中的 socket，通常是 Agent 的沙箱拦截了 Unix socket。Claude Code 开启 Bash 沙箱时：macOS 上在 `sandbox.network.allowUnixSockets` 中加入该目录的绝对路径；Linux / WSL2 上该列表不生效，请批准在沙箱外重新执行该命令，或在 `sandbox.excludedCommands` 中加入尽量窄的命令模式（如 `"webmcp-cli --mode wxt state *"`，被排除的命令不受沙箱限制）。`allowAllUnixSockets: true` 会放开所有 Unix socket（包括 Docker 的 socket），不推荐。Codex 在 `workspace-write` 模式下设置 `sandbox_workspace_write.network_access = true`。

> [!NOTE]
> Windows 上，AI 对话执行本机命令需要 [Git for Windows](https://git-scm.com/downloads/win)，没有安装时命令不会执行；本机终端在没有 Git 时使用 PowerShell。

> [!NOTE]
> 从旧版本升级时，旧的 WebSocket 守护进程不会自动退出，但已不再使用；`install` 与 `doctor` 会提示其 PID 和可以删除的旧 Token 文件，可手动清理；从旧版扩展复制的 MCP 配置需要在扩展面板重新复制。脚本或 MCP 配置中的 `--token`、`--ws-port` 需要删除，带这两个选项的命令会报错退出。

### state / run / tabs —— 与 CDP 模式同构

三个核心命令的语义与 CDP 模式一致，主要区别：**加 `--mode wxt`**、**Tab ID 是纯数字**。指定标签页时：`state` 与 `run` 用 `--tab <id>`，`tabs` 子命令用位置参数传 Tab ID。另外 WXT 的 `run` **只接受内联 JSON 参数**，不支持 CDP 模式的 `-f <file>` 文件参数与 `@file:` / `@base64file:` 占位符——长参数请自行读取文件内容后拼入内联 JSON：

```bash
# 查看当前活跃标签页与可用工具
webmcp-cli --mode wxt state
webmcp-cli --mode wxt state --tab 1024

# 标签页管理
webmcp-cli --mode wxt tabs open "https://console.cloud.example.com"
webmcp-cli --mode wxt tabs switch 1024
webmcp-cli --mode wxt tabs close 1024
webmcp-cli --mode wxt tabs back

# 调用页面工具（page-agent-tool 动作与 CDP 模式完全相同）
webmcp-cli --mode wxt run page-agent-tool '{"action": "searchTree", "query": "提交"}'
webmcp-cli --mode wxt run page-agent-tool '{"action": "click", "index": 12}'
webmcp-cli --mode wxt run page-agent-tool '{"action": "click", "index": 12}' --tab 1024
```

### agent run —— 委托 Tiny Robot 子代理（推荐）

对于复杂、跨步骤的开放式任务（如"帮我把购物车中的第一个商品结算"），不必逐条编写点击命令，直接把高层任务整包委托给扩展内的 Tiny Robot 子代理，它会在浏览器端自主观察页面、规划步骤并执行，最后返回结果：

```bash
# 委托子代理自主执行
webmcp-cli --mode wxt agent run "帮我把购物车中的第一个商品结算"

# 限制最大步数（默认 8，最大 20）
webmcp-cli --mode wxt agent run --max-steps 10 "搜索最新的 TinyVue 实战教程"

# 针对指定标签页执行
webmcp-cli --mode wxt agent run --tab 1024 "审批当前页面的加班申请，意见填同意"
```

这种方式把多轮"看页面 → 决策 → 操作"的循环收敛在浏览器端侧完成，**大幅节省外部 AI Agent 的上下文 Token**。

### skills —— 查询扩展中的业务技能

扩展中可以维护垂直领域的业务技能（SOP 说明书，例如企业内部的价保审核、订单管理规则）。AI 执行复杂业务任务前，先查有没有现成技能可用：

```bash
# 列出扩展已注册的所有技能（名称 + 简介）
webmcp-cli --mode wxt skills list

# 读取指定技能的完整执行指令
webmcp-cli --mode wxt skills get order-management
```

### 扩展与本地的双向协同

WXT 桥接是**双向**的：不仅本地 Agent 能操控浏览器，浏览器扩展遇到需要本地环境的任务时，也能通过桥接安全地请求宿主机执行：

- **`system/bash`**：在宿主机执行一条命令，返回 stdout / stderr / 退出码（内置高危命令安全拦截）
- **`terminal/*`**：打开交互式伪终端会话（依赖可选包 `node-pty`），支持输入、调整窗口大小、关闭，输出实时推回扩展；多个会话可按 `sessionId` 并行运行，默认最多 12 个
- **`system/pick_directory`**：弹出系统目录选择器，让用户安全地授权工作目录

这些能力只能由扩展经 Native Messaging 通道发起，CLI 与 MCP 客户端无法调用，供"浏览器里下载文件后让本地 Agent 接着处理"这类跨端协作场景使用。

## page-agent-tool 内置动作

无论哪种连接方式，每个页面都会自动注入一个叫 `page-agent-tool` 的工具。它是 AI 操作网页的核心，支持 9 种动作：

| 动作 | 干什么 | 关键参数 |
| :--- | :--- | :--- |
| `browserState` | 获取页面的完整结构（无障碍树） | `responseMode`: `full`/`diff`/`both` |
| `searchTree` | **按关键词搜索**页面元素，只返回匹配结果 | `query`（搜索词）、`contextLines`（默认 2）、`maxMatches`（默认 20） |
| `click` | 点击某个元素 | `index`（元素编号） |
| `fill` | 在输入框里填文字 | `index`、`text` |
| `select` | 选择原生下拉框（`<select>`）的选项 | `index`、`text`（选项文字或 `value`） |
| `hover` | 悬浮到元素上（触发 tooltip、悬浮菜单） | `index` |
| `scroll` | 滚动页面或指定区域 | `down`（是否向下）、`right`（水平滚动）、`numPages` / `pixels` / `percent`、`index`（可选，滚动指定区域） |
| `executeJavascript` | 在页面里执行 JavaScript 代码 | `script`（JS 代码） |
| `clipboard` | 读写系统剪贴板 | `text`（有内容为写入，无内容为读取） |

### scroll 的几种用法

```bash
# 向下滚动一页（numPages 建议小步滚动，不要大于 5）
webmcp-cli run page-agent-tool '{"action": "scroll", "down": true, "numPages": 1}'

# 按像素滚动
webmcp-cli run page-agent-tool '{"action": "scroll", "down": true, "pixels": 500}'

# 直接跳到页面 80% 的位置（0 为顶部，100 为底部），适合长列表先跳到大致位置再微调
webmcp-cli run page-agent-tool '{"action": "scroll", "percent": 80}'

# 水平向右滚动
webmcp-cli run page-agent-tool '{"action": "scroll", "right": true, "pixels": 300}'

# 滚动指定的可滚动区域（快照中带 [scrollable=...] 标记的元素，传它的编号）
webmcp-cli run page-agent-tool '{"action": "scroll", "index": 23, "down": true, "numPages": 0.5}'
```

不带 `index` 时滚动整个文档；文档本身不能滚动时，会自动改为滚动视口中央的可滚动容器。返回结果会注明实际滚动的容器和当前位置。

### responseMode：控制返回内容的多少

`page-agent-tool` 有个 `responseMode` 参数，控制操作后返回多少页面信息：

- **`diff`**（默认）：只返回发生变化的部分，省 Token
- **`full`**：返回完整的页面结构树
- **`both`**：变化部分和完整树都返回

执行 `click`、`fill` 等操作后，工具会自动返回最新的页面状态（默认 `diff`），**不需要再手动调一次 `browserState`**。

```bash
# 首次获取完整页面结构
webmcp-cli run page-agent-tool '{"action": "browserState", "responseMode": "full"}'

# 点击后自动返回变化部分
webmcp-cli run page-agent-tool '{"action": "click", "index": 18}'
```

### 页面结构格式

`browserState` 返回的是一棵"无障碍树"（Accessibility Tree），格式是 YAML，长这样：

```yaml
- region:
    - main:
        - button #9 [cursor=pointer] "产品文档"
        - button #47 [selected] [cursor=pointer] "40元/月 2核CPU 2GB内存"
        - radio #53 [checked] [cursor=pointer] "自动生成密码"
        - button #74 [cursor=pointer] "立即购买"
```

**每个节点**：`- 角色 #编号 [状态标记] "名称"`

- **角色**：button（按钮）、link（链接）、textbox（输入框）、heading（标题）等
- **`#编号`**：可交互元素的唯一编号，操作时把它传给 `index` 参数。**只有带 `#编号` 的元素才能操作**
- **`[状态标记]`**：`[checked]`（已勾选）、`[selected]`（已选中）、`[disabled]`（不可用）、`[scrollable=...]`（可滚动区域）等
- **`"名称"`**：元素的文字描述
- **缩进**：表示父子层级关系

> [!WARNING]
> **每次操作后编号会变！** 点击一个按钮后，页面刷新，之前的 `#9` 可能变成了 `#12`。所以每次操作前都要重新获取页面状态，不能沿用旧编号。

### searchTree：按需搜索元素

如果页面上有几百个元素，全量获取会消耗大量 Token。`searchTree` 可以按关键词搜索，只返回匹配的部分。

> 就像用 Ctrl+F 搜索文件，而不是打开整个文件夹翻找。

**搜索维度**（都是对 `query` 字符串做包含匹配）：

| 搜索目标 | query 示例 | 说明 |
| :--- | :--- | :--- |
| 按元素类型 | `button`、`link`、`textbox` | 找特定角色的元素 |
| 按元素名称 | `提交`、`立即购买` | 找名称包含该文字的元素 |
| 按状态 | `checked`、`disabled` | 找特定状态的元素 |
| 按编号 | `#5` | 精确定位某个已知编号 |

```bash
# 搜索所有按钮
webmcp-cli run page-agent-tool '{"action": "searchTree", "query": "button"}'

# 搜索包含"登录"的元素
webmcp-cli run page-agent-tool '{"action": "searchTree", "query": "登录"}'

# 搜索指定编号的元素，上下文各 1 行
webmcp-cli run page-agent-tool '{"action": "searchTree", "query": "#42", "contextLines": 1}'
```

> [!TIP]
> **searchTree 优先原则**：已知要找什么元素时，优先用 `searchTree` 搜索，找不到再用 `browserState` 获取全量树。Token 消耗能减少 80% 以上。

## 领域专用工具

除了万能的 `page-agent-tool`，CLI 还为常见网站内置了专属工具。**CDP 模式**下访问对应域名时自动注入，比模拟鼠标操作更可靠。

| 网站域名 | 注入的工具 | 说明 |
| :--- | :--- | :--- |
| `excalidraw.com` | `excalidraw_execute_command` | 用 JSON 直接操作白板元素 |
| `juejin.cn` | `create_article`、`publish_current_draft`、`get_article_info` | 掘金文章创建与发布 |
| `www.baidu.com` | `baidu_search`、`baidu_get_results` | 百度搜索与结果获取 |
| `editor.csdn.net` | `create_article`、`publish_current_draft`、`get_article_info` | CSDN 文章创建与发布 |
| `my.oschina.net` | `create_article`、`publish_current_draft`、`get_article_info` | 开源中国文章创建与发布 |
| `zhuanlan.zhihu.com` | `create_article`、`publish_current_draft`、`get_article_info` | 知乎专栏文章创建与发布 |
| `segmentfault.com` | `segmentfault_publish_article`、`create_article` 等 | 思否文章发布（含定时发布、可见范围等） |
| `xiaohongshu.com` | `xhs_get_note_detail`、`xhs_get_feed`、`xhs_search_notes` | 小红书内容获取 |
| `creator.xiaohongshu.com` | `xhs_publish_note` | 小红书笔记发布 |

> [!TIP]
> 有专属工具时优先用专属工具。比如在 Excalidraw 画图，直接调 `excalidraw_execute_command` 添加一个矩形，比模拟鼠标拖拽画图成功率高得多。

每个领域工具有详细的使用说明，写在 `packages/webmcp-cli-skill/cdp/domains/` 目录下的子技能文档中。

想贡献新的领域工具？在 `packages/webmcp-cli/webmcp-tools/` 下创建域名的文件夹（包含 `index.ts` 和 `meta.ts`），重新构建即可自动发现并注入。

## 以标准 MCP Server 方式接入

除了在终端逐条执行命令，CLI 还能以**标准 MCP Server**（stdio 传输）方式常驻运行，直接挂载到 Cursor、Claude Desktop、Cline 等支持 MCP 的 AI 客户端：

```bash
# CDP 底层：暴露 browser_state、browser_tool_call、browser_tabs_* 等原子工具
webmcp-cli mcp

# WXT 底层：额外暴露 browser_sub_agent_run、browser_skills_list/read 工具与 skills:// 资源
webmcp-cli --mode wxt mcp

# WXT 子代理模式：工具收敛为 browser_state + browser_sub_agent_run 两个，
# 把任务整包托付给扩展内的 Tiny Robot 自主规划执行（仅 WXT 模式支持）
webmcp-cli --mode wxt mcp --agent
```

在 MCP 客户端（如 Cursor 的 `mcp.json`）中配置：

```json
{
  "mcpServers": {
    "webmcp-cli": {
      "command": "webmcp-cli",
      "args": ["--mode", "wxt", "mcp"]
    }
  }
}
```

WXT 模式的 MCP Server 启动时不连接浏览器，浏览器晚于 Agent 打开也能正常初始化。第一次调用工具时才查找浏览器，找不到时该次调用返回 `-32063`；连上后固定到该浏览器实例，实例关闭后返回 `-32065`，不会改连其他浏览器。多个浏览器同时连接时，在 `args` 中加 `"--browser", "<品牌或 instanceId>"` 指定目标。

WXT 模式的 MCP Server 还提供三层 Skills 资源（渐进式披露，按需加载省 Token）：

- `skills://index` —— L1 技能清单（仅名称与简介）
- `skills://<name>/detail` —— L2 完整 SOP 执行指令
- `skills://<name>/<resourcePath>` —— L3 技能关联的参考资料

---

- 想让 AI Agent 通过 Skill 接入 → 看 [Skill 使用指南](./webmcp-cli-skill)
