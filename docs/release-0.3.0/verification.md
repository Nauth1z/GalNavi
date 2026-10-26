# GalNavi 0.3.0 构建验证

日期：2026-10-26（Asia/Shanghai）。应用版本更新为 0.3.0，数据格式保持 schemaVersion 2，正式应用标识保持 `com.galnavi.desktop`。

## 版本同步

- `package.json`、`package-lock.json` 主包、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 主包和 `tauri.conf.json` 均为 0.3.0。
- 关于窗口继续读取构建/桌面元数据；浏览器、桌面和审查验证脚本改为读取当前 package 版本，不硬编码历史应用版本。
- `check:versions` 同时校验两份锁文件。第三方依赖、工具链和历史验证记录的版本保留，不冒充本次结果。

## 已执行

| 检查 | 本次结果 |
| --- | --- |
| `npm run check:versions` | 通过，主包及锁文件版本一致 |
| `npm test` | 20 个文件、201 项通过 |
| `npm run typecheck` | 通过 |
| `npm run build` | 通过（正式打包的 beforeBuildCommand 也再次执行） |
| `cargo check --locked --manifest-path src-tauri/Cargo.toml` | 通过，主包 0.3.0 |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | 14 项通过 |
| `npm run tauri -- build --bundles nsis` | 通过，生成正式 x64 EXE 和 NSIS 安装包 |
| `node scripts/verify-browser.mjs` | 独立 Chrome 配置、生产前端通过，关于页面显示 0.3.0 |
| `node scripts/verify-review-2026-10-26.mjs` | 独立仓储及原生窗口测试适配器通过 |

浏览器证据见 [ui-verification.json](ui-verification.json) 和 [关于页面截图](about-dialog.png)。关闭屏障、人工备注和跨项目目标检查见 [review/ui-results.json](review/ui-results.json)。本次没有覆盖原有历史验证报告。

## 本地产物

```text
src-tauri/target/release/galnavi.exe
src-tauri/target/release/bundle/nsis/GalNavi_0.3.0_x64-setup.exe
```

已读取两份产物的 Windows ProductVersion，均为 `0.3.0`；构建完成时间约 15:41。构建使用标准 release 目录，没有增加其他目标目录。

本次未启动正式应用或读写真实用户项目，未执行正式安装器覆盖安装。真实组件通过隔离 Chromium 验证；审查界面的原生关闭事件使用测试适配器。未将这些检查描述为本次真实 OS 窗口关闭或覆盖安装测试。

保留现有 ELK 大 chunk 提示和 Windows 链接器信息，不影响通过结果。没有推送远程、创建远程发布或上传产物。
