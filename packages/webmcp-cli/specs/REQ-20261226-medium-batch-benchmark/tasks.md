# 任务

- [x] 增加独立、可重置的 VPC/采购业务夹具与服务端读回。
- [x] 增加 SDK Chromium 中等复杂度正确性正例与超时负例，实际运行候选的 `settle: 'ready'` 接口。
- [x] 增加可复跑四组执行对比、轮换及 JSON 报告；检查所有结果而非只保留成功样本。
- [x] 完成 5 样本/组/场景探索性复跑（含 1 轮预热），记录样本数、SHA-256、P50/P95、成功率与工具调用数；注明真实模型未纳入。
- [x] 正式扩大至 20 样本/组/场景（2 次预热）；[报告](./formal-report-20261226.md)及[逐次原始 JSON](./formal-results-20261226.json)。
- [ ] 后续在有负载监控的独占机器复跑，评估机器负载及更多真实生产场景对长尾的影响；真实模型 Agent 对照独立验收。

## 复跑命令

从候选仓库根目录构建 candidate IIFE。为对照 A 从固定 dev commit 独立 checkout 构建，不能直接把候选模拟模式当成主线，也不能假定历史 WXT vendor runtime 与 dev 最新源码一致。

```sh
# 候选 worktree 根目录
candidate_dir="$PWD"
base_commit=9920659ecc694f815df5e2f899f33d671dbe0026
base_dir=/tmp/webmcp-medium-baseline-9920659e
# 新路径，保留已有开发工作树不变
git worktree add --detach "$base_dir" "$base_commit"
(cd "$base_dir" && pnpm install --frozen-lockfile && pnpm -F @opentiny/next-sdk build:runtime)
pnpm -F @opentiny/next-sdk build:runtime

# 默认回归：VPC、采购、依赖永不就绪（也包含在 pnpm test:browser）
pnpm --dir packages/webmcp-cli exec vitest run --config vitest.e2e.config.ts test/batch-medium.e2e.test.ts

# 四组 benchmark，默认每组每场景预热2次、采样20次。探索性试跑可用 5/1；正式时尽量独占机器。
BATCH_MEDIUM_BENCHMARK=1 \
BATCH_MEDIUM_BASE_RUNTIME="$base_dir/packages/next-sdk/dist/runtime.js" \
BATCH_MEDIUM_BASE_COMMIT="$base_commit" \
BATCH_MEDIUM_CANDIDATE_RUNTIME="$candidate_dir/packages/next-sdk/dist/runtime.js" \
BATCH_MEDIUM_CANDIDATE_COMMIT="$(git rev-parse HEAD)" \
BATCH_MEDIUM_SAMPLES=20 BATCH_MEDIUM_WARMUPS=2 \
BATCH_MEDIUM_OUTPUT=/tmp/webmcp-medium-report.json \
pnpm --dir packages/webmcp-cli exec vitest run --config vitest.e2e.config.ts test/batch-medium.e2e.test.ts -t '固定输入'
```

如果 pnpm 报 `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`，先确认使用项目对应 pnpm 版本；探索性本地环境允许安装后核对 lockfile 是否变化，若 lockfile 改变则不把该次结果视为严格固定依赖的正式测量。

输出包含浏览器版本、平台架构、两个 runtime SHA-256、预热与全部测量样本、各模式 P50/P95、业务成功率、工具调用和实际业务动作数。工具调用含显式快照/恢复读取，不等于 DOM 动作或模型轮次。所有组显式请求 `responseMode: 'full'`，用于确定性定位与业务结果复验；不代表真实 Agent 默认 diff 流程开销。

正式比较建议另记录同机运行负载、Node/pnpm/Chrome 版本，根据业务成功率和错误写入优先判断；P95 在 5 样本试跑仅为最大样本，不能据此断言长尾性能。不要将该 SDK 层合成业务结果宣传为真实模型 Agent 成功率或真实生产站点 SLA。
