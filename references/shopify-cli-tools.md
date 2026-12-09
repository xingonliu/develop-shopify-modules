# Shopify CLI 可执行工具

这是 Skill 内的脚本工具集，由 Agent 通过终端执行。加载 Skill 提供入口和操作说明，不会把脚本注册到 MCP/function tool 列表；`agents/openai.yaml` 的 dependencies 也不是脚本工具注册器。先用 `list` 发现工具，按需用 `help`；不需每次读取实现源码。

## 入口与运行时

```powershell
& "<skill-root>/scripts/shopify-tools.cmd" list
& "<skill-root>/scripts/shopify-tools.cmd" version
& "<skill-root>/scripts/shopify-tools.cmd" help --command "theme push"
```

需要 Node.js 22+ 与 PATH 中的 Shopify CLI。Windows 自动定位 npm 安装的 CLI 入口，用 Node 参数数组启动，避免拼接 shell 命令；其他安装布局可配置 `SHOPIFY_CLI_JS` 为 CLI 的 `bin/run.js`。跨平台入口：`node <skill-root>/scripts/shopify-tools/tools.mjs`。

2026-10-12 已用本机 CLI **4.9.3** 的各命令 `--help` 和 [Shopify CLI 官方文档](https://shopify.dev/docs/api/shopify-cli) 核对。升级后出现参数不兼容时先运行 `version`、对应 `help`，不要猜测参数或自动升级。

## 工具目录

| 工具 | 参数 | 实际行为 |
| --- | --- | --- |
| `version` | 无 | CLI 版本 |
| `commands` | 无 | `shopify commands --json`，发现其他命令 |
| `help` | `--command "theme push"` | 只输出指定命令帮助 |
| `theme-list` | `--store`；可选 `--path --role --auth-alias` | 列主题 ID、名称和状态，原生命令支持 JSON |
| `theme-info` | `--store`；可选 `--theme --path --auth-alias` | 当前环境或指定主题信息，原生命令支持 JSON |
| `theme-check` | `--path`；可选重复 `--only`、`--config`、`--fail-level error或warning或info` | 整主题分析，按文件筛选报告 |
| `theme-dev` | `--store --path`；可选 `--theme`、重复 `--only`、`--port --live-reload --allow-live --auth-alias` | 前台运行，远程开发主题上传与热同步 |
| `theme-push` | `--store --theme --path`、重复 `--only`；可选 `--allow-live --auth-alias` | 精确文件上传，自动回拉比较 SHA-256 |
| `theme-pull` | `--store --theme --path`、重复 `--only`；可选 `--auth-alias` | 拉取到明确目录，可能覆盖同名本地文件 |
| `theme-verify` | 同 pull，但 `--path` 是本地主题根目录 | 回拉至独立临时目录并比对，不覆盖本地源码 |
| `theme-open` | `--store --theme`；可选 `--path --editor --auth-alias` | 打开预览或主题编辑器，会打开浏览器 |
| `theme-package` | `--path` | 原生 CLI 在本地生成主题 ZIP |
| `theme-console` | `--store`；可选 `--path --url --auth-alias` | 交互式 Liquid REPL，需要终端会话 |

包装工具要求 `--theme` 使用数值 ID，避免同名主题歧义。`--only` 必须是精确主题相对文件，不接受通配符、目录穿越、逗号列表。push/pull/verify 必须提供非空清单；dev 的 only 只是热重载过滤，不承诺限制初始化上传。

现有媒体与截图工具保留独立入口：[upload-resources](resources-upload-cli.md)、[QuickView](quickview-cli.md)。发布、删除主题、登出、软件升级不属于日常模块工具集；确有需求时用原生 CLI 并核实对应授权。

## 计划、执行与结果

所有工具支持 `--dry-run`：仅输出参数数组、目标与副作用，不调用 CLI、不写文件、不鉴权。`list` 不需要该参数。已有用户授权覆盖目标与范围时，检查计划后直接执行；dry-run 不构成额外审批步骤，也不代表已获授权。

```powershell
& "<skill-root>/scripts/shopify-tools.cmd" theme-push --store "<store>" --theme "<theme-id>" --path "<theme-root>" --only "sections/example.liquid" --only "assets/example.css" --dry-run
```

执行时移除 `--dry-run`。`theme-push` 默认自动回拉复核，全部 MATCH 才 `ok=true`；发现 DIFF、MISSING 或期间本地文件变化（LOCAL_CHANGED）时返回失败，并保留工具创建的临时目录。成功时只清理该次创建、验证过位于主题外的临时目录。

```powershell
& "<skill-root>/scripts/shopify-tools.cmd" theme-check --path "<theme-root>" --only "sections/example.liquid"
```

Theme Check 的 `--path` 是主题目录，官方没有 `--only` 单文件执行参数。这里的 `--only` 只过滤 JSON 诊断，保留 `checkedScope=entire-theme`、`cliExitCode` 和 `omittedFileCount`。报告只说明选定文件范围是否通过；必要时将受影响依赖列入清单。工具不执行自动修复。

普通命令返回 JSON 包装结果，原生命令输出位于 `stdout`/`stderr`；list/info/push 的原生 stdout 本身是 JSON 字符串。pull/dev/open/package/console 原生命令没有结果 `--json`，包装器不会追加；check 使用 `--output json`，`--json-schema` 不是 JSON 结果开关。dev/console 使用前台 stdin/stdout，结束后才返回包装结果，通过执行器的会话 ID 管理与停止。

退出码：0 表示该工具范围完成；1 表示校验、验证或处理失败；2 表示工具参数错误。原生命令失败保留其非零退出码。缺少登录时 `--no-input` 使命令退出并给出诊断；需要登录则走明确的交互流程，不在后台等待。

## 授权和配置边界

- push、dev 会远程写入；pull 会本地覆盖；open 会开浏览器；package 会生成 ZIP。按已有用户请求处理副作用。
- push/pull/dev 固定 `--nodelete`，push 不包含 `--publish`。`--allow-live` 仅用于用户要求的线上主题修改，不因遇到报错自动添加。
- theme-dev 默认使用开发主题，只在请求指定主题时传 `--theme`；端口默认 9292，监听 127.0.0.1。优先复用正确的已有预览。
- 子进程去除继承的 `SHOPIFY_FLAG_*`，防止遗留 publish、only、autocorrect 等标志改变范围。参数明确传入；项目 `shopify.theme.toml` 与 `.shopifyignore` 仍需核对。
- 不接受 token/password 参数。主题凭证使用已配置 CLI 登录态或 `SHOPIFY_CLI_THEME_TOKEN`；Files 上传使用独立的 Admin token 环境变量。需要其他凭证或包装器未覆盖的能力时，核对官方帮助并通过受信任的环境配置调用原生 CLI，不将凭证放到可见命令行。
- dry-run 不检查登录、远程主题存在性、角色或网络。执行前核实商店、主题 ID/名称/角色、根目录和文件范围。

## 回归测试

维护脚本时运行 `node --test <skill-root>/scripts/tests/tools.test.mjs <skill-root>/scripts/tests/upload.test.mjs`。测试只使用临时目录、模拟 CLI 和模拟 HTTP，不上传商店；线上验证仍需具体目标和操作授权。
