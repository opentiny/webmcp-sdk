# Tasks：WXT 桥接改用 Native Messaging

- [x] T1：`protocol.ts`、`frame.ts`、`paths.ts`：协议 `2.0.0`、帧编解码、运行与安装路径
- [x] T2：`native-host.ts` 与 `test/native-host.test.ts`：握手、客户端路由、反向调用、大小检查、`clients`、`host/restart`、退出清理（AC1–AC8）
- [x] T3：`host-client.ts` 与 `test/host-client.test.ts`：权限校验、发现与选择、断线报错、socket 拒绝连接时报 `-32066`（AC9–AC11、AC14）
- [x] T4：`WxtBrowserAdapter` 按需连接并固定实例，MCP server 启动时不连接（AC12，`test/wxt-mcp-server.test.ts`）
- [x] T14：反向调用的非法 `id` 回 `id: null` 与 `-32602`，`null` 照常执行；旧终端 Spec 标注被取代的部分（AC23，`test/native-host.test.ts`）
- [x] T15：`-32066` 按平台提示放行方式，同步用户文档、第三方集成文档与 Skill（AC14，`test/host-client.test.ts`）
- [x] T16：`install` 在参数与已有清单校验后才写 `env.json`；损坏的清单与 `install.json` 报错不覆盖；清单、包装脚本、`install.json` 原子替换；npm 安装后复核版本（AC13，`test/install.test.ts`）
- [x] T17：socket 权限按不宽于 0600 校验；发布 socket 的过程中退出时不留下 socket 与元数据（AC8、AC9，`test/host-client.test.ts`、`test/native-host.test.ts`）
- [x] T18：第三方集成文档按 §9 改写多浏览器选择与验证范围、`mcp --agent`；帮助文本写明会话隔离的前提；用户文档、帮助文本与 Skill 写明 CLI 没取到有效会话 ID 时使用共享会话、需要隔离时显式指定不同的标识；用户文档与 Skill 区分复用登录态与可操作的标签页，Skill 示例统一带 `--tab`
- [x] T5：`install`、`--refresh-env`、`doctor` 与 `test/install.test.ts`（AC13）
- [x] T6：`bin.ts` 路由；宿主终端改用 `-il`；删除守护进程、Token、`ws` 依赖与对应测试
- [x] T7：旧 Spec 标注被本 Spec 取代的部分；更新 `docs/third-party-agent-integration.md`、`docs/webmcp-cli/`、`webmcp-cli-skill/wxt/SKILL.md` 与 `cli-components.svg`
- [x] T8：macOS 上用 Playwright Chromium、扩展生产构建与 `pnpm pack` 的包端到端验证安装、连接、CLI 与 MCP 调用、反向调用、角色分离、大输出截断、客户端列表与退出清理（终端会话、`host/restart`、多浏览器只有单元测试）
- [x] T9：`session.ts`、host 写入 `client`、`WxtBrowserAdapter` 的能力检查、`--session` 与 `doctor` 输出，测试在 `test/session.test.ts`（AC15–AC20）
- [x] T10：入口拒绝已移除的 `--token`、`--ws-port`，错误输出与日志不带原始参数（AC21，`test/wxt-cli.test.ts`）
- [x] T11：WXT 命令参数一次扫描解析，各命令只接受全局选项与自己的选项，`state` / `run` / `agent run` 在连接前校验，`--tab` 限安全整数；全局选项（含 `--mode`）夹在缺值的选项与其后的参数之间时报缺值，重复的开关报错（AC22，`test/parse-run-args.test.ts`、`test/wxt-cli.test.ts`）
- [x] T12：`FrameDecoder` 每字节只复制一次（`test/frame.test.ts`）
- [x] T13：`WxtBrowserAdapter` 在扩展未提供 `instanceId` 时断线后不改连，连接时核对元数据与握手的 `instanceId`（AC12，`test/wxt-mcp-server.test.ts`）
- [x] T19：旧版用户的升级提示：已删除的命令与选项、`-32063`、`install` 与 `doctor` 的旧版残留（AC24、AC25，`test/wxt-cli.test.ts`、`test/install.test.ts`）
- [x] T20：Windows 安装与诊断：`windows-registry.ts`、`native-host.cmd`、`install` 与 `doctor` 的注册表分支、`Path` 变量名、旧守护进程的命令行读取（AC26–AC29，`test/install.test.ts`、`test/windows-registry.test.ts`、`test/host-env.test.ts`）
- [x] T21：Windows 反向调用：bash 的查找、关闭终端、文件夹选择器的编码与错误、超时返回（AC30–AC33，`test/bash-executor.test.ts`、`test/bash-timeout.test.ts`、`test/pty-backend.test.ts`、`test/directory-picker.test.ts`）
- [x] T24：上报可用的 shell，`system/bash` 按 `shell` 参数执行（AC31、AC34、AC35，`test/bash-executor.test.ts`、`test/native-host.test.ts`）
- [x] T22：`ci-test.yml` 增加 Windows 单元测试
- [ ] T23：Windows 真机验证：有界面的 Chrome 与 Edge、真实扩展、文件夹对话框、是否闪现控制台窗口、中文版系统，以及受组策略管理的电脑

- [x] 合并 batch PR：`test/native-host.test.ts` 验证 page-agent-tool 截止时间透传及参数不变（本机 Native Messaging 测试 harness）。
