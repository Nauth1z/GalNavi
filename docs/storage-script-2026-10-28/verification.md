# 桌面存储验证脚本复现性修复（2026-10-28）

本次仅修改 `scripts/verify-storage-desktop.mjs` 和相关验证文档。业务代码、应用版本及其他现有未提交改动保持；未提交或发布。没有覆盖 2026-10-27 的历史结果，也没有操作正式 GalNavi 用户数据。

## 修复内容

原脚本在安装测试产品后才读取 Git 忽略的 `.verification/final-audit-20261026/fixtures/large-schema1.json`，全新克隆缺少该文件时会在安装后失败。

现在大样本只依赖仓库内 `tests/fixtures/upgrade-020-healthy-schema1.json`：复用其 root、section、普通连接及会话元数据，生成 `# ` 加 4 MiB 的固定文本，并以相同文本作为章节标题。会话确定性地从 root 开始，保留合法图和有效进度。生成过程不使用时间、随机数或重新解析，不需要大型 JSON 夹具，也不读取任何历史审计产物。

样本与旧场景在结构和容量级别上等价，不要求元数据逐字节相同。安装前实际验证：

| 阶段 | 逻辑 JSON 字节数 |
| --- | ---: |
| schema 1 原件 | 8,389,966 |
| 迁移后的完整字符串模型 | 12,584,328 |
| 首次修改原文并保留快照 | 20,973,069 |

生成原件的 SHA-256 为 `310cfa318a84157d05f1ddcd9a594874581d65356611d1cfda905e9bc3e1bc74`。预检还验证旧快照内容、大小区间和存储往返一致性；JSON 的 undefined 属性按既有序列化语义省略，显式空字符串不被省略。

在启动安装前检查 Windows/Node.js 环境、AppData 变量、项目版本、隔离配置、两个小夹具、验证模块入口、esbuild 依赖和匹配版本的隔离安装包。文件必须存在、可读且为普通文件；配置/夹具须为有效 JSON 对象，项目数据和验证所需节点内容也须有效。API 的传递依赖在内存构建时检查，失败明确提示检查源码及执行 `npm ci`。任何预检失败均不创建输出目录、不启动安装。

新增 `--preflight` 选项，只检查并输出样本大小/哈希，不安装或创建验证输出。支持一个可选输出目录参数，以便将新结果与历史报告分开。`.verification/storage-dedup-20261027/` 仍是运行时创建的安装/证据**输出目录**，不再是历史数据输入。

## 全新克隆运行步骤

在 Windows、Node.js 22 或更新版本的仓库根目录执行，桌面环境需支持 WebView2：

```powershell
npm ci
npm run tauri -- build --config tests/storage-isolation.conf.json --bundles nsis
node scripts/verify-storage-desktop.mjs docs/storage-script-2026-10-28/native --preflight
node scripts/verify-storage-desktop.mjs docs/storage-script-2026-10-28/native
```

安装包路径由隔离配置的产品名和 `package.json` 版本确定：`src-tauri/target/release/bundle/nsis/GalNaviStorageVerification_<version>_x64-setup.exe`。它是明确的构建前置产物；缺少时预检会列出完整路径和构建提示。无需准备 `.verification/final-audit-20261026`、历史大文件或历史基准报告。未指定输出目录时保持原有默认目录；重跑时建议显式指定新目录保留旧结果。

隔离标识仍为 `com.galnavi.storageverification.20261027`。其 AppData/LocalAppData 必须不存在，脚本会拒绝复用已有配置；只卸载并清理本次独占的测试产品数据，测试原件/备份另存到测试证据目录。

## 本次验证

由于候选代码尚未提交，从现有提交生成本地 Git bundle，再创建独立新克隆，并叠加当前所有未忽略的待提交文件形成候选源码树。在该克隆中执行 `npm ci --no-audit --no-fund`，安装 162 个依赖；仅另外复制已有、匹配版本的隔离安装包，没有复制历史 `.verification` 文件或源仓库 `node_modules`。本次未重新构建业务产物。

在预检及故障用例开始前，新克隆根目录完全不存在 `.verification`；完整验证结束后也没有出现 `final-audit-20261026` 历史目录。旧仓库中存在的历史文件无法被相对路径回退使用。

- `node --check scripts/verify-storage-desktop.mjs` 通过。
- **14 个安装前故障场景通过**：缺少 package/config/两个夹具/两个源码入口/esbuild/安装包；配置及两个夹具 JSON 损坏；夹具所需人工备注节点缺失；使用正式产品标识；APPDATA 缺失。全部非零退出、诊断明确，且没有创建验证输出目录或启动安装。
- **两次 `--preflight` 通过**，生成样本的哈希与三个阶段大小完全一致，无输出目录副作用。结果见 [preflight-results.json](preflight-results.json)。
- **在该新克隆中完整执行桌面脚本通过**，包括真实静默安装/覆盖安装、schema 1/2 迁移、失败时不发布结果并保留原件及独立备份、成功重试、有效图/备注/进度保持、未来 schema 4 拒绝、连续两次编辑大原文、保存关闭及重启后的完整对象比较、独立 JSON 导入导出和原生读写计时。
- 生成大样本迁移后实际磁盘为 **4,195,815 字节**，连续编辑后为 **8,390,325 字节**。历史基准和 sourceContent 快照仍保存原始文本，节点类型不变。
- 新克隆中的测试产品已卸载，独占 AppData/LocalAppData 已清理。报告与截图见 [native/desktop-results.json](native/desktop-results.json)、[迁移失败保留原件](native/native-migration-failure.png)、[大项目连续编辑](native/native-large-deduplicated-source.png)。测试原件与备份已归档到 `.verification/storage-script-20261028-evidence/projects/`。
- 对修改前记录的 **175 个目标脚本和 docs 目录之外的文件**逐一复核 SHA-256，均未改变，包括业务源码及已有 README/CHANGELOG 改动。没有修改业务逻辑或覆盖原有未提交成果。

本次不重复进行业务全量测试或业务构建；验证范围为脚本预检、确定性夹具和真实隔离桌面运行。交互式安装器、系统文件对话框及断电场景没有新增自动化覆盖。先前业务验证结果继续保留在原报告中，不作为本次新结果冒用。
