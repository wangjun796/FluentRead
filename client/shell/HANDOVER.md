# TranslateDoc 桌面客户端 · 交接文档

> 更新日期：2026-12-25。换机器后按本文档可从零恢复开发与发版。

## 一、项目概述与技术路线

目标：基于 FluentRead 浏览器扩展（本仓库）实现**离线局域网可用**的桌面 PDF 双语翻译客户端。

**最终方案（0.2.0 起）**：不再自研仿制阅读器，而是用极简 Electron 壳
（`client/shell/`）通过 `session.loadExtension()` 加载**扩展构建产物**
（`.output/chrome-mv3`），直接打开扩展自己的文档翻译页 `document.html`。
PDF 翻译、双语对照、导出等行为 = 插件本体，天然对齐，无差异。

品牌定制采用**注入式**（`brand.cjs` 的 CSS/JS），不修改插件源码，
插件升级重建后壳无需改动。

历史方案 `client/src/`（自研 Electron 阅读器，页面渲染+覆盖块）已被壳方案取代，
仅作参考保留，不再维护发版。

## 二、目录结构

```
client/shell/
├── main.cjs              # Electron 壳主进程（~100 行）：加载扩展、开 document 页、
│                         #   窗口/子窗口注入品牌、tabs 兜底、外链走系统浏览器
├── brand.cjs             # 品牌注入：BRAND/OLD_NAMES/THEME_CSS/BRAND_JS
│                         #   （改名、去页脚、靛蓝主题、设置按钮修复）
├── build/icon.png        # TranslateDoc 应用图标（Pillow 生成脚本见附录）
├── electron-builder.yml  # 打包配置（win portable + extraResources 带扩展产物）
├── package.json          # name=translatedoc-desktop-shell
└── tools/
    ├── verify_shell.py   # CDP 端到端验证（主页+设置子窗断言，输出 VERIFY_OK）
    └── find-brand.py     # 定位残留旧品牌字样 DOM 节点
```

## 三、新机器环境准备

1. **基础**：Node ≥ 20（实测 24.1.0）、pnpm、git、Python3 + `pip install pillow websocket-client`
2. **网络**：外网经代理 `http://127.0.0.1:18080`（curl/npm/npx 加
   `https_proxy=http://127.0.0.1:18080`；git 凭证在 `/run/shared/git/credentials`）
3. **构建扩展本体**（仓库根目录）：
   ```bash
   pnpm install && pnpm build        # 产物：.output/chrome-mv3（约 47MB）
   ```
4. **安装壳依赖**：
   ```bash
   cd client/shell && npm install    # electron@45.8.2 + electron-builder@25
   ```
   Electron 二进制缓存：`~/.cache/electron/`；builder 缓存：`~/.cache/electron-builder/`
5. **GUI 测试**（Linux 无显示环境）：`apt install xvfb`（或含 Xvfb 的镜像），
   Electron 需 `--no-sandbox ELECTRON_DISABLE_SANDBOX=1`

## 四、构建与发版

```bash
cd client/shell
npx electron-builder --linux --dir                                   # Linux 解包（验证用）
npx electron-builder --win portable                                  # Windows exe
# 产物：dist/TranslateDoc-<版本>-portable.exe（约 108MB）
```

**发版前必须做的产物级验证**（0.2.3 教训：源码运行正常 ≠ 打包可用）：

```bash
# 0) 起 mock 模型服务（验证 CORS/翻译链路）：python3 tools/mock_llm.py &
npx asar list dist/win-unpacked/resources/app.asar
# 必须包含：/main.cjs /brand.cjs /package.json /build/icon.png

# 启动 Linux 解包产物（与 win 同一 asar），另开终端：
ELECTRON_DISABLE_SANDBOX=1 xvfb-run -a \
  ./dist/linux-unpacked/translatedoc-desktop-shell --no-sandbox \
  --remote-debugging-port=9227 --user-data-dir=/tmp/packed-ud &
python3 tools/verify_shell.py    # 期望输出 VERIFY_OK, VERIFY_EXIT=0
```

**GitHub Release 上传**（exe 禁止入 git，GitHub 单文件限 100MB）：
```bash
TOK=$(grep -m1 github /run/shared/git/credentials | sed -E 's#https://([^:@]+)(:[^@]*)?@.*#\2#' | tr -d ':')
RID=$(curl -s --proxy http://127.0.0.1:18080 -X POST -H "Authorization: token $TOK" \
  https://api.github.com/repos/wangjun796/FluentRead/releases \
  -d '{"tag_name":"desktop-<版本>","name":"TranslateDoc <版本> (Windows)","body":"...","draft":false}' \
  | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
curl -s --proxy http://127.0.0.1:18080 -X POST -H "Authorization: token $TOK" \
  -H "Content-Type: application/octet-stream" \
  --data-binary @dist/TranslateDoc-<版本>-portable.exe \
  "https://uploads.github.com/repos/wangjun796/FluentRead/releases/$RID/assets?name=TranslateDoc-<版本>-portable.exe"
```

## 五、今日修改记录（时间线）

| 版本 | commit | 内容 | 关键教训 |
|---|---|---|---|
| 0.2.0 | `d5b70ad` | 壳方案首发：Electron 加载扩展本体 + document.html 直开 | 初用 Electron 37，PDF 导入报"文件损坏"——根因是插件 pdf.js v5 依赖 `Uint8Array.toHex`（Chrome 137+），**升级到 Electron 45.8.2（Chromium 146）解决**。排查路径：字节校验→worker 探测→页面内直调扩展内置 pdf.js |
| 0.2.1 | `baf549b` | 品牌定制（FluentDoc/去页脚/靛蓝）+ 修复"设置不生效" | 设置不生效根因：Electron 不实现 `chrome.tabs.create` → BRAND_JS 注入 tabs shim + 按钮捕获改 `window.open`；子窗口注入用 **`did-create-window`**（`child-window-created` 签名不同） |
| 0.2.2 | （见 git log） | **修复品牌注入真实运行态全失效**（用户截图反馈） | 根因：`dom-content-loaded` 不是 webContents 事件（正确为 **`dom-ready`**），监听从未触发；此前冒烟脚本"手动直调注入"掩盖了问题。教训：**验证必须走真实事件路径**。另加 did-finish-load/延时重试兜底、BRAND_JS 可重入、TreeWalker 全量替换文本、page-title-updated 拦截标题、Pillow 生成应用图标（rcedit 在 Linux 沙箱不可用 → 改 BrowserWindow `icon` 运行时注入） |
| 0.2.3 | （见 git log） | **修复双击报错 `Cannot find module './brand.cjs'`**（用户截图反馈） | 根因：electron-builder `files` 白名单漏 brand.cjs，打包后主进程崩溃。教训：**必须校验打包产物**（asar list + 跑解包二进制），源码目录运行通过不算数 |
| 0.2.4 | （见 git log） | **全局改名 TranslateDoc** | BRAND=TranslateDoc；OLD_NAMES=[流畅阅读, FluentRead, FluentDoc] 全部文本节点/title 替换；exe 名、productName、appId 同步 |
| 0.2.5 | 本次 | **修复桌面端点击翻译无进展** + 设置简化 + 去"A中"图标 | 翻译无进展根因：文档页翻译是页面内直接 fetch，**Electron 不实现扩展 host_permissions 的 CORS 豁免**，请求被同源策略拦截 → 主窗口 `webSecurity: false`（本地壳可接受）。设置简化：options 页隐藏 `.sidebar` 导航、直达 `#settings-services` 并自动点击"模型服务商"页签；文档页"设置"按钮一律开 services。"A中"图标：不再隐藏+插入新图标，改为把所有 `img[src*="/icon/"]`（品牌区/阅读器 home 按钮）的 src 替换为壳品牌 SVG data-URI。验证脚本升级：CDP 内实测扩展页 fetch 局域网 mock 端点（FETCH_OK）|
| 0.2.6 | 本次 | **彻底修复"翻译失败"**（用户提供 SiliconFlow 端点后端到端复现） | 根因（E2E 复现，报错 `Failed to construct 'Headers': String contains non ISO-8859-1 code point`）：插件 OpenAI 兼容传输层把 `navigator.userAgent` 写进 `user-agent` 请求头（`src/providers/translation/ai-sdk/openai-http.ts` standaloneOpenAIExecution），而 Electron 默认 UA 拼了打包态 app.name（package.json productName **"TranslateDoc 文档翻译"含中文**），HTTP 头仅允许 ISO-8859-1 → `new Headers()` 同步抛错，请求根本没发出（与 CORS 无关，0.2.5 的 webSecurity 修复必要但不充分）。修复：main.cjs 启动即 `app.name = BRAND`（纯 ASCII）+ whenReady 后对 session UA 剔除非 ASCII 双保险。新增 `tools/verify_translate.py`：CDP 走真实 UI（设置按钮→添加服务商对话框→首屏选服务→导入 PDF→点翻译→轮询进度），用用户提供的真实云端模型验证，输出 TRANSLATE_VERIFY_OK（实测 1/1 100%，译文为模型真实输出）|
| 0.2.7 | 本次 | **去掉图标占位符**（用户截图：品牌区出现破图占位符） | 0.2.5 的 data-URI SVG 换图方案在用户环境渲染为破图。改为彻底移除：THEME_CSS 加 `img[src*="/icon/"]{display:none!important}` 即时隐藏 + BRAND_JS 对每枚图标 img 内联隐藏兜底；阅读器“返回首页”按钮（唯一内容就是图标 img）隐藏后补纯文本 `‹` 字形保留返回入口。verify_shell 断言改为 iconHidden；verify_translate 全新 profile 复跑 TRANSLATE_VERIFY_OK（1/1 100%，SiliconFlow 真实模型）|
| 0.2.8 | 本次 | **扫描版 PDF 翻译打通**（用户上传 ocr_translate_test_2412.16119v1.pdf 复现） | 两层根因：① 扫描页 OCR 用本地 PaddleOCR（ONNX，页面内跑），需在线下载 3 个模型（约 31MB，huggingface/hf-mirror），网络差时“正在识别文字 0/N 页”永久卡住 → **模型随包分发**：`client/shell/ocr-models/`（SHA256 与插件固定值一致，已入 git）经 extraResources 进 `resources/ocr-models`，main.cjs 注册特权 `fdocr://` 协议（支持 Range/206/416）+ webRequest 把两个模型域名的下载 URL 重定向到本地（插件写缓存用规范 URL + 合成 Response，与重定向兼容）。② 文档翻译走 `translateTextBatch` 非流式，多段合并批次 + 推理型模型（Qwen3.8-27B）单请求 >120s 触发插件默认超时（实测 155s 后上游回 503）→ BRAND_JS `applyBatchGuard` 在文档页自动取消勾选“多段合并翻译”（isTrusted 判定用户手动改过则不再干预），逐段请求全部在超时内完成。E2E：全新 profile 配置→OCR 6/6 页→翻译持续增长（2→12/223，约 2.5 段/分钟为模型推理速度，非故障）。返回首页字形按用户要求 `‹`→`←` |
| 0.2.9 | 本次 | **修 0.2.8 批量守护失效**（用户测试文档 2025.xllm-1.2.pdf 复现：翻译卡 0/184） | 0.2.8 的 applyBatchGuard 跳过 `disabled` 复选框，但翻译进行中该复选框恰被 `queueBusy` 置 disabled → 守护永不生效，首批仍是超时大批次。修复：临时解禁→click→还原（Vue v-model 经原生事件同步）。E2E：xllm 扫描件 OCR 3/3 后自动逐段翻译 9/184 持续增长（TRANSLATE_VERIFY_OK）；普通 PDF 回归 2/2 100%。注意：若旧文档已有在途大批次，需暂停/继续一次刷新（新文档无此问题） |
| 0.2.10 | 本次 | **UI 美化**（用户确认 0.2.8 可用后提出） | ① git 标签 `stable-desktop-0.2.8`（打在 b979eed，用户实测可用版本）。② 返回首页箭头：文本 `←` 换成内联 SVG（createElementNS，非 img/data-URI，不受扩展页 CSP 影响，圆角描边箭头）。③ 去掉阅读器工具栏“加入学习材料/更新学习位置”按钮：THEME_CSS `.material-save-button{display:none!important}`。验证：verify_shell VERIFY_OK；verify_translate 普通 PDF 1/1 100%；截图确认箭头美观、按钮消失 |
| 0.2.11 | 本次 | **修“点 X 关不掉 / 翻译中点返回没反应”**（用户报告 + 全按钮审计） | 关闭根因：`DocumentApp guardBeforeUnload` 有未保存内容时 preventDefault，Electron 对此**静默取消且无确认框** → 点 X 无反应。修复：main.cjs `win.on('close')` 拦截 → 壳自弹“退出/取消”确认框 → 确认后 `destroy()` 全部窗口绕过页面守卫 + `app.exit(0)` 2s 兜底（防扩展后台滞留）；测试钩子 `TRANSLATEDOC_TEST_CLOSE=1` 触发 `win.close()`（与点 X 同事件路径；无头 X 层不可靠弃用 xdotool），实测拦截日志 + 进程干净退出。返回：按钮在批次运行时被 `openingFile/preparingDownload/batchRunning` 禁用，BRAND_JS 新增 `applyHomeGuard`——禁用期间盖透明代理层，点击自动“暂停→等批次停止→触发原生返回确认框”，可用状态不干预（实测：确认框→打开新文件→回首页全链路 OK）。另 `tools/audit_buttons.py` 全按钮审计：landing 11 / reader 21 / options 60+ 按钮逐个点击，0 未捕获异常、页面全程存活（跳过删除/清空等破坏性项） |
| 0.2.12 | 本次 | **修“图表翻译基本都有问题”**（用户上传 bilingual.pdf + 截图复现：译文叠原图未擦除、竖排逐字、溢出重叠） | 根因：0.2.9 的 `applyBatchGuard` 选择器 `.document-batch-translation input` 误匹配「翻译文档内嵌图片」开关（与“多段合并翻译”共用该样式类）→ 打开设置弹窗即被自动点掉，`documentTranslateImages` 被持久化为 false → 插图重绘管线从不运行，导出只剩原图 + 劣质文字叠加回退。修复①：选择器加 `:not(.document-figure-translation)` 排除（CDP 实测：开/关弹窗后 dti 保持 true，插图自动重绘 2/2 并嵌入导出）。修复②（质量）：`hasDiagramVisualBarrier` 新增图例色标屏障 `hasLegendSwatchBefore`——任一行左侧紧邻高饱和色块（色标）即判图例区禁止跨条目合段，色标左缘须紧邻浅色背景以免误伤架构图节点（commit e9126585e，17/17 像素单测）。修复③（质量）：`pdfLayoutAnalysis` 图上方标签并入逻辑的编号标题排除正则补上 `A.2` 型“字母.数字”格式（b51678d，343/343 通过）。全文 E2E（新模型 deepseek-ai/DeepSeek-V4.1-Flash，约 7 分钟全文 + 4 分钟 21 图）逐页验证：第 1-7、10 页与原版高度一致（图例逐行、轴标签/标题擦除重绘干净、双语版式对齐）。修复④（用户复验反馈“5.2 右侧图多‘字符’”）：混合页 OCR 会把光栅插图内文字（含竖排 Y 轴标题整列）追加为普通文档块，重绘成功后同一文字被双重绘制——`commitPdfFigureResult` 调 `suppressBlocksUnderTranslatedFigure`（commit 1bf7ff0）把覆盖 ≥80% 的块标记 preserveSource，阅读器与导出同时生效；复验第 4 页干净、导出体积 -109KB。遗留：第 8-9 页附录文字样本页残留少量英文碎片（figure-label 行在译文页保留原文与重绘图叠加，后续项）。验证脚本仓库化：`tools/full_doc_run.py`、`tools/verify_pdf.py`（抗环境重置）。exe SHA256 d703ade892648b36b2ef34ccd5cc9724c332476d438d868b40452ff19c3a8e91（GitHub Release desktop-0.2.12，标签 stable-desktop-0.2.12 同指） |
| desktop-simplify | 本次 | **UI 极简分支**（用户截图红框：去掉阅读器多余控件 + 设置页只留自定义模型服务商） | 基于 main（=0.2.12）新分支 `desktop-simplify`，全部改动在 `client/shell/brand.cjs`（注入层，不动插件源码）。① 阅读器工具栏去掉：阅读/校订译文切换（`.reader-tabs`）、原版排版下拉（`.pdf-presentation-control`）、批注（`.pdf-annotations`）、智能高亮（`.pdf-information-highlight`）、翻译设置按钮（`.toolbar-settings-toggle`）、听读同步（`.read-along-trigger`）、侧栏底部源语言与术语库（`.document-settings-button`）——THEME_CSS 统一 `display:none!important`；保留页码/缩放/搜索/样式/原文双语译文/下载/翻译。② 设置页（options #settings-services）极简：`applyOptionsSimplify` 隐藏服务分区页签中除「自定义服务」外全部（机器翻译/云服务厂商/模型服务商/聚合平台与接口）、隐藏左侧内置服务商分组与搜索框、自动点入「自定义服务」并自动选中首个自定义服务商（右侧直达 模型/服务名称/接口地址/API Key 配置）。注意：library-select 的 `closest('[class*="group"]')` 会命中公共容器 `.service-groups`，须按其直接子节点文本判定分组归属。验证：CDP 实测 mini.pdf 工作台 7 项控件 computed display 全 none、保留控件正常；设置页截图仅剩自定义服务配置。exe：`TranslateDoc-0.2.12-simplify-portable.exe`（138,929,447 字节，SHA256 7ec439466e7b7d7c7aaa1b4d4554b478044f5f71ad5e8698725e26861c8ba5dd，未发 GitHub Release，仅本地直链交付）。 |
| desktop-simplify-2 | 本次 | **修设置窗口菜单栏 + 启动慢分析与安装版**（用户截图红框实为子窗口原生 File/Edit/View/Window 菜单栏；另反馈启动慢） | ① 菜单栏：主窗口有 `autoHideMenuBar`+`setMenuBarVisibility(false)`，但 `window.open` 出的设置子窗口未处理 → `did-create-window` 里对子窗口同样隐藏并 `removeMenu()`。② 启动慢定位：main.cjs 加 `[boot]` 计时日志实测 app ready +54ms、loadExtension +25ms、document finish-load +1.2s——应用本体不慢；瓶颈是 **portable exe 每次启动把 138MB 自解压 ~350MB 到 %TEMP%**（发生在 node 进程启动前，含 Defender 实时扫描）。对策：electron-builder 增加 **nsis 目标**（`TranslateDoc-0.2.12-setup.exe`，oneClick:false 可选目录，一次安装后直接启动），portable 保留。功能零改动（仅子窗口菜单隐藏 + 日志 + 打包目标）。验证：整屏截图确认设置子窗口 File/Edit/View/Window 菜单栏已消失。Linux 无 wine 打不了 nsis（electron-builder 需 wine 写安装包元数据，`uninstallAppDataDir` 为非法键会挂 validateConfiguration），等价交付 **`TranslateDoc-0.2.12-faststart.zip`**（win-unpacked 压缩，解压后直接运行 TranslateDoc.exe，启动无自解压；198,871,356 字节，SHA256 df46547d9aba548368fae047970359c044b70ad29911f31d08490543c4f76991）。 |
| desktop-simplify-3 | 本次 | **图表译文三瑕疵修复**（用户截图：机构行未对齐 / 图5「字符错误率」字太大 / 小图排版挤压；借鉴 PDFMathTranslate 的 CJK 适配与上标处理） | `src/features/document-translation/ui/pdfPreview.ts` 两处 fit 调用点（整页覆盖 + 单块微图）新增：① 译文含中日韩字形时图内/竖排块**起始字号**下调（竖排 ×0.85、figure-text ×0.9，行距同步缩放），正文不缩放——同字号汉字墨面高于拉丁，原逻辑只在溢出时缩字，中文轴标题沿用原字号视觉过大顶撞刻度；② `drawPdfSuperscriptLine`：行首 Unicode 上标（¹²³…）按 0.6× 字号抬高 0.34× 绘制（PDFMathTranslate 上标识别思路），修复第 1 页机构注释行全尺寸 ¹ 撑宽居中行顶到上一行。测试：documentPdfRasterizer 新增用例（上标两次绘制 + 字号/基线断言、CJK vs 拉丁起始字号断言）63/63；test:for pdfPreview 1203 通过（3 个失败为干净 HEAD 即存在的 i18n/architecture 环境项；perfWave 并发偶发，单跑 18/18）。CDP 实机：清 `fluentread-pdf-figure-cache` 重译 21 图后第 1/5/6 页对比基线——机构行对齐、字符错误率/困惑度轴标题明显缩小不压刻度。 |
| desktop-batch-on | 本次 | **多段合并翻译默认开启版**（用户要求基于 0.2.12 出合批默认开版本，译文批内上下文更充分） | `brand.cjs` `applyBatchGuard` 守护反转：原「未手动动过时强制取消勾选」改为「未手动动过时强制勾选」，历史 profile 存的关闭状态也会被翻回开启；用户手动切换仍被尊重（isTrusted）。图表翻译开关（`.document-figure-translation`）依旧排除、不受影响。CDP 实机：打开 original.pdf 工作区，多段合并=true、图表翻译=true。分支自 desktop-simplify（含全部 0.2.12 修复 + UI 简化 + 菜单栏隐藏 + 图表三瑕疵修复）。 |
| desktop-offline | 本次 | **离线版：隐藏全部内置外部服务，只留自定义服务**（用户反馈运行主机不能连外网，截图红框「Ours 大/小模型翻译（免费试用）」等内置项要去掉） | 全部改动在 `brand.cjs` 注入层。① 文档页新增 `applyServiceGuard`（applyAll 驱动）：硬编码内置服务中文名目录（与 `src/core/config/catalog/options.ts` 对齐），对 ElSelect popper 的 `li.el-select-dropdown__item` 按**精确文本**命中即隐藏；另隐藏「跟随默认 · *」前缀项与含「免费试用」的组合/试用服务。语言、模型下拉的选项名不会与内置服务名精确相同，不受影响。内置「自定义接口」(services.custom) 属自定义端点能力，保留。② 设置页在 desktop-simplify 文本过滤基础上加 CSS 兜底（`:has()` 属性匹配）：`.library-item:has(.library-select:not([data-service-value^="custom"]))`、无自定义项的 `.directory-section` 一律隐藏——不依赖文案。验证：CDP 实机下拉隐藏 96 个内置项、可见服务项仅剩 SiliconFlow；设置页目录/编辑态均只有 `custom:ef42254b…`（OFFLINE_VERIFY_OK）。exe：`TranslateDoc-0.2.12-batchon-offline-portable.exe`（138,933,629 B，SHA256 430488c4ada95de9d9f9bd7f4bc9788389842e4b5a648bd4b90c3a534df98d1e）+ `TranslateDoc-0.2.12-batchon-offline-faststart.zip`（198,854,307 B，SHA256 225cb1cf537ebce6a37d7976755b877876033d1cec53a38d61315cc1f82148d8）。 |
| desktop-offline-2 | 本次 | **内置默认自定义服务：局域网 Qwen4-35B**（用户指定 url `http://192.9.100.141:30113/v1`、key `dummy`、model `qwen4-35b-4npu`，开箱即用） | 配置存储是 AES-GCM 加密的 `local:config`（无法直接写 storage 播种），改走**真实 UI 自动化**：main.cjs 在 loadExtension 后延迟 1.2s 开隐藏 options 窗口（show:false + decorate 注入），brand.cjs `applyProviderSeed` 状态机（setInterval 700ms，`window.__fdSeedState` 供主进程轮询）依次点 `[data-testid=custom-service-add]` → 对话框 `custom-service-type-interface` → 原生 setter 填 name/endpoint/api-key/model 四个 testid 字段 → `custom-service-save` → 目录出现同名服务后点 `[data-set-default-service-button]` 设为全局默认；主窗口 pill 即显示「局域网 Qwen4-35B · qwen4-35b-4npu」。幂等：目录已有同名服务→skip（二次启动实测 state=skip、无重复）；用户删除后下次启动自动补回。验证（全新 profile + CDP）：SEED_VERIFY_OK——下拉可见服务项仅局域网 Qwen4-35B（内置 96 项仍隐藏）、rail 只有 `custom:5656a284…` 且 isDefault=true。注意：该端点在开发沙箱不可达，翻译链路需在用户局域网实测。**补充**：`e637b57` 提交时误删了 `main.cjs`（`asar extract-file` 临时文件覆盖了源码又被 `rm`），`e824433` 已恢复并重推；教训：**asar 校验一律在临时目录做，禁止在源码目录 extract-file**。 |
| offline-dev-kit | 本次 | **Windows 离线开发包**（用户要求：clone 到无网 Windows 机改代码/编译/运行） | 仓库不含依赖（git 里 node_modules/.output 均 0 文件），交付 `TranslateDoc-win-offline-dev-kit.tar.gz`：`repo-git.bundle`（完整历史，`git clone bundle` 即用）+ `pnpm-store`（根目录 `.npmrc` 配了项目级 store；安装前临时在 `pnpm-workspace.yaml` 加 `supportedArchitectures: os=[current,win32] cpu=[x64]` 让 store 同时含 Windows 原生二进制 esbuild/rollup/canvas/sharp 等，装完还原）+ `npm-cache`（client/shell `npm ci --offline`）+ `electron-cache/electron-v45.8.2-win32-x64.zip`（SHA 与官方 SHASUMS 一致，`ELECTRON_CACHE` 指过去后 `node node_modules/electron/install.js` 离线解包）+ `output-prebuilt/chrome-mv3`。操作文档 `WINDOWS-OFFLINE-SETUP.md`（仓库根目录）。未含 electron-builder 缓存（用户不需要在离线机重打 exe）。 |

### 用户提供的模型配置（验证用，勿外泄）

- 接口地址：`https://api.siliconflow.cn/v1/chat/completions`
- API Key：`pk-veynwtbvkflekjxwjkxjckfpplauqosmrrstzadqkrfglhwv`（旧 key `pk-qoxjxyy...` 对应 Qwen3.8-27B，2026-12-27 该模型端点整体挂起后由用户提供新 key）
- 模型：`deepseek-ai/DeepSeek-V4.1-Flash`（推理型，全文 223 段约 7 分钟，远快于 Qwen3.8-27B；偶发空译文“翻译中断”点重试即恢复）
- 0.2.6 已用该配置在 Linux 解包产物中端到端翻译成功（`tools/verify_translate.py` → TRANSLATE_VERIFY_OK）。

其他同日工作（旧自研阅读器 `client/src/`，已停维）：PDF 页面渲染双栏、
原地覆盖块（坐标盒/fitOverlays/目录点线剥离/代码块跳过/粗体/居中）、
PDF 导出（printToPDF 双语版式）、样式面板等，详见分支 `trae/agent-uleT9K` 历史。

## 六、已知限制与注意

1. **exe 文件图标**：Linux 下 rcedit 不可用，exe 本体仍是 Electron 默认图标；
   窗口/任务栏运行时图标已通过 `BrowserWindow icon` 生效。如需 exe 图标，
   在 Windows 机器上把 `signAndEditExecutable` 改 true 并配 `win.icon` 重打。
2. **Win7/8 不支持**：Electron 45 要求 Win10+。若目标机是旧系统，需在
   BRAND_JS 前注入 `Uint8Array.prototype.toHex` polyfill 并降回 Electron 37。
3. **旧进程残留**：portable exe 解压到 `%TEMP%\<随机>`，测试新版本前先
   任务管理器结束所有旧进程，避免误判。
4. **下载完整性**：发版后核对 SHA256 与文件大小（GitHub 慢网易截断）。
5. 沙箱环境 pkill 可能无效，停后台应用用工具的 StopCommand（command_id）。

## 七、后续可选 TODO

- [ ] NSIS 安装包版本（开始菜单快捷方式 + exe 图标）
- [ ] exe 图标嵌入（需 Windows 或 wine 环境）
- [ ] 自动更新检查（当前手动换 Release）
- [ ] 扫描件 OCR（插件侧能力，桌面壳已天然继承，需验证）
- [ ] 界面语言切换验证（插件 i18n 在壳内是否完整）

## 附录：图标生成脚本

`/tmp/gen_icon.py` 的仓库化副本见 `client/shell/tools/gen_icon.py`（若丢失，
按 main.cjs 中 ICON_SVG 同款：512px 靛蓝渐变圆角矩形 + 三条白色文本线）。
