# 第三方软件与来源

ATB RustDesk 是基于 RustDesk 的社区修改版，由 ATB 项目维护，不是 RustDesk 官方发行版本。

- RustDesk 客户端：Purslane Tech Pte. Ltd. 及贡献者，GNU AGPL-3.0，完整许可证在根目录 `LICENCE`；原项目介绍保留在 `README.upstream.md`。
- hbb_common：原作者及贡献者，许可证随 `libs/hbb_common` 完整保留；此分支内置固定提交源码，下载源码包不需要另外获取子模块。
- Flutter 引擎、Dart、Flutter 插件、字体与其他运行资产：保留官方 1.5.3+71 Windows 运行资源；其汇总版权 / 许可证在 `client/data/flutter_assets/NOTICES.Z`，对应源码和依赖锁文件随本分支提供。
- 第三方 Rust 与 C/C++ 依赖：版本由 `Cargo.lock`、`vcpkg.json` 和固定 vcpkg 提交记录，各依赖保留原许可证。软件包中自带的第三方许可随原资源保留。
- 单文件 EXE 的 NSIS 封装：NSIS contributors，使用未修改的 NSIS 3.04 / LZMA。许可汇总 `NSIS-LICENSE.txt` 随 EXE 一起展开，涵盖 zlib/libpng 与 LZMA 的 CPL-1.0 等原文；NSIS 来源为 https://nsis.sourceforge.io/。

本分支公开修改版的完整对应应用源码、生成桥接源码、补丁、构建 / 打包脚本和依赖来源。保留原始版权及许可；没有将其重新许可为专有软件。修改来源与构建方式见 `atb/BUILDING.md`。
