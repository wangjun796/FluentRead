# FluentRead 文档翻译原理与流程分析

> 基于 `desktop-simplify` 分支源码核实（2026-12-28）。回答三个问题：**是否分段？是否有整篇上下文？是多段落分析后再翻译吗？**
>
> 结论先行：**是分段翻译的，但不是"无感知逐段直译"**。系统有三层上下文机制（批内多段、文件级摘要、篇章动态证据窗口），执行上按阅读顺序提交使后文可见前文译法。上下文是**有界**的——不是把整篇文章塞进 prompt 的"整文分析"。

---

## 1. 总体管线

```
文件导入
  → 格式解析与分段（core/document.ts 按格式分发到 formats/*）
  → 待译队列（按阅读位置可重排，ui/useDocumentTasks.ts）
  → 拆批（core/translationPolicies.ts：数量上限 + 字符预算）
  → 请求组装（文件级上下文 + 篇章证据 + 术语库 + 字幕邻段）
  → provider 请求（services/translation/client.ts → broker）
  → 微任务逐段提交译文 → 进度 / 续译 / 部分译文恢复 / 重试退避
```

编排入口：[translation.ts](../src/features/document-translation/services/translation.ts)（`services/document-translation` 门面再导出）。

## 2. 是否分段？——是，按格式与版面分段

[document.ts](../src/features/document-translation/core/document.ts) 定义统一的 `DocumentSegment`（段落/块级片段，携带章节归属 `section` 与位置）：

| 格式 | 分段单位 |
|---|---|
| PDF | 版面分析块（标题/正文/图注/表格），扫描页走 OCR 行聚合；混合页有专门合并策略 |
| HTML / Markdown / 纯文本 | 段落级 DOM 节点 |
| DOCX / PPTX | 段落 / 文本框 |
| ePub | 章节内段落（章节即 section 边界） |
| CSV / TSV | 单元格（可按列开关翻译） |
| 字幕 SRT/VTT/ASS | cue（时间轴片段） |
| LaTeX | 命令感知分段 |

分段的意义：译文按段回填原版面（原位渲染/双语导出），并且是续译、校订、去重的最小单位。

## 3. 上下文感知——三层机制

### 3.1 批内上下文：多段合并（"多段落一起分析"）

- **机器批量**（`enableNativeBatch`/`documentBatch`）：一次请求携带多段，模型天然看到批内前后段。
- **AI 多段槽协议**（`aiMultiSegment`）：提示词型服务把多段编成带槽位的单请求，要求逐槽输出。批次按 `boundedBatchLimit` + `takeTranslationBatch`（[translationPolicies.ts](../src/features/document-translation/core/translationPolicies.ts#L24)）从队首在**数量与字符双预算**内尽量多取。
- 协议异常时有界恢复：槽格式错误先补译缺失槽，连续失败才永久降级为逐段；部分译文批次遇错保留已译槽位。
- ⚠️ 桌面壳（TranslateDoc exe）自 0.2.9 起**默认关闭**多段合并——合并批次 + 推理型模型常超 120s 请求超时导致"翻译中断"（[brand.cjs](../client/shell/brand.cjs) `applyBatchGuard`），用户可在文档设置里手动开启。

### 3.2 文件级静态上下文

`buildDocumentContext`（[translationPolicies.ts L77](../src/features/document-translation/core/translationPolicies.ts#L77)）：文件名 + **前 24 段原文预览**，截断至 4000 字符，随每次请求发送（"固定文件级上下文"）。作用：让模型知道在翻哪份文档、大致领域与文风。

### 3.3 篇章动态上下文（discourse）——核心机制

[discourse.ts](../src/services/translation/context/discourse.ts) 的 `createDiscourseContext` 在**单篇材料内存态**维护"原文证据 + 已译对照"，随翻译进度滚动更新：

- **有界窗口选取**（[L349-L362](../src/services/translation/context/discourse.ts#L349-L362)）：文档开头 64 块 + 当前章节全部（≤96 块）+ 当前位置前后 96 块，总量封顶 256 块 / 64,000 字符（`discourseContextLimits`）。
- **已译对照对**：≤64 对，注入参考文本 ≤**2400 字符**——后段翻译时模型能看到前段"原文→译文"样例，保持术语与译风一致。
- **定义句检索**：识别含"首次定义"标记的早先句子（`ParsedDefinitionSentence`），当前段出现的缩写/术语会回溯把定义句作为证据带上。
- **人工确认优先**：用户校订过的译法在参考中显式标记，后续同术语沿用人工译法。
- **按序提交的配合**（[translation.ts L596](../src/features/document-translation/services/translation.ts#L596)）：AI 篇章模式保留**逐段按序**提交——"后文才能使用当前任务已完成的前文译法"。即上下文不是预先分析全文，而是边翻边积累。
- 生命周期：按材料 ID + 语言 + 正文版本隔离，纯内存不落盘，取消/过期回写被拒绝。

### 3.4 辅助一致性机制

- **章节内去重**：同一章节内重复原文只请求一次，译文复用（避免同一术语前后不一致，也省批量预算）。
- **术语库**（glossary）：命中术语强制应用，优先级高于模型自由发挥。
- **个人纠错库**：人工校订句子入库，跨文档同句复用。
- **字幕邻段上下文**（`subtitleContext`）：cue 片段附带相邻字幕帮助理解跨行断句。
- **阅读位置重排**（`applySegmentPriorityOrder`）：从用户当前读到的位置开始优先翻译，使可见区域最先获得带上下文的译文。

## 4. 是"整篇分析后再翻译"吗？——不是，是"有界滑窗 + 顺序累积"

系统**没有**"先通读全文→生成全局译文计划→再逐段执行"的阶段。原因在代码注释中可窥见设计取舍（[discourse.ts 模块边界](../src/services/translation/context/discourse.ts#L6)："不推断实体关系"）：

1. **成本与延迟**：整文 prompt 对 200+ 段论文意味着每请求重复携带全文，token 费用和 120s 超时都不允许。
2. **诚实性**：篇章证据只保留"可核对的原文/译文片段"，不做模型脑补式的全局摘要，避免幻觉污染后续段。
3. **实际效果替代**：远距离一致性由 定义句检索 + 术语库 + 去重复用 + 人工校订沉淀 共同兜底，而非依赖模型记忆全文。

与 PDFMathTranslate 对比：后者同样按段落（doclayout 块）逐段翻译，靠**版面适配**（缩字入框、上标识别）而非整文分析保证质量；FluentRead 在段落级之上多了 discourse 滑窗与纠错沉淀机制。

## 5. 已知局限

- 参考文本封顶 2400 字符：超长章节中相隔很远的两处行文风格无法互见。
- 逐段模式（桌面壳默认）下跨段指代（"it"、"上述方法"）依赖滑窗内证据，窗口外会失准。
- 篇章状态不持久化：换会话/重开文档后从零累积。
- 免费机器翻译线路不支持篇章注入（仅提示词型 AI 服务消费这些上下文）。

## 6. 实践建议（减少生硬/直译）

1. 使用提示词型 AI 服务并在通用设置开启 **AI 上下文**（文档级可单独覆盖 `documentAIContextOverride`）。
2. 对响应快的模型开启「**多段合并翻译**」，批内上下文最充分。
3. 专业术语先建**术语库**——比任何上下文机制都稳定。
4. 对生硬段落用**校订**功能改写，译法进入纠错库后全文复用。
5. 从文档开头顺序翻译（勿频繁跳段重排），保证篇章证据按序累积。

## 7. 关键文件索引

| 职责 | 文件 |
|---|---|
| 分段/领域模型 | `src/features/document-translation/core/document.ts`、`core/formats/*` |
| PDF 版面分段与 OCR | `core/pdfLayoutAnalysis.ts`、`services/pdfOcrPipeline.ts` |
| 拆批/上下文构造策略 | `core/translationPolicies.ts` |
| 翻译编排（进度/重试/降级） | `services/translation.ts` |
| 篇章证据滑窗 | `src/services/translation/context/discourse.ts` |
| 请求发送/多段槽协议 | `src/services/translation/client.ts`、`broker/*` |
| UI 任务队列与开关 | `src/app/document-translation/DocumentApp.vue`、`ui/useDocumentTasks.ts` |
| 桌面壳合批守护 | `client/shell/brand.cjs`（`applyBatchGuard`） |
