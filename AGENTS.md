# Armilore 协作约定

- 主仓维护 Rust 面板、React 前端、安装器和面板构建。商店负责清单与配方，软件包仓负责运行时二进制。只改任务涉及的仓库。
- 版本由用户明确指定。保持 Cargo.toml、Cargo.lock、web/package.json 和 install.sh 一致。构建号独立于版本号。
- 普通分支推送不触发 Actions。面向 main 的 PR 自动运行 CI，也可单独手动检查。按需运行 Build 时选择 local 或 stable，两者都只保存构建产物。正式发布由 Release 调用 Build 和 CI，只有发布任务有写权限。
- 用户要求正式发布时才创建新的稳定版标签。已发布的正式标签和文件保持不变。
- 默认本地只做格式、语法、类型等静态检查。编译和运行测试交给 GitHub Actions。未经要求不启动本地服务或生成测试文件。
- 用户授权推送时，核对远端提交和 Actions 的最终结果。区分构建成功与下载包发布成功。
