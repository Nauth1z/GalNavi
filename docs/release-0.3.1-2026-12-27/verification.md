# GalNavi 0.3.1 构建验证（2026-12-27）

当前工作副本已将应用版本同步更新至 `0.3.1`，内存业务模型保持 `2`，磁盘格式保持 `3`。历史版本报告均保留原样。

以下结果均为 2026-12-27 在本机实际执行得到；未执行 Git 提交、推送、打标签或发布，也未修改原有 `.gitignore` 变更或访问真实用户项目目录。

## 本次检查结果

| 检查 | 结果 |
| --- | --- |
| `npm run check:versions` | 通过；`package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json` 均为 `0.3.1` |
| `npm run typecheck` | 通过 |
| `npm test` | 23 个文件、255 项前端测试通过（含 README 示例验收与 `utf8ByteLength` 边界校验） |
| `npm run build` | 通过（由 `tauri build` 的 `beforeBuildCommand` 执行） |
| `cargo check --locked --manifest-path src-tauri/Cargo.toml` | 通过 |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | 27 项 Rust 测试通过 |
| `git diff --check -- . ':!.gitignore'` | 通过 |
| `npm run tauri -- build --bundles nsis` | 正式 EXE 与 NSIS 安装包构建成功 |

保留已有 ELK 大分块提示与 Windows 链接器创建库提示，无构建或测试错误。本次未执行真实环境安装器覆盖安装或端到端桌面 UI 自动化回归。

## 构建产物

- `src-tauri/target/release/galnavi.exe`：3,914,240 字节，ProductName `GalNavi`，ProductVersion `0.3.1`，SHA-256 `b6f9b8712f2455d65a5264ef83c38ba3bd608e949a42d2440a9ec6e45f6304b5`。
- `src-tauri/target/release/bundle/nsis/GalNavi_0.3.1_x64-setup.exe`：1,743,547 字节，ProductName `GalNavi`，ProductVersion `0.3.1`，SHA-256 `a144caace343e27cc25528a5023afad3c6a491ddbf743add2bf82a89390534eb`。
- 生成的 `src-tauri/target/release/nsis/x64/installer.nsi` 核对确认：`BUNDLEID` 为 `com.galnavi.desktop`；卸载清理应用数据分支同时要求 `$DeleteAppDataCheckboxState = 1` 且 `$UpdateMode <> 1`，配置中的 `allowDowngrades: false` 与正式应用标识保持不变。
