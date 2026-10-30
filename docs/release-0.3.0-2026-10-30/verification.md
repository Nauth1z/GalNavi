# GalNavi 0.3.0 发布前检查（2026-10-30）

当前候选基于本地 `4528758`，仅合并 CHANGELOG 的本次更新记录并更新发布入口和说明，应用版本保持 0.3.0。内存业务模型为 2，磁盘格式为 3。没有重写已有提交或历史验证报告。

本次重新执行推送前检查并重新构建正式 NSIS 安装包。以下结果均为 2026-10-30 本次实际执行；历史报告只作参考。用户已确认提交、推送、新标签、GitHub Release 发布和安装包上传，按文末计划执行。

已有 `.gitignore` 修改保持原样，不纳入拟提交内容。`AGENTS.md` 由本地 exclude 排除，构建产物和临时验证数据不进入 Git 提交。

## 本次检查结果

| 检查 | 结果 |
| --- | --- |
| `npm test` | 23 个文件、233 项测试通过，含 README 示例验收 |
| `npm run typecheck` | 通过 |
| `npm run check:versions` | 通过；npm/Cargo/Tauri 及锁文件均为 0.3.0 |
| `npm run build` | 通过，由正式 Tauri 构建的 beforeBuildCommand 执行 |
| `cargo check --locked --manifest-path src-tauri/Cargo.toml` | 通过 |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | 27 项 Rust 测试通过 |
| 验证脚本 `node --check` | 桌面存储、浏览器、桌面安装、升级与存储基准脚本语法检查通过 |
| `node scripts/verify-storage-desktop.mjs --preflight` | 通过；确定性原件/迁移/首次编辑样本为 8,389,966 / 12,584,328 / 20,973,069 字节 |
| `git diff --check -- . ':!.gitignore'` | 拟发布修改通过；已有 `.gitignore` 变更未纳入范围 |
| 常见凭据模式扫描 | 未检出 GitHub token、私钥头或 AWS access key 的指定模式；仅为模式检查 |
| `git push --dry-run origin HEAD:main` | 通过，使用 `127.0.0.1:10808` 代理，没有更新远程引用 |
| `npm run tauri -- build --bundles nsis` | 正式 EXE 和 NSIS 安装包构建成功 |

保留已有 ELK 大分块提示和 Windows 链接器创建库提示，没有构建或测试错误。本次未重新安装正式产品或访问真实用户项目；未重复运行桌面 UI/覆盖安装全流程。此前隔离桌面、浏览器及新克隆检查分别保留在 2026-10-27/28 报告中，不作为本次新结果。

## 安装包

- `src-tauri/target/release/galnavi.exe`：3,899,392 字节，ProductName `GalNavi`，ProductVersion `0.3.0`。
- `src-tauri/target/release/bundle/nsis/GalNavi_0.3.0_x64-setup.exe`：1,728,178 字节，ProductName `GalNavi`，ProductVersion `0.3.0`。
- 安装包 SHA-256：`f28274277483123d605252aee6ca22749cabb8d58782d3e016a7dc2e1f9437d2`。
- 生成的 NSIS 脚本确认 `BUNDLEID` 为 `com.galnavi.desktop`；清理应用数据同时要求勾选删除数据且 `$UpdateMode <> 1`。配置中的禁止降级和正式产品标识保持不变。

## 用户已确认的发布计划

远程仓库为 `https://github.com/Nauth1z/GalNavi.git`，默认分支 `main`，当前远程提交为 `fa81444e48365f3fceac5d33671c168785431247`，本地已存在两个尚未推送的提交 `442cbff`、`4528758`。只读检查确认 `main` 没有保护限制，GitHub CLI 已登录且具备写入权限。当前仅有 v0.1.0 和 v0.2.0 Release，没有 v0.3.0 标签或 Release。

确认执行：

1. 仅提交 CHANGELOG、README 和本目录中的发布记录，简短提交信息为 `整理 0.3.0 更新`，不重写已有提交，不提交 `.gitignore` 的现有修改。
2. 通过指定代理快进推送 `main`，包含上述两个本地提交与新提交。
3. 在新提交创建 `v0.3.0` 标签，发布 `GalNavi v0.3.0` GitHub Release，说明使用 [release-notes.md](release-notes.md)。
4. 仅上传正式安装包 `GalNavi_0.3.0_x64-setup.exe` 作为 Release 资产；不向 Git 提交 EXE，也不覆盖现有 v0.1.0/v0.2.0 资产。

本记录随发布整理提交保存。执行前已复核远程 main 仍为上述提交、v0.3.0 尚不存在，安装包校验值与用户确认内容一致；随后按上述范围提交和发布，最终状态以仓库与 GitHub Release 为准。
