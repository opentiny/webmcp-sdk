# Tasks：宿主文件反向调用（fs/*）

- [x] T1：在 `test/host-fs.test.ts` 经 stdio harness 扮演扩展，编写读写、路径越界、符号链接、大小上限、列举、reveal 与 `fs/delete` 用例（TDD Red）
- [x] T2：实现 `src/bridge/host-fs.ts`，在 `src/bridge/native-host.ts` 接入反向调用并声明 `capabilities.fs: true`（TDD Green）
- [x] T3：对符号链接检查与 `..` 规则做变异检验，补充「工作区外目录为空」断言
- [x] T4：响应检视——临时文件写入失败时清理、`fs/list` 参数严格校验、补充写入恰好 32 MiB 与超出 1 字节的边界用例、测试结束删除临时目录
- [x] T5：运行 `@opentiny/webmcp-cli` 单元测试与构建验证
