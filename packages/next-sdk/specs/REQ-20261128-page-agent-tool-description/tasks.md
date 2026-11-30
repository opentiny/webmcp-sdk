# Tasks：page-agent-tool 工具说明分层与宿主覆盖

## 任务列表

- [x] Task 1: 说明选项与计算函数
  - 输入：`design.md`「核心数据结构 / 类型定义」
  - 产物：`page-tools/tool-description.ts`、`page-tools/tool-config.ts`、`page-tools/page-agent-tool.ts`、`index.ts`
  - [x] 测试：`test/page-tools/page-agent-tool-description.test.ts`：不传选项时为两段拼接；`toolOnly` 只有工具契约；字符串整段替换；函数收到随 `promptMode` 变化的 `defaultDescription` 与两段文本；禁用 executeJavascript 时末尾追加提示（覆盖时同样追加）；`setPageAgentToolConfig` 实际传入说明字段也不保存且不改已注册说明；重复注册后最后一次注册的说明生效（含等待前一次注册完成与同步连续替换）；回调抛错、非法 `options`、显式 `null`/非字符串（含带 `trim` 方法对象）与空说明时抛出且不注销已有工具或修改运行期配置；`resolvePageAgentToolDescription` 未传开关时不追加提示
- [x] Task 2: 拆分默认文本并修正错误条款
  - 输入：`design.md`「默认文本的归属」
  - 产物：`page-tools/page-agent-prompt.md`、`page-tools/page-agent-agent-rules.md`、`page-tools/schema.ts`
  - [x] 测试：同上文件：工具契约不含自主 Agent 规则（「单页应用」「target=_blank」）、包含 `REF_NOT_PRESENTED` 与 `responseMode`；两段文本与 `action` 描述都不含「必须先调用」「num_pages」「agent_history」「user_request」「可交互元素总数」「仅列出可见视口」
- [x] Task 3: 更新用户文档与 Skill
  - 产物：`docs/webmcp-sdk/page-agent-tool.md`、`skills/page-agent/SKILL.md`、`specs/README.md`

## 依赖顺序

1 → 2 → 3

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
pnpm -F @opentiny/next-sdk build
```
