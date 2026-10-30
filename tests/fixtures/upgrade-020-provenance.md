这两个 JSON 是历史提交 `fa81444`（应用 0.2.0）通过公开测试文字与正常编辑/游玩操作生成的 schema 1 样本，原件位于 `.verification/final-audit-20261026/fixtures/`，此处保留其数据内容作为正式回归夹具。

- `upgrade-020-healthy-schema1.json`：人工标题、备注、布局、SAVE/LOAD 引用与有效进度。
- `upgrade-020-stale-progress-schema1.json`：在上述项目中删除已访问节点，再改名并保存；原文未变，进度仍引用已删除节点及连接。

约 8 MiB 的大文件由 `tests/upgrade-compatibility.test.ts` 按历史大样本的结构生成：一行约 4 MiB 的原文与相同节点标题。避免向仓库加入大型重复文本。测试只写隔离内存存储或 Rust 临时目录，不修改历史审查文件及真实用户项目。
