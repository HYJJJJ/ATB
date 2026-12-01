# 发布 ATB RustDesk

该分支独立发布 RustDesk Windows 客户端，不执行 ATB 平台的 full/core 模块化桌面发布流程。

1. 验证修复的源码、对应二进制、测试及许可证；更新本分支 README、VALIDATION 和上下文。
2. 只提交公开源码与必要构建输入；`hbb_common` 和生成桥接文件必须包含，不能只发布三个补丁。
3. 在干净提交上使用 `atb/tools/package-windows.py` 打包 Windows x64 便携程序。
4. 从同一提交执行 `git archive --format=zip` 生成源码 ZIP。
5. 生成 SHA256SUMS 和 release-manifest，核对源码提交、DLL 摘要、95 项运行文件和 ZIP 完整性；实际运行 CheckOnly、DLL 烟测及 `--version`。
6. 仅在用户明确授权时推送 `ATB_Rustdesk` 分支和 `rustdesk-v<版本>` 标签，创建对应正式 GitHub Release。ATB 平台的 latest 入口保持属于平台自身版本。
7. 发布后用 GitHub 返回的资产摘要或重新下载核实，更新本项目主目录的 CONTEXT.md。不给正式包夹带服务器地址、公钥、配置、密码、CA、日志或私人维护文档。

补充单文件 EXE：提交 `atb/tools/package-one-click.py` 及 NSIS 封装源码，从已验证的原 ZIP 构建；从该打包提交生成完整 `-exe-source.zip`。在既有 Release 增加 EXE 与补充源码、更新清单/校验和，保留原标签、原 ZIP 及原源码归档。清单使用独立的 packagingCommit 标明封装提交。发布前实际运行 EXE 的 `/CHECKONLY`、核对展开后 95 项运行文件及版本；不得为测试而中断用户现有远控。

启动器修订同时更新 EXE 和 ZIP 时，使用独立的 `rustdesk-v<核心版本>-launcher<修订>` 标签发布同提交程序与完整源码，保留旧发行及标签。清单分别记录 sourceCommit / packagingCommit 与 coreSourceCommit；未重新编译的核心须与此前 95 项运行文件逐项一致。Windows 源码 ZIP 应逐字节匹配 Git blob，避免 autocrlf 归档转换。
