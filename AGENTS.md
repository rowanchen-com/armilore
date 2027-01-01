# Armilore 协作约定

- GitHub 仓库以 `armilore` 组织为准。面板为 `github.com/armilore/armilore`，应用商店为 `github.com/armilore/appstore`，定制容器镜像为 `github.com/armilore/containers`。
- 主仓维护 Rust 面板、React 前端、安装器和面板构建。商店负责 Compose 清单与生命周期，镜像仓负责多架构容器镜像。只改任务涉及的仓库。
- 商店应用统一使用 Docker Compose，实例目录为 `docker/apps/<instance>`。Web 引擎和 FastCGI 使用同路径挂载，数据库按协议在容器内执行客户端。变更契约时同步核对商店清单和镜像。
- 版本由用户明确指定。保持 Cargo.toml、Cargo.lock、web/package.json 和 install.sh 一致。构建号独立于版本号。
- 普通分支推送不触发 Actions。面向 main 的 PR 自动运行 CI，也可单独手动检查。按需运行 Build 时选择 local 或 stable，两者都只保存构建产物。正式发布由 Release 调用 Build 和 CI，只有发布任务有写权限。
- 用户要求正式发布时才创建新的稳定版标签。已发布的正式标签和文件保持不变。
- 默认本地只做格式、语法、类型等静态检查。编译和运行测试交给 GitHub Actions。未经要求不启动本地服务或生成测试文件。
- 用户授权推送时，核对远端提交和 Actions 的最终结果。区分构建成功与下载包发布成功。
- 安全入口通过哈希 Cookie `armilore_entrance` 校验，登录后使用干净根路径，兼容外部 `/{entrance}/api/v1` 调用。新增顶层前端路由时同步更新 `src/config.rs` 的 `valid_entrance` 和 `install.sh` 的保留路径表。
- 面板仅按协议与能力抽象，禁止在商店或安装主流程按应用 ID 特判。改动或删除界面功能时同步清理 9 种语言的死键、孤儿组件和未使用依赖。
- 全站仅保留左侧单导航栏，9 种语言等宽。Tabs 激活时字重不变，抽屉默认点击外部收起，异步提交中或点击 Toast 时除外。图标按钮保持清晰像素尺度。Rust 文件严格使用 `snake_case`，禁用 `mod.rs`，前端 `web/src/` 文件和目录严格使用 `kebab-case`。
