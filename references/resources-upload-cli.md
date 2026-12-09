# Shopify 资源管理

## 资源目录与命名

- 图片、视频放入 `<theme-root>/shopify-development/resources/{编辑器中的英文模块名}/`，不进主题 `assets/` 或本 Skill。文件夹名取 section 的 `schema.name` 英文显示值，保留空格和大小写；例如 `abc-brand-story.liquid` 显示为 `Brand Story`，目录就是 `resources/Brand Story/`。翻译键先解析；同名模块或文件系统非法字符须明确目录映射，不擅自缩写。
- 模块 spec 记录 `section_file`、`section_name`、`resource_folder`。本次涉及的旧目录核实归属后迁移，同步引用和 manifest；不合并归属不明的同名目录。写入前按开发规范 §10 更新主题根目录的 `.shopifyignore`。
- 文件名沿用项目规则；无约定时用 `{模块简写}-{端}{用途}图.{原扩展名}`。简写由 section 文件名去掉项目前缀后生成：多词取首字母，单词不超过 6 字母则原样使用，否则取前 4 个小写字母；只含 `[a-z0-9]`，冲突时从最后一段补字母，并记录在 spec。端为 `pc端` 或 `移动端`，例如 `bs-pc端主视觉图.png`；视频将末尾 `图` 换成 `视频`。
- 只导出设计实际存在的端，两端相同只留一份并注明共用。整页截图不当背景或卡片图；参考截图命名为 `{模块简写}-{端}设计参考图.{原扩展名}`。不为统一格式批量改名；必要改名同步引用及 manifest，保留上传追踪信息。导出失败记录缺口，本地图片预览见视觉 QA §5。

## Files 工具

`scripts/upload-resources.cmd` 提供精确文件预检及用户手动上传命令。Agent 可运行 `--dry-run` 准备清单；实际上传由用户执行，工作流见 [SKILL.md](../SKILL.md)。

## 运行与凭证

- Windows 启动器调用 `scripts/upload-resources/upload.mjs`；Node.js 22+，无 npm 依赖。其他系统可直接运行 `node <skill-root>/scripts/upload-resources/upload.mjs`。
- token 仅从进程环境变量 `SHOPIFY_ADMIN_ACCESS_TOKEN` 读取，所需 scopes 为 `read_files`、`write_files`。不接受 `--token`。
- 在受信任的本机凭证流程中配置环境变量。Agent 不把 token 字面值放进命令、项目文档、spec、manifest、回复或日志。项目使用自定义变量名时，`AGENTS.md` 可记录变量名。运行时从该变量读取并在内存中映射，不打印其值。
- 默认 Admin API `2026-10`，可由 `SHOPIFY_ADMIN_API_VERSION` 指定经过验证的稳定季度版本。开始远程操作前先做只读版本预检，每个 API 响应均检查 `X-Shopify-API-Version`；发生版本回退或缺少头信息时停止。
- 版本维护参考：[Shopify API versioning](https://shopify.dev/docs/api/usage/versioning)、[fileCreate](https://shopify.dev/docs/api/admin-graphql/latest/mutations/fileCreate)。2026-10-12 核对。

```powershell
& "<skill-root>/scripts/upload-resources.cmd" --dir "<theme-root>/shopify-development/resources/Brand Story" --store "<store.myshopify.com>" --only "bs-pc端主视觉图.png" --only "bs-移动端主视觉图.png" --dry-run --json
```

`--store` 支持 handle、myshopify.com 域名或对应 HTTPS URL；也可使用已核实的 `SHOPIFY_STORE` 环境变量。资源目录、商店和至少一个 `--only` 必填。`--only` 是目录内的精确文件名，多文件重复传入；拒绝目录、路径穿越、通配符和逗号列表。

`--dry-run` 只读取选中文件并返回商店、绝对路径、SHA-256、大小及同名替换策略；不读取凭证进行鉴权、不访问网络、不创建或更新 manifest。用户自行执行上传时，使用同一命令移除 `--dry-run`。预检不验证远程同名文件或登录状态。

## 文件范围与流程

仅处理 `--only` 指定的 `.png`、`.jpg`、`.jpeg`、`.webp`、`.svg`、`.mp4` 文件；不扫描整目录。点文件、`manifest.json`、文件名包含 `设计参考图` 的截图及不支持的格式均报参数错误。

1. `stagedUploadsCreate` 申请临时凭证；视频提供 fileSize。
2. 直传文件到返回的存储地址。
3. 每次 `fileCreate` 创建一个文件，使用 `duplicateResolutionMode=REPLACE`；单文件请求使文件名与返回 GID 的对应关系明确。
4. 取得 GID 后立即原子保存检查点，再轮询到 READY；每个已完成文件立即保存。

## Manifest 与失败恢复

资源目录内 `manifest.json` 使用版本 2：`{ version, apiVersion, stores: { "store.myshopify.com": { files: { "name.png": entry } } } }`。各商店独立保存哈希、GID、CDN、状态和上传时间，切换目标商店不能复用其他商店结果。

- 同一商店、相同 SHA-256、READY 且有 CDN 的本地记录可复用；这是缓存命中，不表示本次检查了远程文件仍存在。
- 旧版无商店信息的 manifest 保存到 `legacyUnverified`，不直接当作上传成功证据；目标商店重新建立记录。既有替换授权仍按实际文件范围核实。
- PROCESSING 保留 GID，下次优先继续轮询；暂时缺 token 不清除已有检查点。
- FAILED 表示已知失败；修正原因后可重试。网络异常与后续文件失败不清除此前成功的记录。
- fileCreate 发出前记录 UNKNOWN。若响应丢失、进程中断或返回结果无法判定，保留 UNKNOWN，脚本不会自动重放该文件的写入。先在目标商店按准确文件名核实：已创建则补回 GID 并设为 PROCESSING；确认未创建后才能改回 PENDING_UPLOAD 重试。不要仅因超时认定远程未写入。
- 只读查询最多尝试 3 次；mutation 不自动重试结果不明的请求。不要并发运行同一资源目录的上传进程。
- 不自动清除已不在本地目录的 manifest 条目，以保留已上传资源的追踪信息。

## 结果判断

`--json` 返回 `ok`、`store`、`apiVersion`、`manifest`、`files`、`warning`、`skippedMissingToken`。每个文件包含 `name`、`action`、`fileHash`、`gid`、`cdnUrl`、`status`、`error`。

- `action`：reused、uploaded、replaced、polled、skipped、failed。
- 缺 token：`ok=true`、`skippedMissingToken=true` 并提示「媒体待手动上传」，不表示上传成功；新文件记 PENDING_UPLOAD。
- 实际成功：`ok=true`、`skippedMissingToken=false`，每个请求文件均有 READY 状态与相应 CDN。记录 reused 与本次上传的区别。
- 退出码 0 表示命令处理完成（可能缺 token）；1 表示处理失败；2 表示用法错误。退出码不能单独作为上传成功证据。
- 401/403：修复 token 或权限后再运行。版本不符：验证支持版本后更新配置。直传失败：保留其他成功项，下次重试。UNKNOWN：先核实远程结果。

成功后按需将 CDN/GID 记录到模块 spec；预填主题媒体配置仍需对应用户要求。工具只操作 Shopify Files，不推送主题源码、不写入主题 assets。
