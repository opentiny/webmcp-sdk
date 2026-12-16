# 设计：宿主文件反向调用（fs/*）

## 模块划分

- `src/bridge/host-fs.ts`：路径解析、四个方法的实现与 `HostFsError`，不依赖 `NativeHost`，入口为 `handleHostFsCall(method, params, deps)`。
- `src/bridge/native-host.ts`：`handleReverseCall` 先判断 `isHostFsMethod`，命中时调用 `handleHostFsCall`，结果经 `respondToExtension` 发回，因此沿用其 1,000,000 字节检查。`formatSystemRpcError` 把 `HostFsError` 映射为对应的 JSON-RPC 错误码。
- `NativeHostOptions.revealPath`：默认 `revealInFileManager`，测试注入记录调用的函数，避免真的打开文件管理器。

## 关键决策

1. **根目录复用 `resolveWorkspaceDir`**：与 `system/bash` 取同一目录，保证写入的报告能被宿主 Bash 与终端直接读取；取真实路径后作为越界判断的基准。
2. **逐段 `lstat` 而不是 `realpath` 后比较前缀**：`walkDirs` 从根目录开始逐段检查，任何一段是符号链接或不是目录都拒绝，写入时逐级创建缺失目录。越界判断用 `path.relative`，不用字符串前缀，避免 `/ws` 与 `/ws-evil` 这类同前缀目录被判为在根目录内。
3. **临时文件加 `rename`**：读取方不会看到写了一半的文件；临时文件用 `open(..., 'wx')` 创建，取得句柄后才负责写入与清理，创建失败时不删除同名的既有文件。
4. **读取按上限加 1 字节读入**：`stat` 检查之后文件仍可能变大，实际读入超过上限时同样回 `-32060`，host 内存占用不超过上限加 1 字节。
5. **参数严格校验**：`relDir` 必填、`recursive` 只接受布尔值，避免非法参数被宽松转换后扩大遍历范围。
6. **错误消息不带宿主路径**：系统错误只保留 `errno` 代码，扩展侧界面不会显示宿主用户名或目录结构。
