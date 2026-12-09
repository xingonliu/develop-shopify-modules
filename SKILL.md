---
name: develop-shopify-modules
description: Develop, fix, and validate Shopify theme modules, and initialize project conventions in the theme's AGENTS.md. Includes local media previews, resource preparation, and scoped theme synchronization. Use for theme source work, not Shopify apps or unrelated store administration.
---

# Develop Shopify Modules

遵循适用的 `AGENTS.md`；用户当前要求与已有授权优先。连续完成本次实现和必要验证，不重复索取已获授权。

## 核心约定

- 编辑器展示文案统一英文；前台运营内容通过 Schema 配置。
- 模块上下留白只由一套当前端配置值控制，不叠加固定外侧 padding/margin。具体实现与验收见开发规范 §4。
- 容器宽度与左右边距采用 3 档响应 Token（宽屏、中间区间、手机端），由主题 `Width` 模板设置驱动并记录在根 `AGENTS.md`。细则见开发规范 §2、§4、§5。
- 媒体放在 `shopify-development/resources/{编辑器中的英文模块名}/`，同步 `.shopifyignore`。未经明确要求不进主题 `assets/`，不预填媒体配置。
- 复用主题容器、样式、product form、cart、variant 和事件体系。

## 执行与授权

- 首次进入主题，按[开发规范 §2](references/shopify-theme-rules.md#2-项目初始化与上下文)在主题根目录初始化 `AGENTS.md`（含 3 档内容宽度与左右边距采集、`Width` 模板设置与 Token 映射）。后续开发先读其中的项目约定，再看目标文件和直接依赖。仅在发现可复用的约定或已有条目失实时写回。
- 检查范围与修改风险相称；完整视觉验收按请求执行，用户明确跳过的检查不追加。只复测受影响部分，完成后停止。
- 浏览器测试优先使用 `ego-browser`，包括截图、响应式、交互和问题排查；先读取其 skill 并运行 `ego-browser skill` 获取当前版本用法。QuickView 保留本地图片映射预览，其他浏览器和独立 Playwright 按视觉 QA §4 的降级或专项条件使用，不重复验证同一检查项。
- 源码 push/pull 前明确商店、主题和精确文件清单；已有授权覆盖即执行，否则先完成准备。`theme dev` 会远程上传和持续同步，按已授权预览范围使用，优先复用已有服务。
- Files 由用户上传。未上传图片可用 QuickView `--media-map` 验证布局；真实配置和 CDN 加载另行验证。

## 按任务读取

已读且未变化的资料不重复加载。

| 任务 | 读取与入口 |
| --- | --- |
| 开发、修复 | [开发规范](references/shopify-theme-rules.md)：新增模块必读 §4–6；布局或边距修改必读 §4；涉及加购必读 §7。其余按目录选取。 |
| 媒体导出、命名、预检 | [资源管理](references/resources-upload-cli.md)；`scripts/upload-resources.cmd --dry-run`，实际上传命令供用户执行。 |
| 视觉或交互验证、截图 | [视觉 QA](references/shopify-visual-checks.md)，按影响选择检查项，优先使用 `ego-browser`。 |
| 本地图片映射预览、截图降级 | [QuickView](references/quickview-cli.md)；仅在需要 `--media-map` 或 ego 无法完成所需截图时使用。 |
| Shopify CLI、源码同步 | [CLI 工具](references/shopify-cli-tools.md)；`scripts/shopify-tools.cmd list` 发现命令。同步另读开发规范 §10。 |

## 交付

说明修改、实际检查和未验证项；附使用过的视觉证据、生成的资源清单或远程回拉哈希结果。工具故障只阻塞依赖步骤，不报告虚假通过。
