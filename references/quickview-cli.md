# QuickView CLI Reference

Read this reference when choosing a command, validating JSON, or diagnosing a visual-capture failure.

Browser testing and screenshots prefer `ego-browser`; see [visual QA tool selection](shopify-visual-checks.md#4-工具选择与隔离). Use QuickView for local-image `--media-map` previews or when ego is unavailable or cannot perform the required capture. Do not repeat an already verified screenshot solely to use QuickView.

## Runtime

- Windows, Microsoft Edge, and Node.js 22 or later.
- The launcher uses the runtime bundled under `scripts/quickview-runtime`.
- Override the runtime directory with `QUICKVIEW_HOME` when testing a newer canonical QuickView checkout.
- No npm dependencies.

## Preferred command

`snap URL FILE --width W --height H [options]` starts or reuses isolated Edge, sets the CSS viewport, navigates, waits, and writes a PNG.

Useful options:

- `--profile NAME`: isolated persistent QuickView profile; use a unique value per Agent.
- `--mobile --touch`: enable Chromium mobile/touch emulation.
- `--dpr NUMBER`: explicit DPR; default 1 keeps PNG dimensions predictable.
- `--selector CSS`: capture one element.
- `--full-page`: capture document content.
- `--reuse`: skip navigation only when the current loaded state is intentional.
- `--visible`: show the dedicated Edge window.
- `--no-wait`: diagnostic-only speed-over-stability mode.
- `--json`: machine-readable result.
- `--media-map FILE`: on `snap`, temporarily display local images for the screenshot, then restore the page DOM.

## Other commands

- `start`: start the dedicated Edge process.
- `open URL`: navigate and run the normal readiness wait.
- `viewport WIDTH HEIGHT`: set the CSS viewport.
- `window WIDTH HEIGHT`: set outer-window bounds; do not use it as a substitute for exact viewport emulation.
- `scroll Y|SELECTOR`: scroll the detected primary scroll container with instant behavior.
- `screenshot FILE`: capture the current state.
- `status`: report process, target, page, viewport, scroll container, and readiness.
- `close`: close only the selected QuickView profile.

## JSON acceptance checks

For every screenshot require:

- `ok=true`.
- `file` equals the intended absolute output path.
- `image.width` and `image.height` match the expected capture mode.
- `page.url` is the exact preview route, not an extension, onboarding, blank, or unrelated user page.
- `page.readyState="complete"` unless a deliberately diagnostic no-wait capture was requested.
- The local image viewer confirms nonblank, correct content.

For hot reuse additionally require `browserReused=true` and `navigated=false`.

For numeric scrolling require `scrollY` equals the requested reachable coordinate and inspect `scrollContainer`. Shopify themes may scroll `document.scrollingElement` on mobile and a viewport-sized wrapper on desktop.

For selector screenshots inspect:

- `screenshot.selection.element`: original element dimensions.
- `screenshot.selection.clip`: actual PNG clip.
- `screenshot.selection.clippedToScrollViewport`: whether nested overflow limited the reliable capture.
- `screenshot.selection.scrollContainer`: detected owner of scrolling.

## Failure rules

Treat these as failures even if a PNG exists:

- Wrong URL, page title, target, or viewport.
- Shopify preview-token, authentication, password, challenge, or generic error page; report the preview as blocked instead of blaming theme code.
- Extension/setup/user-history page.
- Empty, stale, truncated-without-metadata, or dimensionally incorrect image.
- A command reports timeout after the requested action visibly happened.
- Smooth scroll returns before reaching the requested coordinate.
- Multiple Agents share one profile.

Use a fresh profile to diagnose isolation. Preserve output and JSON for evidence, then close the profile.

## 本地图片预览

图片尚未上传 Shopify 时，直接读取模块资源目录，通过 CDP 将图片数据临时送入专用测试浏览器。不启动媒体服务，不上传文件，不修改主题源码或 Schema；截图结束或失败后恢复被修改的 DOM。

在主题已忽略的 `shopify-development/` 内保存映射，例如 `media-preview-desktop.json`。`file` 相对映射文件；selector 必须唯一并限定具体 section 实例。

```json
[
  {
    "selector": "#shopify-section-template--123__brand_story .brand-story__image",
    "mode": "image",
    "file": "resources/Brand Story/bs-pc端主视觉图.png"
  }
]
```

```powershell
& "<skill-root>/scripts/quickview.cmd" snap "<preview-url>" "<qa-output>/desktop.png" --width 1440 --height 900 --profile "module-qa" --media-map "<theme-root>/shopify-development/media-preview-desktop.json" --json
```

- `image`：替换现有 `img`，临时解除该图片及所属 `picture` 的 `srcset`。
- `background`：替换现有元素的 `background-image`，保留其布局样式。
- `append-image`：向现有空媒体容器临时插入 `img`。可用 `attributes` 提供源码中的 `class`、`alt`、`width`、`height` 字符串，不添加为截图调出的样式。此模式不验证 Liquid 实际输出的图片节点。

按真实设计分别准备 desktop/mobile 映射，不用一端图片代替另一端。支持 PNG/JPEG/WebP/SVG；本地视频播放不在此命令范围内。图片必须成功解码，否则截图失败；selector 缺失或不唯一也失败。若 Liquid 空态省略了整个媒体容器，记录该项待真实配置后验证，不为截图改写主题结构。

截图 JSON 的 `screenshot.localMedia` 记录模式、selector、文件绝对路径、SHA-256 和图片原始尺寸，交付时标明这是本地图片预览。它用于检查图片下的布局、比例和裁剪，不证明 Shopify 配置、图片 filters、CDN、加载性能或端资源分流正确。不要把映射中的本地路径或 data URL 写进主题源码。

维护此能力时运行 `node --test <skill-root>/scripts/tests/local-media.test.mjs`；测试使用隔离 Edge 与本机 HTTP 页面，检查截图变化、响应式视口、失败恢复和媒体未发送到服务器。
