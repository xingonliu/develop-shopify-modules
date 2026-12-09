# Shopify 主题开发规范

本文件按目录提供主题开发约定，仅阅读与当前修改有关的章节。完成条件与授权统一见 [SKILL.md](../SKILL.md)。

## 目录

1. 任务范围与工具
2. 项目初始化与上下文
3. Design Audit + Normalized Spec
4. 布局、样式、媒体与兼容性
5. Schema 配置
6. 命名、DOM 与 JavaScript
7. Product Form、Cart 与 Variant
8. 可访问性与多语言
9. 文档与静态检查
10. 上传、拉取与远程复核
11. 跨项目默认约定

## 1. 任务范围与工具

- 执行范围和阶段授权遵循 [SKILL.md](../SKILL.md)，项目约定用于补充具体实现要求。
- 只跟随用户当前明确给出的目标。已被拒绝或撤回的方向从本次影响的代码、规格、资源和说明中移除，只交付最终意图状态。
- 查询库、框架、SDK、API、CLI 或云服务的当前文档时使用 Context7：先 resolve library ID，再用完整问题 query docs；版本明确时选版本 ID。普通重构、业务逻辑和代码审查不因此查询文档。
- 读取 Figma 节点时优先使用项目约定且可用的 Figma MCP/channel，按实际任务加载相应设计工具指南。

## 2. 项目初始化与上下文

- 先定位当前主题根目录，读取适用于目标文件的 `AGENTS.md`。每个主题只在根目录初始化一次，从 `sections/` 等子目录进入时也使用同一份项目记忆。
- 根目录缺少 `AGENTS.md` 就创建。文件已存在时保留原有指令与结构，把新约定补到对应章节；没有合适章节时再追加「主题开发约定」。暂时没有可核实的约定时，新文件只写标题，已有文件无需改动。本地说明按 §10 加入主题的 `.shopifyignore`。
- 旧项目若有 `shopify-development/project-overview.md`，首次迁移时核对仍有效的约定，去重合并到根 `AGENTS.md`，保留旧文件。在根文件中留一行迁移来源，后续据此跳过旧总览，项目约定只维护在根文件中。
- 初始化时顺着可用的设计样式和主题样式入口核对字体分级。对已确认的映射，写清设计角色（如模块标题、正文）、实际复用的 CSS 变量、class 或主题 setting，以及相对源码路径。桌面与移动端的用法有差异时再注明。只有设计定义时可记设计样式名和来源，等主题有对应实现后再补映射。
- 初始化时必须确认容器内容宽度与 3 档左右边距，并落地到主题 `Width` 模板设置及根 `AGENTS.md`：
  1. 先从设计稿或现有主题源码获取**内容宽度**（宽屏最大内容宽度）；**获取不到时直接向用户询问**。
  2. 确认**手机端断点宽度**与**手机端左右边距**（优先从主题既有断点及移动设计稿提取；无法确定时向用户询问）。
  3. 确定内容宽度后，**必须向用户询问** `内容宽度 > x > 手机端宽度` 中间区间的左右边距，不得因设计稿未提供中间屏稿而主观假设。
  4. 在 `config/settings_schema.json` 中新增独立的 `Width` 模板设置分组（若尚未建立），支持配置 3 档宽度与边距参数，并在主题全局样式入口（如 `layout/theme.liquid` 的 `{% style %}`）映射为对应的 3 档宽度 Token、边距 Token 及统一消费 Token。
  5. 将 3 档视口区间、默认数值、宽度 Token、边距 Token、`settings_schema.json` setting ID 和样式输出路径写入根 `AGENTS.md`。已有有效配置与记录时直接复用，不重复询问或重复创建。
- 写回前判断这条信息会改变后续哪个模块的实现选择，并核实其设计、源码或用户约定依据。例如可记录哪个容器已包含页面边距、商品卡加购应复用哪个 snippet。相同事实只写一次，失实时原位修正。单模块的设计差异留在模块规格，临时预览地址和验收截图留在当次交付。

- 从目标文件及直接依赖查找既有容器、tokens、breakpoints、snippet、custom element、事件或表单流程。按需扩展查找范围，首次导出媒体时再创建对应资源目录。
- 不主观假设容器宽度、边距、断点、页面路径、商店、主题 ID、cart/product form 模式。未知值从设计、主题源码和项目上下文提取。
- 默认跳过 Git 查询和操作；只有项目明确是 Git 仓库且用户任务需要时才使用。绝不以 Git 回滚覆盖用户文件。
- 优先复用主题能力。禁止为单个模块孤立重写标准业务流程。

## 3. Design Audit + Normalized Spec

- 按设计新增或重做模块时，整理实现所需的 `Design Audit + Normalized Spec`；已有规格可用时只补本次差异。按实际内容记录层级、设计宽度、路径、selector、容器、媒体、排版、交互、Schema 和数据来源。
- 列出本次需要的图片、视频；已有可用资源直接复用，缺少时导出到模块资源目录并按第 5 节命名。本地图片预览见视觉 QA §5。
- 将设计差异分类为：
  - `设计意图`：保留。
  - `Figma 误差`：有已认可的项目归一规则时按其处理，不单凭数值接近认定为误差。
  - `技术适配`：记录 Shopify 动态数据、媒体比例、响应式、浏览器兼容或可配置 Schema 等原因。
- 同类近似值如 `19/20/21px`，只在已有项目约定或明确设计依据支持时归一；影响外观且无依据的调整先向用户确认，其余工作继续。
- 规格只记录影响实现或验收的决策，不为不存在的组件或交互填写完整清单。小修可在交付中说明，无需新建规格。
- 实现与验收使用同一口径：原始设计，加项目已认可并记录的归一规则及用户确认的例外。规格遗漏不构成放宽验收的理由；无设计稿的修复按用户要求和主题既有行为验证。
- 本次修改使已有模块规格失实时同步修正；跨模块约定按 §2 写回。

## 4. 布局、样式、媒体与兼容性

- 以当前主题和设计为准确定义容器、页面边距和断点；禁止把 `1200px`、`16px` 等作为跨项目固定标准。
- 优先复用主题 container/page-width class、CSS 变量、settings schema、section spacing 和 responsive breakpoint。
- 颜色、排版、spacing、radius、shadow 优先沿用已记录的设计映射，并在源码中核实实际定义；没有映射时查主题现有 tokens。排版按对应视口核对字族、字号、字重、行高和字距，匹配时直接引用已有变量或 class。
- 映射与当前设计稿冲突时以当前稿为准。保留匹配的样式，仅在模块作用域实现有差异的部分，例如单个活动标题的移动端字号。单次例外不足以修改全局 token 或项目约定；设计系统或用户已确认的项目级变更再按 §2 更新记忆。
- 媒体高度由固有比例、`aspect-ratio` 或基于宽度的比例决定；避免固定高度导致裁剪、拉伸或移动异常。
- 使用 Shopify image filters，设置合理输出宽度、`srcset`/sizes、lazy loading 和 alt；首屏关键图可按性能需要避免 lazy。
- 分别配置和输出 desktop/mobile 媒体。当前视口不得加载另一端不需要的图片或视频。
- 考虑 Safari/iOS Safari：`position: sticky`、`100vh/100dvh`、`aspect-ratio`、`object-fit`、`backdrop-filter`、滚动容器、输入样式、视频自动播放和 touch 事件必须有项目兼容写法或合理 fallback。
- 移动端禁止无业务意义的 hover/active、颜色、阴影、透明度、缩放动画。
- 点击元素不得出现蓝色、灰色或半透明 tap highlight；可在模块作用域使用 `-webkit-tap-highlight-color: transparent`，但不得移除键盘 focus outline。
- 新建 Banner 按项目设计或运营需求提供 `Float Header` 开关；已有 Banner 不因本次小修补加该功能。

### 容器宽度与 3 档响应式边距

- 主题容器按 3 档视口拆分并定义明确的**宽度 Token** 与**边距 Token**（使用项目前缀 `{prefix}`，不把固定 px 数值写死为跨项目默认值）：
  - **宽屏档（`视口 > 内容宽度`）**：`--{prefix}-width-desktop`、`--{prefix}-gutter-desktop`；
  - **中间档（`手机端宽度 < 视口 ≤ 内容宽度`）**：`--{prefix}-width-tablet`、`--{prefix}-gutter-tablet`；
  - **手机档（`视口 ≤ 手机端宽度`）**：`--{prefix}-width-mobile`、`--{prefix}-gutter-mobile`；
  - **统一响应 Token**：`--{prefix}-content-width`、`--{prefix}-content-gutter`，随视口断点自动映射到对应档位，供模块内层容器直接消费。
- 3 档宽度与边距参数统一由 `config/settings_schema.json` 的 `Width` 模板设置驱动，通过全局样式入口注入 `:root`。默认推荐宽屏与中间档采用平滑收缩（如 `min(var(--{prefix}-width-desktop), calc(100% - 2 * var(--{prefix}-gutter-tablet)))`），避免内容宽度临界点贴边或突跳；若需严格按可配断点分段，必须在 Liquid `{% style %}` 中动态输出 `@media` 规则（CSS `@media` 条件不能直接使用 `var(...)`）。
- 全宽模块的内层容器复用统一宽度/边距 Token 并居中，禁止硬编码容器宽度或左右边距；已有父容器提供左右边距时不再重复叠加。所有已确认的 Token 变量名、对应 setting ID 与数值均记录在根 `AGENTS.md` 中。

### 模块上下留白

- 上下留白指模块边界到首个、最后一个内容块之间的距离。每端只有一套 Top/Bottom spacing 配置，当前视口的实际留白直接等于对应配置值；由一个层级承载，优先复用主题已有配置与样式。
- 不得把固定外侧 padding/margin、主题 spacing class 或额外留白层与这套配置叠加。设计需要的模块留白写进配置默认值。卡片、按钮等内容块自身的内边距和内容块之间的 gap 按设计保留，不作为第二套模块上下留白。
- 新建模块提供 Desktop/Mobile 独立的上下留白及留白背景色；已有模块仅在本次涉及时修改。上方默认 `0`，下方按用户明确值或对应端设计确定并记录。背景色默认与模块一致、可独立配置；用 padding 或留白层承载，不用 margin 承载背景色。
- 验收时在受影响端检查两组值：上下均为 `0` 时没有额外模块留白；设为非零值时实际留白等于设定值。检查主题 wrapper、首尾子元素 margin 和伪元素是否重复贡献距离；例如设为 `24px`，不能实际变成 `24px + 32px`。未做实际渲染检查时只报告静态核对。

## 5. Schema 配置

- 主题编辑器显示的文案统一使用英文，包括 section/block/preset 名称、配置项 label、分组标题、说明、占位提示及选项文案。使用 `t:` 翻译键时，同步对应 Schema locale 的展示值，确保编辑器仍显示英文。店铺前台运营内容及其默认值按店铺语言和用户要求处理。
- 所有页面可见运营内容都通过 Schema settings/blocks 配置：标题、副标题、正文、按钮文案/链接、图片、图标、视频、产品、集合、标签和列表内容。禁止在 Liquid 中硬编码运营内容。
- 需要跨 section 复用、嵌套编辑或 app block 时，检查主题是否支持 Theme Blocks，再选用相应结构；固定结构用 section settings 或普通 section blocks。
- 非必要不写文案或图片 fallback，避免隐藏配置缺失。
- 按钮及其他导航链接在目标地址未提供或无法确定时，不要猜测商品、集合或外部地址，也不要因链接未确定而隐藏已有文案的按钮。已明确提供或已配置的有效链接保留，不覆盖；表单提交及其他动作型按钮仍使用原有动作逻辑。
- 上下留白配置遵循 §4。Desktop/mobile 图片、视频和有端差异的图标使用独立设置，按视口加载。
- 全局 3 档容器宽度设置落在 `config/settings_schema.json` 独立的 `Width` 分组，可配置 3 档宽度与对应左右边距（分组名、label、info 统一英文，默认值取初始化阶段确认值）。保留主题原有 `Layout` / `page_width` 等既有配置不改名、不删除；使用 `range` 时遵守 `(max - min) / step + 1 <= 101`，跨度较大或需精确到 `1px` 时改用 `number`。
- 未经用户明确要求，禁止把图片或视频写入主题 `assets/`，也禁止在 Schema 默认值或模板 JSON 里填写图片。对应 setting 必须留空，使用项目约定空态（元素缺席或占位底色）。不得用纯色或临时图冒充图已落地。
- 导出资源时读取 [资源管理](resources-upload-cli.md) 的目录与命名规则；不导出时无需加载上传工具细节。
- 不得写入本地磁盘路径、聊天软件截图或未上传的 `shopify://shop_images/...`。Files CDN/GID 默认只记录到 manifest 和模块 spec；用户明确要求预填媒体配置时使用已验证的资源引用。
- 设计图标优先从设计源提取；图标不得直接硬编码在 Liquid/CSS/JS，必须提供语义明确的 `icon`、`icon_image`、`icon_svg` 等配置。未经用户要求，图标位图同样不得写入 `assets/`。
- 技术标识（setting `id`、`type`、选项 `value`、翻译键、文件名、代码引用）保持原有有效格式，不随意改名或改变已保存配置的含义。
- setting ID 和后台 label 必须见名知意；技术 ID 使用语义明确的标识，禁止 `text1`、`image2` 等无语义命名。
- Shopify `range` 选项数必须满足 `(max - min) / step + 1 <= 101`。
- Section 文件名优先简短、准确并使用项目前缀。团队可约定不超过 25 个字符，但不要将该偏好当成 Shopify 文件名的通用硬限制；平台 Schema 限制以当前文档和 Theme Check 为准。

## 6. 命名、DOM 与 JavaScript

- 新增 section、snippet、asset 使用统一项目前缀：`{prefix}-hero.liquid`、`{prefix}-feature-grid.liquid`、`{prefix}.css`、`{prefix}.js`。
- 新增 class、ID、JS selector 使用模块前缀；禁止 `.banner`、`.title`、`.button-wrap` 等污染全局的通用名称。命名必须精确、自解释；结构必须清楚。
- 写 Liquid/HTML/CSS 前先确定信息层级、blocks、desktop/mobile 布局、媒体与文本关系、SEO 和可访问性。
- DOM 保持简洁、语义明确、嵌套合理；不为视觉效果堆无意义 wrapper。
- 代码保持直接、可读，只满足当前需求。函数保持简单实用。防御性逻辑、额外抽象、wrapper 仅在有明确需求或现有用法支持时引入。多模块复用的结构才抽 snippet；少量一次性代码不过度抽象。
- 默认保留现有接口及已保存配置的兼容性。仅在本次需求确实需要改变接口时，更新受影响的调用方与相关文档、验证；不把局部修改扩展成全主题迁移。兼容层是否保留按实际消费者和迁移范围判断。Schema setting ID、已上线 JSON template 实例值、商户已配置内容属于生产数据，未获明确要求不得改名或删除。
- 注释只说明非显而易见的意图、约束、边界情况或权衡，且必须与代码一致。为变量、复杂判断、关键 DOM、自定义元素、关键 data 属性、状态关系和事件绑定写必要注释；不写解释显然赋值或标签的噪音注释。
- JavaScript 优先沿用项目现有组织方式。没有既有约定时，可参考 type definitions、inputs and outputs、constants、state and variables、derived values、functions、listeners、lifecycle hooks 分段，必要时使用 `// -- Section Name`。这是团队可选风格，不是 Shopify 技术要求；不为统一格式重排无关代码，也不创建空段。
- 展示型 section 尽量不写 JS。必须使用时限制在当前 section，优先复用主题 custom element/事件，并兼容 Theme Editor 的 section load/unload。

## 7. Product Form、Cart 与 Variant

- 优先使用 Shopify `{% form 'product', product %}` 与主题现有 product form、buy buttons、variant picker。
- 优先检查并复用 `snippets/product-form.liquid`、`snippets/buy-buttons.liquid`、`sections/main-product.liquid`、`assets/product-form.js`、`assets/cart.js`、`assets/global.js`、`assets/theme.js` 或项目等价文件。
- 不得写死 variant ID，不得绕过主题 variant 状态管理。
- 不得为单个模块独立实现 `/cart/add.js`、购物车刷新、错误、loading 或 cart count 更新。
- 自定义入口必须接入主题 loading、错误提示、cart drawer/notification、cart count、sold out/unavailable、quantity、selling plan 和事件体系。
- 所有加购入口必须提供加载态，包括商品页、商品卡片、快捷加购、弹窗和悬浮按钮。有效提交后立即显示清晰的加载反馈并阻止重复提交；保持按钮尺寸稳定，不遮挡无关操作。成功或失败后均结束加载态，按最新商品状态恢复按钮；成功提供购物车反馈，失败显示可理解的错误并允许重试。复用主题现有状态与反馈机制。
- 优先使用 Shopify 原生对象、filters、forms 和 routes，如 `routes.cart_add_url`、`routes.cart_url`、`routes.search_url`。

## 8. 可访问性与多语言

- 图片提供合理 alt；链接用于导航，button 用于动作；表单控件关联 label。
- Drawer、popup、accordion、tab 和切换状态提供正确的 role、aria 属性、focus 管理和键盘路径。
- 不移除 focus 状态；标题层级按页面结构使用，不为样式滥用 `h1`。
- 固定系统文案进入主题 locales；运营可编辑文案进入 Schema。

## 9. 文档与静态检查

- 文档按第 2、3 节的实际需要维护；不因小修创建全套项目文档。
- `theme check --path` 接受主题根目录，不提供单文件 `--only`。在主题上下文运行 `--output json`，再按本次修改文件及必要直接依赖筛选报告；同时保留完整命令退出码及范围外问题数量，不能将筛选结果称为全主题通过。可使用 [CLI 工具](shopify-cli-tools.md) 的 `theme-check --only`，该参数由包装脚本筛选输出，不传给 Shopify CLI。
- 按修改内容选择 Liquid、Schema JSON、CSS/JS 语法、selector 作用域、range 限制、文件名、媒体分流或 locale key 检查；初始化或修改 `Width` 模板设置时，同步核对 `config/settings_schema.json` JSON 合法性与 setting ID 唯一性、`layout/theme.liquid`（或全局样式入口）的 3 档 Token 映射，以及根 `AGENTS.md` 中的 Token 记录一致性。
- 检查通过后按 [SKILL.md](../SKILL.md) 的完成条件继续或交付，报告实际验证范围。

## 10. 上传、拉取与远程复核

- 主题源码 push/pull 的授权见 [SKILL.md](../SKILL.md)。本节处理源码同步；Files 媒体上传见 [resources-upload-cli.md](resources-upload-cli.md)。
- 操作前核实商店、主题 ID、主题名称、主题根目录和精确文件清单。已有授权覆盖目标与范围时直接执行；缺少必要信息或范围发生变化时才询问。
- 只上传本次任务修改文件。每个文件使用独立 `--only`；禁止用逗号拼成一个参数。
- Push/pull 保留 `--nodelete`，避免删除范围外文件。
- CLI 参数和输出格式统一查阅 [CLI 工具](shopify-cli-tools.md)，升级后以当前 `--help` 为准。
- `--store`、`--theme`、`--path`、`--only` 不保存公共固定值；每次根据当前项目和用户确认填写。
- 项目存在本地说明、规格、Agent 文件或模块资源目录时，创建或更新的是主题根目录 `.shopifyignore`，不是 Skill 目录下的文件。至少忽略：

```text
AGENTS.md
AGENTS.MD
shopify-development/*
shopify-development/resources
shopify-development/resources/*
```

资源目录必须单独列出，不得只依赖 `shopify-development/*` 间接覆盖。这些条目属于当前主题项目，换项目时在那个主题根目录各写一份。

- 上传完成不能只依赖 `Theme upload complete`。将相同文件从同一远程主题拉取到主题项目之外的独立临时目录，逐文件比较 SHA-256；全部 `MATCH` 才能报告上传成功。
- 临时目录必须是精确、已验证的路径。复核完成后按安全删除规则移除，不得删除主题根目录或宽泛路径。

### 工具入口与原生回退

优先使用 [CLI 工具](shopify-cli-tools.md)：`theme-push` 自动回拉同一文件清单并输出 SHA-256 结果，`theme-verify` 只复核远程，`theme-pull` 拉取到明确指定目录。准备计划用 `--dry-run`，已有授权覆盖后移除该参数执行。

用户明确要求覆盖当前本地主题时，才将 `theme-pull --path` 指向本地主题根目录。普通上传复核始终使用 `theme-verify` 管理的独立临时目录。

若当前 CLI 与包装器不兼容，先检查 `version`、`help`。确需原生命令时保留本节的精确 `--only`、`--nodelete`、明确目标和回拉哈希规则；原生命令参数与输出差异统一维护在 CLI 工具说明中，不复制另一份命令清单。

## 11. 跨项目默认约定

- 通用开发规则维护在本 Skill。项目特有的命名、设计、工具或审批约定按 §2 维护在主题根 `AGENTS.md`。商店、主题 ID 等项目值不得写死在 Skill 中。
- 仅在用户提出更新要求时修改本 Skill。
