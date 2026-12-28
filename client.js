window.__ModuleLoader__.load({
  id: 'dsh-follow-up-prompts',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    // 浮层必须挂到 body 上：dock 容器会裁剪超出其范围的定位元素。
    // 宿主没有暴露 react-dom 时退化为不显示浮层，其余能力照常。
    let createPortal = null
    try {
      const ReactDOM = require('react-dom')
      if (ReactDOM !== null && typeof ReactDOM.createPortal === 'function') createPortal = ReactDOM.createPortal
    } catch {
      createPortal = null
    }

    /** 本插件在 locale 服务里的命名空间。 */
    const NS = 'follow-up-prompts'
    /** 与 Host 半保持一致：读取建议的 projection key。 */
    const PROJECTION_KEY = 'followUpPrompts'
    /** 与 Host 半保持一致：读取输入历史的 projection key。 */
    const HISTORY_KEY = 'promptHistory'
    /** 没有历史时的空列表；固定引用，避免每帧都当成新数组。 */
    const EMPTY_TEXTS = Object.freeze([])
    /** 卡片上最多显示的字符数，超出截断成省略号，完整文案交给悬停浮层。 */
    const MAX_CARD_CHARS = 40
    /** 悬停多久后弹出浮层，避免鼠标划过时闪一下。 */
    const HINT_DELAY = 250
    /** 单击后等多久再追加/取消到草稿：这段时间内的第二击按双击（直接发送）处理。 */
    const CLICK_DELAY = 250
    /** 宿主把每个会话的草稿持久化在这个前缀下（`dsh.conversation.<sessionId>`）。 */
    const DRAFT_STORAGE_PREFIX = 'dsh.conversation.'
    /** 发出后最多等多久把内容读回来：超过这个窗口就不回填，避免旧草稿在将来某次清空时突然冒出来。 */
    const RESTORE_WINDOW = 10000
    /** 「优化」接口：与 Host 半的 OPTIMIZE_PATH 完全一致（宿主要求 `/api/` 开头）。 */
    const OPTIMIZE_ROUTE = '/api/followUpPrompts.optimize'
    /** 优化幅度的选择存在这里：刷新页面后仍然记得上次选的档。 */
    const OPTIMIZE_MODE_KEY = 'dsh.follow-up-prompts.optimizeMode'
    /** 来源颜色与徽章只用于本地诊断；正式发布默认保持常规建议条。 */
    const SHOW_SOURCE_KEY = 'dsh.follow-up-prompts.showSource'
    function readShowSource() {
      try {
        return window.localStorage.getItem(SHOW_SOURCE_KEY) === '1'
      } catch {
        return false
      }
    }
    /** 一次优化最多等多久：比 Host 的 30 秒略长，让 Host 的超时先发生，这里只兜断网。 */
    const OPTIMIZE_TIMEOUT = 40000
    /** 「已优化 · 还原」在原位留多久：够看清并点还原，又不会一直占着一行。 */
    const OPTIMIZE_DONE_MS = 15000
    /** 失败原因在原位留多久。 */
    const OPTIMIZE_ERROR_MS = 8000

    /** 组件内文案兜底（locale 未注册时也能显示英文）。 */
    const FALLBACK = {
      'suggestions.label': 'Follow-up prompts',
      'source.agent': 'Agent',
      'source.model': 'Independent model',
      'source.agentHint': 'Submitted by the main Agent with full task context',
      'source.modelHint': 'Generated separately by the suggestion model',
      'suggestion.send': 'Send',
      'suggestion.sendHint': 'Send this instruction',
      'suggestion.dismiss': 'Hide these suggestions',
      'nav.prev': 'Scroll suggestions left',
      'nav.next': 'Scroll suggestions right',
      'hint.rule': 'Click to append to the input; click again to remove · double-click sends · ↑ sends now · ↑↓ browses history when empty',
      'notice.unavailable': 'Suggestions unavailable',
      'optimize.label': 'Optimize',
      'optimize.hint': 'Rewrite the draft into a clearer instruction (Cmd/Ctrl+Shift+Enter)',
      'optimize.modeGroup': 'How far the rewrite goes',
      'optimize.modeClear': 'Clearer',
      'optimize.modeStructure': 'Structure',
      'optimize.modeClearHint': 'Fill in what the draft omits, keep it one paragraph',
      'optimize.modeStructureHint': 'Allow a short list and implied constraints',
      'optimize.running': 'Optimizing…',
      'optimize.cancel': 'Cancel',
      'optimize.done': 'Optimized',
      'optimize.restore': 'Restore',
      'optimize.stale': 'Draft changed, not overwritten',
      'optimize.references': 'Inline references would be lost',
      'optimize.reason.unchanged': 'Already clear',
      'optimize.reason.empty': 'Nothing to optimize',
      'optimize.reason.invalid': 'Nothing to optimize',
      'optimize.reason.tooLong': 'Draft too long to optimize',
      'optimize.reason.injection': 'Draft skipped: it reads like model instructions',
      'optimize.reason.marker': 'References would be lost',
      'optimize.reason.timeout': 'Timed out',
      'optimize.reason.noRoute': 'No model available',
      'optimize.reason.busy': 'Already running',
      'optimize.reason.model': 'Optimization failed',
      'optimize.reason.network': 'Network unavailable',
    }

    /** 两类词典；扁平点分 key，与 locale 服务约定一致。 */
    const en = {
      'suggestions.label': 'Follow-up prompts',
      'source.agent': 'Agent',
      'source.model': 'Independent model',
      'source.agentHint': 'Submitted by the main Agent with full task context',
      'source.modelHint': 'Generated separately by the suggestion model',
      'suggestion.send': 'Send',
      'suggestion.sendHint': 'Send this instruction',
      'suggestion.dismiss': 'Hide these suggestions',
      'nav.prev': 'Scroll suggestions left',
      'nav.next': 'Scroll suggestions right',
      'hint.rule': 'Click to append to the input; click again to remove · double-click sends · ↑ sends now · ↑↓ browses history when empty',
      'notice.unavailable': 'Suggestions unavailable',
      'optimize.label': 'Optimize',
      'optimize.hint': 'Rewrite the draft into a clearer instruction (Cmd/Ctrl+Shift+Enter)',
      'optimize.modeGroup': 'How far the rewrite goes',
      'optimize.modeClear': 'Clearer',
      'optimize.modeStructure': 'Structure',
      'optimize.modeClearHint': 'Fill in what the draft omits, keep it one paragraph',
      'optimize.modeStructureHint': 'Allow a short list and implied constraints',
      'optimize.running': 'Optimizing…',
      'optimize.cancel': 'Cancel',
      'optimize.done': 'Optimized',
      'optimize.restore': 'Restore',
      'optimize.stale': 'Draft changed, not overwritten',
      'optimize.references': 'Inline references would be lost',
      'optimize.reason.unchanged': 'Already clear',
      'optimize.reason.empty': 'Nothing to optimize',
      'optimize.reason.invalid': 'Nothing to optimize',
      'optimize.reason.tooLong': 'Draft too long to optimize',
      'optimize.reason.injection': 'Draft skipped: it reads like model instructions',
      'optimize.reason.marker': 'References would be lost',
      'optimize.reason.timeout': 'Timed out',
      'optimize.reason.network': 'Network unavailable',
      'optimize.reason.noRoute': 'No model available',
      'optimize.reason.busy': 'Already running',
      'optimize.reason.model': 'Optimization failed',
    }
    const zh = {
      'suggestions.label': '后续指令建议',
      'source.agent': '主 Agent',
      'source.model': '独立生成',
      'source.agentHint': '由主 Agent 结合本轮任务上下文提交',
      'source.modelHint': '由独立的建议模型在回合结束后生成',
      'suggestion.send': '发送',
      'suggestion.sendHint': '直接发送这条指令',
      'suggestion.dismiss': '收起这些建议',
      'nav.prev': '向左查看更多建议',
      'nav.next': '向右查看更多建议',
      'hint.rule': '点击追加到输入框，再次点击移除 · 双击直接发送 · ↑ 立即发送 · 空输入框 ↑↓ 翻看历史',
      'notice.unavailable': '建议功能不可用',
      'optimize.label': '优化',
      'optimize.hint': '把草稿改写成更清晰的指令（Cmd/Ctrl+Shift+Enter）',
      'optimize.modeGroup': '改写幅度',
      'optimize.modeClear': '清晰化',
      'optimize.modeStructure': '补结构',
      'optimize.modeClearHint': '补全省略，不拆条',
      'optimize.modeStructureHint': '允许拆成要点、补上隐含约束',
      'optimize.running': '优化中…',
      'optimize.cancel': '取消',
      'optimize.done': '已优化',
      'optimize.restore': '还原',
      'optimize.stale': '草稿已修改，未覆盖',
      'optimize.references': '引用无法保留，未优化',
      'optimize.reason.unchanged': '已是清晰指令',
      'optimize.reason.empty': '没有可优化的内容',
      'optimize.reason.invalid': '没有可优化的内容',
      'optimize.reason.tooLong': '草稿过长，未优化',
      'optimize.reason.injection': '草稿疑似指令注入，已跳过',
      'optimize.reason.marker': '引用无法保留，未优化',
      'optimize.reason.timeout': '优化超时',
      'optimize.reason.noRoute': '没有可用的模型',
      'optimize.reason.busy': '正在优化中',
      'optimize.reason.model': '优化失败',
      'optimize.reason.network': '网络不可用',
    }

    const CSS = [
      // 整条与 composer 同宽，靠宿主的 stack gap 与输入框隔开。
      '.nsx-dock{box-sizing:border-box;width:calc(100% - var(--dsh-composer-side-clearance,0px) * 2 - var(--dsh-composer-dock-inset,0px) * 4);margin:0 auto;}',
      '.nsx-bar{display:flex;align-items:center;max-width:calc(var(--dsh-composer-card-max-width,100%) - var(--dsh-composer-dock-inset,0px) * 4);margin:0 auto;}',
      '.nsx-row{position:relative;flex:1 1 auto;min-width:0;}',
      '.nsx-row[data-source="agent"] .nsx-card{border-color:var(--dsw-alias-brand-primary);}',
      '.nsx-row[data-source="model"] .nsx-label{color:var(--dsw-alias-label-secondary);}',
      // 建议横向排列；放不下时在这里横向滚动，滚动条隐藏，靠两端箭头提示还有内容。
      '.nsx-viewport{display:flex;align-items:stretch;gap:6px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-ms-overflow-style:none;}',
      '.nsx-viewport::-webkit-scrollbar{display:none;}',
      '.nsx-card{display:flex;flex:0 0 auto;height:32px;align-items:stretch;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-specific-menu);}',
      '.nsx-label{flex:0 1 auto;min-width:0;display:flex;align-items:center;padding:0 12px;border:0;background:transparent;color:var(--dsw-alias-label-primary-dimmed);font:inherit;font-size:13px;line-height:20px;text-align:left;white-space:nowrap;cursor:pointer;transition:background-color 120ms ease,color 120ms ease;}',
      '.nsx-label:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}',
      // 已追加到草稿的卡片：整张卡片描边 + 底色，再点一次就移除。
      '.nsx-card[data-picked="true"]{border-color:var(--dsw-alias-brand-primary,var(--dsw-alias-label-primary));background:var(--dsw-alias-interactive-bg-hover);}',
      '.nsx-card[data-picked="true"] .nsx-label{color:var(--dsw-alias-label-primary);}',
      '.nsx-source{flex:0 0 auto;display:inline-flex;align-items:center;height:20px;margin-right:6px;padding:0 7px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:18px;white-space:nowrap;cursor:default;}',
      '.nsx-source[data-source="agent"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);}',
      '.nsx-source[data-source="model"]{border-style:dashed;}',
      '.nsx-label:focus-visible,.nsx-send:focus-visible,.nsx-nav:focus-visible,.nsx-dismiss:focus-visible,.nsx-opt-btn:focus-visible,.nsx-opt-mode-btn:focus-visible,.nsx-opt-undo:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-label-primary));outline-offset:-2px;}',
      '.nsx-divider{flex:0 0 auto;align-self:stretch;width:1px;background:var(--dsw-alias-border-l2);}',
      '.nsx-send{flex:0 0 auto;display:flex;align-items:center;justify-content:center;width:26px;align-self:stretch;height:auto;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background-color 120ms ease,color 120ms ease;}',
      '.nsx-send:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}',
      // 两端箭头贴在建议条外侧，不占滚动区域的宽度，避免出现与消失引起抖动。
      '.nsx-nav{position:absolute;top:50%;z-index:2;display:flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-specific-menu);color:var(--dsw-alias-label-tertiary);cursor:pointer;transform:translateY(-50%);transition:background-color 120ms ease,color 120ms ease;}',
      '.nsx-nav:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}',
      '.nsx-nav-prev{left:-30px;}',
      '.nsx-nav-next{right:-30px;}',
      // 收起按钮始终占位，只在悬停或键盘聚焦时显形，避免出现与消失时整条跳动。
      '.nsx-dismiss{flex:0 0 auto;display:flex;align-items:center;justify-content:center;width:24px;height:24px;margin-left:6px;padding:0;border:0;border-radius:999px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;opacity:0;pointer-events:none;transition:opacity 120ms ease,background-color 120ms ease,color 120ms ease;}',
      // 右侧还有未展示的建议（出现 › ）时收起按钮不显形：两者在同一个格子里，同时出现会重叠。
      '.nsx-bar:hover .nsx-dismiss:not([data-held="true"]),.nsx-dismiss:not([data-held="true"]):focus-visible{opacity:1;pointer-events:auto;}',
      '.nsx-dismiss:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}',
      // 优化按钮：贴着建议条左端，与建议卡同高同描边；图标 + 文字说明它是动作而不是一条建议。
      '.nsx-opt{flex:0 0 auto;display:flex;align-items:center;gap:6px;margin-right:6px;}',
      '.nsx-opt-btn{display:flex;align-items:center;gap:4px;height:32px;padding:0 12px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;white-space:nowrap;cursor:pointer;transition:background-color 120ms ease,color 120ms ease;}',
      '.nsx-opt-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}',
      '.nsx-opt-btn svg{flex:0 0 auto;}',
      // 运行中可以点它取消：光标换成进度态，颜色淡下去表示这一下是“停”。
      '.nsx-opt-btn[data-running="true"]{cursor:progress;color:var(--dsw-alias-label-tertiary);}',
      // 两档：并排的小按钮，选中的那档抬成菜单底色 + 主文字色。
      '.nsx-opt-mode{display:flex;align-items:center;height:24px;padding:2px;box-sizing:border-box;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);}',
      '.nsx-opt-mode-btn{height:20px;padding:0 8px;border:0;border-radius:999px;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;line-height:20px;white-space:nowrap;cursor:pointer;transition:background-color 120ms ease,color 120ms ease;}',
      '.nsx-opt-mode-btn[data-active="true"]{background:var(--dsw-specific-menu);color:var(--dsw-alias-label-primary);}',
      '.nsx-opt-mode-btn:hover{color:var(--dsw-alias-label-primary);}',
      // 状态行：优化中 / 已优化 / 失败都只占一行，与按钮等高，整条不跳动。
      '.nsx-opt-status{display:flex;align-items:center;gap:8px;height:32px;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;white-space:nowrap;}',
      '.nsx-opt-status[data-tone="error"]{max-width:40vw;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-secondary);}',
      '.nsx-opt-undo{padding:0;border:0;background:transparent;color:var(--dsw-alias-brand-primary,var(--dsw-alias-label-primary));font:inherit;font-size:13px;line-height:20px;cursor:pointer;text-decoration:underline;text-underline-offset:2px;}',
      '.nsx-opt-undo:hover{text-decoration-thickness:2px;}',
      '@media (prefers-reduced-motion:no-preference){.nsx-card{animation:nsx-in 140ms ease-out;}@keyframes nsx-in{from{opacity:0;transform:translateY(2px);}to{opacity:1;transform:none;}}}',
      // 写入面不可用时的提示行：与建议卡同高，虚线边框表示这是状态而不是建议。
      '.nsx-notice{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:6px;box-sizing:border-box;height:32px;padding:0 12px;border:1px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;}',
      '.nsx-notice svg{flex:0 0 auto;color:var(--dsw-alias-label-tertiary);}',
      '.nsx-notice-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      // 悬停浮层：完整文案 + 操作规则。挂到 body 上，宽度随内容，最大与对话框同宽，不限行数。
      '.nsx-hint{position:fixed;z-index:2147483000;box-sizing:border-box;display:flex;flex-direction:column;gap:6px;padding:10px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-specific-menu);box-shadow:var(--dsw-elevation-panel);pointer-events:none;opacity:0;transition:opacity 120ms ease;}',
      '.nsx-hint-visible{opacity:1;}',
      '.nsx-hint-text{font-size:15px;line-height:22px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;}',
      '.nsx-hint-rule{font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary);}',
      // 窄屏没有外侧空间：箭头压在滚动区域两端，用 padding 让内容不被盖住。
      '@media (max-width:600px){.nsx-nav-prev{left:0;}.nsx-nav-next{right:0;}.nsx-viewport{padding:0 28px;}}',
    ].join('')

    /** 按字符截断卡片文案：超过上限时保留完整前缀并补省略号。 */
    function clipCardText(text) {
      const chars = Array.from(text)
      if (chars.length <= MAX_CARD_CHARS) return text
      return `${chars.slice(0, MAX_CARD_CHARS).join('')}…`
    }

    /**
     * 引用 chip 的占位符。
     *
     * 优化的输入只有纯文本：`@` 引用在模型眼里就是一段路径，直接交给它几乎必然被
     * 改写或删掉。所以先把每个 chip 的文本区间换成 `⟦n⟧`，让它成为一个不可解释的
     * 记号，回来再按序号换回真正的引用。记号用模型很少自发产出的括号，并要求数量与
     * 顺序完全对上，对不上就整单放弃——丢引用比不优化糟得多。
     */
    const MARKER_TEXT_PATTERN = /⟦(\d{1,2})⟧/g
    /** 一份草稿里最多这么多个引用；超过就认为不是正常草稿，直接不优化。 */
    const MARKER_LIMIT = 99

    /** Host 的 reason → 文案 key；认不出的原因一律回落到通用失败文案。 */
    const OPTIMIZE_REASONS = {
      unchanged: 'optimize.reason.unchanged',
      empty: 'optimize.reason.empty',
      invalid: 'optimize.reason.invalid',
      'too-long': 'optimize.reason.tooLong',
      injection: 'optimize.reason.injection',
      marker: 'optimize.reason.marker',
      timeout: 'optimize.reason.timeout',
      'no-route': 'optimize.reason.noRoute',
      busy: 'optimize.reason.busy',
      model: 'optimize.reason.model',
    }

    /**
     * 把草稿里的引用 chip 换成占位符，交给模型改写。
     *
     * 返回 null 表示这份草稿不能安全往返（区间对不上、越界、互相重叠、引用过多），
     * 调用方据此整单放弃，而不是赌一把把用户的 `@` 弄丢。
     */
    function encodeDraft(text, occurrences) {
      if (!Array.isArray(occurrences) || occurrences.length === 0) {
        return { text, spans: [] }
      }
      if (occurrences.length > MARKER_LIMIT) return null
      const spans = []
      for (const occurrence of occurrences) {
        if (occurrence === null || typeof occurrence !== 'object') return null
        const offset = Number(occurrence.offset)
        const length = Number(occurrence.length)
        const clipboardText = typeof occurrence.clipboardText === 'string' ? occurrence.clipboardText : ''
        if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length <= 0) return null
        if (offset + length > text.length) return null
        if (text.slice(offset, offset + length) !== clipboardText) return null
        const { occurrenceId, ...reference } = occurrence
        spans.push({ offset, length, clipboardText, reference })
      }
      spans.sort((left, right) => left.offset - right.offset)
      for (let index = 1; index < spans.length; index += 1) {
        if (spans[index].offset < spans[index - 1].offset + spans[index - 1].length) return null
      }
      const pieces = []
      const placed = []
      let cursor = 0
      for (let index = 0; index < spans.length; index += 1) {
        const span = spans[index]
        pieces.push(text.slice(cursor, span.offset), `⟦${index + 1}⟧`)
        placed.push({ ...span, index: index + 1 })
        cursor = span.offset + span.length
      }
      pieces.push(text.slice(cursor))
      return { text: pieces.join(''), spans: placed }
    }

    /**
     * 把模型改写稿里的占位符换回引用 chip。
     *
     * 只接受「数量对上、序号按顺序出现」的改写稿：少一个意味着丢了引用，多一个
     * 意味着模型编了一个，换序意味着挂错了对象。任何一条不成立都返回 null。
     */
    function decodeDraft(rewritten, spans) {
      const found = []
      for (const match of rewritten.matchAll(MARKER_TEXT_PATTERN)) {
        found.push({ index: Number(match[1]), at: match.index, raw: match[0] })
      }
      if (!Array.isArray(spans) || spans.length === 0) {
        return found.length === 0 ? { text: rewritten, references: [] } : null
      }
      if (found.length !== spans.length) return null
      const pieces = []
      const references = []
      let cursor = 0
      let outLength = 0
      for (let order = 0; order < found.length; order += 1) {
        const hit = found[order]
        if (hit.index !== order + 1) return null
        const span = spans[order]
        if (span === undefined || span.index !== hit.index) return null
        const head = rewritten.slice(cursor, hit.at)
        pieces.push(head)
        outLength += head.length
        pieces.push(span.clipboardText)
        references.push({ ...span.reference, offset: outLength, length: span.clipboardText.length })
        outLength += span.clipboardText.length
        cursor = hit.at + hit.raw.length
      }
      pieces.push(rewritten.slice(cursor))
      return { text: pieces.join(''), references }
    }

    /** 读回上次选的优化幅度；存不进去或值不认识时按默认档（句子层面补全）。 */
    function readOptimizeMode() {
      try {
        const raw = window.localStorage.getItem(OPTIMIZE_MODE_KEY)
        return raw === 'structure' ? 'structure' : 'clear'
      } catch {
        return 'clear'
      }
    }

    function writeOptimizeMode(mode) {
      try {
        window.localStorage.setItem(OPTIMIZE_MODE_KEY, mode)
      } catch {
        // 存不进去只影响下次打开的默认档，不影响这一次。
      }
    }

    /** 文案里有没有中日韩文字：决定多条建议之间用全角还是半角逗号。 */
    const CJK_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
    /** 句读边界：判断一段建议是否仍作为独立片段留在草稿里。 */
    const BOUNDARY_PATTERN = /[\s，,、。！？!?；;：:]/

    /**
     * 把一条建议追加到草稿末尾。
     *
     * 返回下一份草稿与这次真正写进去的片段（含分隔符）。片段用于再次点击时
     * 精确移除：用户改过这段文本，片段就对不上，卡片只取消高亮、不动草稿。
     */
    function appendPickedText(draft, text) {
      const base = draft.replace(/[ \t]+$/, '')
      let separator = ''
      if (base !== '') {
        const last = base.slice(-1)
        if (last === '\n' || /[，,、]/.test(last)) separator = ''
        else if (/[。！？!?；;：:]/.test(last)) separator = ' '
        else separator = CJK_PATTERN.test(text) ? '，' : ', '
      }
      return { next: base + separator + text, chunk: separator + text }
    }

    /** 片段前后都是句子边界（或草稿首尾）才算独立存在，避免命中用户正文里的同名子串。 */
    function atBoundary(draft, at, length) {
      const before = draft.slice(0, at)
      const after = draft.slice(at + length)
      const previous = before === '' ? '' : before.slice(-1)
      const next = after === '' ? '' : after.slice(0, 1)
      return (previous === '' || BOUNDARY_PATTERN.test(previous)) && (next === '' || BOUNDARY_PATTERN.test(next))
    }

    /** 在草稿里找回这条建议：先认当初写进去的片段，再退回按文本 + 边界定位。 */
    function locatePickedText(draft, entry) {
      const text = entry.text
      let at = draft.indexOf(entry.chunk)
      while (at >= 0) {
        const textAt = at + entry.chunk.length - text.length
        if (atBoundary(draft, textAt, text.length)) return { at, chunk: entry.chunk }
        at = draft.indexOf(entry.chunk, at + 1)
      }
      at = draft.lastIndexOf(text)
      while (at >= 0) {
        if (atBoundary(draft, at, text.length)) {
          const before = draft.slice(0, at)
          // 连同紧挨着的一个分隔符一起移除，避免留下「A，，C」。
          let start = at
          if (before.endsWith('，') || before.endsWith('、') || before.endsWith(' ')) start = at - 1
          else if (before.endsWith(', ')) start = at - 2
          return { at: start, chunk: draft.slice(start, at + text.length) }
        }
        at = at === 0 ? -1 : draft.lastIndexOf(text, at - 1)
      }
      return null
    }

    /** 移除一条已选建议；剩下的条目按新草稿重新定位，避免首条删掉后逗号归属错位。 */
    function removePickedText(draft, entry) {
      const hit = locatePickedText(draft, entry)
      if (hit === null) return null
      const before = draft.slice(0, hit.at)
      const after = draft.slice(hit.at + hit.chunk.length)
      let next = before + after
      if (before === '') next = next.replace(/^[，,、][ \t]*/, '')
      else if (/[，,、][ \t]*$/.test(before) && /^[，,、]/.test(after)) {
        next = before + after.replace(/^[，,、][ \t]*/, '')
      }
      return next
    }

    /** 刷新已选条目缓存的片段；找不到文本的条目直接丢掉（用户改过这段）。 */
    function refreshPickedEntries(entries, draft) {
      let changed = false
      const next = []
      for (const entry of entries) {
        const hit = locatePickedText(draft, entry)
        if (hit === null) {
          changed = true
          continue
        }
        if (hit.chunk === entry.chunk) next.push(entry)
        else {
          changed = true
          next.push({ ...entry, chunk: hit.chunk })
        }
      }
      return changed ? next : entries
    }

    /**
     * 输入框是不是空的（可以进入历史翻找）。
     *
     * DOM 的 `textContent` 是最终判据：它跟着最后一次击键即时更新，而 React
     * 状态可能还差一帧；有 `@` 引用 chip 时 textContent 也非空。占位符是
     * contenteditable 的兄弟节点，不会算进来。
     */
    function composerEmpty(editable, live) {
      const text = typeof editable?.textContent === 'string' ? editable.textContent : ''
      if (text.trim() !== '') return false
      if (live.draft !== '') return false
      if (live.occurrences > 0) return false
      return true
    }

    /** 向上箭头。 */
    function ArrowUpIcon() {
      return h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, focusable: false },
        h('path', {
          d: 'M8 12.6V3.6M4.3 7.3 8 3.6l3.7 3.7',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    /** 左向尖角。 */
    function ChevronLeftIcon() {
      return h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, focusable: false },
        h('path', {
          d: 'M9.8 3.4 5.2 8l4.6 4.6',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    /** 右向尖角。 */
    function ChevronRightIcon() {
      return h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, focusable: false },
        h('path', {
          d: 'M6.2 3.4 10.8 8l-4.6 4.6',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    /** 警示三角：写入面失效时提示行前面的小图标。 */
    function AlertIcon() {
      return h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, focusable: false },
        h('path', {
          d: 'M8 2.6 14.2 13.4H1.8L8 2.6Z',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinejoin: 'round',
        }),
        h('path', { d: 'M8 6.6v2.9', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
        h('circle', { cx: 8, cy: 11.4, r: 0.8, fill: 'currentColor' }),
      )
    }

    /** 收起用的叉号。 */
    function CloseIcon() {
      return h(
        'svg',
        { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, focusable: false },
        h('path', {
          d: 'M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
        }),
      )
    }

    /** 优化按钮上的四角星：表示“替我改写”，和警示、收起区分开。 */
    function SparkleIcon() {
      return h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, focusable: false },
        h('path', {
          d: 'M8 2.2 9.5 6.5 13.8 8 9.5 9.5 8 13.8 6.5 9.5 2.2 8 6.5 6.5 8 2.2Z',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinejoin: 'round',
        }),
      )
    }

    /** 输入框上方的建议条。 */
    function FollowUpPromptsDock(props) {
      const { useProjection, useInput, useSession, inputActions, sessionId, t } = props

      // 三个 hook 座位由 slot 保证存在；仍做函数存在性判断，避免宿主变体下崩溃。
      const projection = typeof useProjection === 'function' ? useProjection(PROJECTION_KEY) : undefined
      const draft = typeof useInput === 'function' ? useInput((state) => state.draft) : undefined
      const phase = typeof useInput === 'function' ? useInput((state) => state.phase) : undefined
      /**
       * 草稿的修订号：每次真正改动都会加一。
       *
       * 优化请求要等模型回复，期间用户可能继续输入；回写之前比对修订号，
       * 变了就把结果扔掉，不去覆盖用户这段时间敲的字。
       */
      const draftRev = typeof useInput === 'function' ? useInput((state) => state.draftRev) : undefined
      /** 草稿里的附件：发送建议时先摘下来，发完再挂回去。 */
      const attachmentIds = typeof useInput === 'function' ? useInput((state) => state.attachmentIds) : undefined
      /** 引用 chip 的投影：拿不到宿主持久化的结构化草稿时，用它至少把 `@` 引用还原。 */
      const occurrences = typeof useInput === 'function' ? useInput((state) => state.occurrences) : undefined
      const running = typeof useSession === 'function' ? useSession((snapshot) => Boolean(snapshot && snapshot.running)) : false
      /**
       * 正在问用户的问题（DSH 自带 `userQuestions` 投影）。
       *
       * `active` 非空时——无论是等用户选择，还是问题超时后 agent 已继续、卡片仍可补答——
       * 输入框上方该出现的是问题卡，而不是再塞一条「下一步」。没有该投影时（旧版宿主）
       * 读到的就是 undefined，行为与以前一致。
       */
      const questions = typeof useProjection === 'function' ? useProjection('userQuestions') : undefined
      const asking = questions !== undefined && questions !== null && Array.isArray(questions.active) && questions.active.length > 0

      const items = projection && Array.isArray(projection.items) ? projection.items : []
      const turn = projection && typeof projection.turn === 'number' ? projection.turn : 0
      const source = projection?.source === 'agent' || projection?.source === 'model' ? projection.source : null
      // Host 在写入面失效时把这一项填上：此时没有任何事件可写，只能靠视图带过来。
      const unavailable =
        projection && projection.unavailable !== null && typeof projection.unavailable === 'object'
          ? projection.unavailable
          : null

      /**
       * 本会话已发送的文本（新→旧），由 Host 折叠。
       *
       * 历史挂在会话日志上，刷新页面、重启 DSH 之后仍在；与建议视图相互独立，
       * 建议不可用（写入面失效）时历史照常可翻。
       */
      const history = typeof useProjection === 'function' ? useProjection(HISTORY_KEY) : undefined
      const historyTexts =
        history && Array.isArray(history.texts) && history.texts.length > 0 ? history.texts : EMPTY_TEXTS

      /** 用户主动收起的轮次：`{ sessionId, turn }`。 */
      const [dismissed, setDismissed] = useState(null)
      /** 等待输入框同步后直接发送的请求：`{ prompt, baseline, stash }`。 */
      const [pendingSend, setPendingSend] = useState(null)
      /** 已追加到草稿的建议：`{ key, text, chunk }`，按点击先后排列。 */
      const [picked, setPicked] = useState([])
      /** 左右两端是否还能滚动；只在状态真的变化时更新，避免多余渲染。 */
      const [edges, setEdges] = useState({ left: false, right: false })
      /** 是否已测量过滚动容器：未测量前不显示收起按钮，避免先闪一下再被收起条件藏起来。 */
      const [measured, setMeasured] = useState(false)
      /** 横向滚动容器。 */
      const viewportRef = useRef(null)
      /** 整条建议条：用来取对话框宽度，作为浮层的最大宽度。 */
      const dockRef = useRef(null)
      /** 浮层节点：渲染后据其实际宽度校正水平位置。 */
      const hintRef = useRef(null)
      /** 悬停浮层：{ text, anchor, base, maxRight, bottom }；null 表示不显示。 */
      const [hint, setHint] = useState(null)
      /** 浮层最终的水平位置。 */
      const [hintLeft, setHintLeft] = useState(0)
      /** 浮层是否已完成定位：定位前透明，避免先跳到错位再回弹。 */
      const [hintShown, setHintShown] = useState(false)
      /** 悬停计时器。 */
      const hintTimer = useRef(null)
      /** 单击计时器：在 CLICK_DELAY 内没等到第二击就当作单击。 */
      const clickTimer = useRef(null)
      /** 已交给宿主、等它清空编辑器后回填的原草稿：`{ stash, at }`；null 表示没有待回填的内容。 */
      const restoreRef = useRef(null)
      /** 上一次看到的草稿：用来区分「宿主回写我们刚写的文本」与「用户手动编辑」。 */
      const seenDraftRef = useRef(typeof draft === 'string' ? draft : '')
      /** 我们刚写进宿主、还没投影回来的草稿；等它出现时不要误判成用户编辑。 */
      const writtenDraftRef = useRef(null)
      /** 发送/回填期间草稿会短暂变成建议文案或空串，那不是在编辑，别清选中态。 */
      const sendingRef = useRef(false)
      /** 等宿主回到可以改草稿的阶段再挂回去的附件 id；null 表示没有待挂回的附件。 */
      const pendingAttachmentsRef = useRef(null)
      /** 历史翻找的下标：null 表示不在历史模式里，数字是 `texts` 的下标（0 最新）。 */
      const historyAt = useRef(null)
      /** 挂在 document 上的监听只注册一次，这里放它每次按键要读的最新值。 */
      const historyLive = useRef({ texts: EMPTY_TEXTS, draft: '', occurrences: 0 })

      /** 优化幅度：`'clear'` 在句子层面补全，`'structure'` 允许拆成要点。 */
      const [mode, setMode] = useState(readOptimizeMode)
      const [showSource] = useState(readShowSource)
      /** 优化状态行：null | `{ state:'running' }` | `{ state:'done' }` | `{ state:'notice', text }`。 */
      const [optimize, setOptimize] = useState(null)
      /** 优化前的原稿：只有还能「还原」时才非空。 */
      const [optimizeOriginal, setOptimizeOriginal] = useState(null)
      /** 宿主没有这个接口（旧版）：整个控件隐藏，不要留一个点了没反应的按钮。 */
      const [optimizeMissing, setOptimizeMissing] = useState(false)
      /** 在途请求的句柄：非空即「正在优化」，再点一次就是取消。 */
      const optimizeAbort = useRef(null)
      /** 状态行自动收起的计时器。 */
      const optimizeTimer = useRef(null)
      /** 刚写进宿主的改写稿：用来区分「投影回来」与「用户接手编辑」。 */
      const optimizeWritten = useRef(null)
      /** 响应序号：取消或发起新请求后，先前那次的结果一律丢弃。 */
      const optimizeSeq = useRef(0)
      /** 每次渲染把最新草稿放进这里：await 回来要判断草稿是否已经变了。 */
      const optimizeLatest = useRef({ draft: '', rev: undefined })
      /** 快捷键监听只注册一次，这里放一个始终指向最新实现的操作入口。 */
      const optimizeLive = useRef(() => {})

      const hidden = dismissed !== null && dismissed.sessionId === sessionId && dismissed.turn === turn
      /** 右侧还有未展示的建议时，收起按钮与 › 抢同一个格子，先把收起按钮藏起来。 */
      const holdDismiss = !measured || edges.right

      const translate = useCallback(
        (key) => {
          let localized
          try {
            localized = typeof t === 'function' ? t(key) : undefined
          } catch {
            localized = undefined
          }
          if (typeof localized === 'string' && localized !== '' && localized !== key) return localized
          return FALLBACK[key] ?? key
        },
        [t],
      )

      const dismiss = useCallback(() => {
        setDismissed({ sessionId, turn })
      }, [sessionId, turn])

      // Esc 收起本轮建议；用户正在输入框里按 Esc 时也生效，因为建议条只是辅助信息。
      useEffect(() => {
        if (hidden) return undefined
        const onKeyDown = (event) => {
          if (event.key !== 'Escape' || event.defaultPrevented) return
          dismiss()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [hidden, dismiss])

      // 每个渲染把最新值放进 ref：document 监听只挂一次，按键时读到的必须是最新状态。
      useEffect(() => {
        historyLive.current = {
          texts: historyTexts,
          draft: typeof draft === 'string' ? draft : '',
          occurrences: Array.isArray(occurrences) ? occurrences.length : 0,
        }
        optimizeLatest.current = {
          draft: typeof draft === 'string' ? draft : '',
          rev: draftRev,
        }
        optimizeLive.current = () => {
          void runOptimize()
        }
      })

      // 换会话、客户端重挂载、开始新一轮时，历史翻找都从头开始（不跨会话串话）。
      useEffect(() => {
        historyAt.current = null
      }, [sessionId, running])

      // 进入发送锁定/裁决阶段时退出历史模式，避免回填的文本在下一个阶段被误发。
      useEffect(() => {
        if (typeof phase === 'string' && phase !== 'plain') historyAt.current = null
      }, [phase])

      // 换会话或换一轮，旧建议的选中态就作废：它们对应的卡片已经不在了。
      useEffect(() => {
        setPicked([])
      }, [sessionId, turn])

      /**
       * 草稿变了：只保留仍原样留在里面的已选建议。
       *
       * 有两种变化要分开：宿主把刚写进去的文本投影回来（此时不清理，只把片段
       * 刷新成实际形态，比如首条删掉后下一条的逗号归属变了）；其余变化都算
       * 用户手动编辑，改掉的建议自动取消高亮，再点它就是重新追加。
       */
      useEffect(() => {
        if (typeof draft !== 'string') return
        if (draft === seenDraftRef.current) return
        seenDraftRef.current = draft
        const written = writtenDraftRef.current
        writtenDraftRef.current = null
        if (written === draft) {
          setPicked((prev) => refreshPickedEntries(prev, draft))
          return
        }
        if (sendingRef.current) return
        setPicked((prev) => refreshPickedEntries(prev, draft))
      }, [draft])

      /**
       * ↑/↓ 翻找已发送文本。
       *
       * 监听挂在 document 上（冒泡阶段）：输入法的 keymap 只在自己处理按键时
       * `preventDefault`，菜单展开时事件已被消费（`defaultPrevented`），其余情况
       * 我们在默认动作之前接住，拦掉原生光标移动。
       *
       * 进入条件刻意保守：空草稿、无选中、无修饰键、不在组合输入、输入框有焦点。
       * 一旦进入历史模式就只看下标、不再看光标位置；任何编辑动作都会退出。
       */
      useEffect(() => {
        if (typeof document === 'undefined' || typeof inputActions?.setDraft !== 'function') return undefined
        const onKeyDown = (event) => {
          const key = typeof event.key === 'string' ? event.key : ''
          if (key !== 'ArrowUp' && key !== 'ArrowDown') {
            // 任何编辑动作都退出历史模式：下一次 ↑ 从最新一条重新开始。
            if (key === 'Enter' || key === 'Backspace' || key === 'Delete' || key === 'Escape' || key.length === 1) {
              historyAt.current = null
            }
            return
          }
          // 带修饰键的方向键是「跳到开头/结尾」等原生操作，留给编辑器。
          if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
          if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
          const target = event.target
          const editable =
            target !== null && target !== undefined && typeof target.closest === 'function'
              ? target.closest('[data-composer-input]')
              : null
          if (editable === null) return
          const live = historyLive.current
          const texts = live.texts
          if (!Array.isArray(texts) || texts.length === 0) return
          const at = historyAt.current
          // 不在历史模式时：↑ 需要空草稿才进入；↓ 只是普通光标移动。
          if (at === null && (key === 'ArrowDown' || !composerEmpty(editable, live))) return
          const selection =
            typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null
          // 选中一段文字时方向键是「取消选择」，不翻历史。
          if (selection !== null && selection !== undefined && selection.isCollapsed === false) return

          event.preventDefault()
          if (key === 'ArrowUp') {
            // 到最老一条就停住，不循环：再按也不会跳回最新。
            const next = at === null ? 0 : Math.min(at + 1, texts.length - 1)
            historyAt.current = next
            inputActions.setDraft(texts[next])
            return
          }
          // 最新一条再往下：回到空输入框并退出历史模式。
          const next = at - 1
          if (next < 0) {
            historyAt.current = null
            inputActions.setDraft('')
            return
          }
          historyAt.current = next
          inputActions.setDraft(texts[next])
        }
        // 组合输入（IME）开始时退出：拼音上屏不该被当成「继续翻历史」。
        const onCompositionStart = () => {
          historyAt.current = null
        }
        document.addEventListener('keydown', onKeyDown)
        document.addEventListener('compositionstart', onCompositionStart, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown)
          document.removeEventListener('compositionstart', onCompositionStart, true)
        }
      }, [inputActions])

      /** 重新测量两端是否还有未展示的建议。 */
      const measure = useCallback(() => {
        const node = viewportRef.current
        if (node === undefined || node === null) {
          setEdges((prev) => (prev.left || prev.right ? { left: false, right: false } : prev))
          return
        }
        const max = node.scrollWidth - node.clientWidth
        // 容差放到 2px：平滑滚动到最右时可能差零点几像素，阈值太紧会让 › 一直不消失。
        const left = node.scrollLeft > 2
        const right = max > 2 && node.scrollLeft < max - 2
        setMeasured((prev) => (prev ? prev : true))
        setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
      }, [])

      // 建议变化或容器尺寸变化时重新测量；滚动过程中同步更新，让两端箭头跟着出现和消失。
      useEffect(() => {
        const node = viewportRef.current
        if (node === undefined || node === null) return undefined
        measure()
        node.addEventListener('scroll', measure, { passive: true })
        let observer
        if (typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(measure)
          observer.observe(node)
        }
        return () => {
          node.removeEventListener('scroll', measure)
          if (observer !== undefined) observer.disconnect()
        }
      }, [measure, turn, items.length])

      /** 滚到某一端：点箭头一次就滑到最左或最右。 */
      const scrollToEdge = useCallback((edge) => {
        const node = viewportRef.current
        if (node === undefined || node === null) return
        const max = node.scrollWidth - node.clientWidth
        node.scrollTo({ left: edge === 'start' ? 0 : max, behavior: 'smooth' })
      }, [])

      /**
       * 把当前草稿读成宿主认识的一份快照，供「立即发送」之后原样放回。
       * 首选宿主自己持久化的结构化草稿（文本、引用 chip、引用块、命令都在），
       * 读不到时降级为「文本 + 引用 chip」，至少不丢字。
       */
      const captureDraft = useCallback(() => {
        const text = typeof draft === 'string' ? draft : ''
        let document = null
        try {
          // 宿主把整份草稿写进会话 store；先催它落盘，再读回来。
          inputActions.persistDraft()
          const raw =
            typeof sessionId === 'string' && typeof window !== 'undefined'
              ? window.localStorage.getItem(DRAFT_STORAGE_PREFIX + sessionId)
              : null
          if (raw !== null) {
            const stored = JSON.parse(raw)
            const snapshot = stored === null || typeof stored !== 'object' ? undefined : stored.draft
            // 只认文本与当前草稿一致的结构化快照；对不上说明持久化慢了一拍，别用旧内容覆盖。
            if (
              snapshot !== null &&
              typeof snapshot === 'object' &&
              typeof snapshot.text === 'string' &&
              snapshot.text === text
            ) {
              document = snapshot
            }
          }
        } catch {
          document = null
        }
        if (document === null) {
          const references = []
          if (Array.isArray(occurrences)) {
            for (const occurrence of occurrences) {
              if (occurrence === null || typeof occurrence !== 'object') continue
              const { occurrenceId, ...reference } = occurrence
              references.push(reference)
            }
          }
          document = { text: typeof draft === 'string' ? draft : '', references }
        }
        return { document, attachments: Array.isArray(attachmentIds) ? attachmentIds.slice() : [] }
      }, [attachmentIds, draft, inputActions, occurrences, sessionId])

      /** 把快照里的文本与引用放回输入框：宿主接受后原样还原；没发出去时也用它覆盖残留在输入框里的建议文案。 */
      const restoreDraft = useCallback(
        (stash) => {
          if (stash === null || stash.document === null) return
          try {
            inputActions.setDraft(stash.document)
          } catch {
            // 宿主只收纯文本时退回文本，至少不丢字。
            const text = typeof stash.document === 'string' ? stash.document : stash.document.text
            if (typeof text === 'string') {
              try {
                inputActions.setDraft(text)
              } catch {
                // 连文本都写不进去：不阻塞用户，内容只能留在快照里。
              }
            }
          }
        },
        [inputActions],
      )

      /** 把附件挂回草稿；宿主在发送阶段会拒绝，所以先记下来，等它回到 plain 再挂。 */
      const flushAttachments = useCallback(() => {
        const ids = pendingAttachmentsRef.current
        // 拿不到阶段（更老的宿主）时按可写处理。
        if (ids === null || ids.length === 0 || (phase !== undefined && phase !== 'plain')) return
        pendingAttachmentsRef.current = null
        try {
          inputActions.addAttachments(ids)
        } catch {
          // 附件搬不回来就算了，文本已经还原。
        }
      }, [inputActions, phase])

      useEffect(() => {
        flushAttachments()
      }, [flushAttachments])

      /** 文本立刻还原，附件排队等宿主可写。 */
      const restoreStash = useCallback(
        (stash) => {
          restoreDraft(stash)
          if (Array.isArray(stash.attachments) && stash.attachments.length > 0) {
            pendingAttachmentsRef.current = stash.attachments.slice()
            flushAttachments()
          }
          // 回填完成：草稿重新由用户掌控，之后的变化可以正常清理选中态。
          sendingRef.current = false
        },
        [flushAttachments, restoreDraft],
      )

      /** 收起优化状态行并停掉计时器；在途请求一并取消。 */
      const resetOptimize = useCallback(() => {
        const active = optimizeAbort.current
        optimizeAbort.current = null
        if (active !== null) {
          try {
            active.abort()
          } catch {
            // abort 不该抛；真抛了也不影响把界面恢复干净。
          }
        }
        if (optimizeTimer.current !== null) {
          clearTimeout(optimizeTimer.current)
          optimizeTimer.current = null
        }
        optimizeWritten.current = null
        setOptimize(null)
        setOptimizeOriginal(null)
      }, [])

      /** 让状态行在 ms 毫秒后自己消失（「还原」入口一起收起）。 */
      const armOptimizeTimer = useCallback((ms) => {
        if (optimizeTimer.current !== null) clearTimeout(optimizeTimer.current)
        optimizeTimer.current = setTimeout(() => {
          optimizeTimer.current = null
          optimizeWritten.current = null
          setOptimize(null)
          setOptimizeOriginal(null)
        }, ms)
      }, [])

      /** 把一条失败原因显示在按钮原位。 */
      const noticeOptimize = useCallback(
        (key) => {
          setOptimize({ state: 'notice', text: translate(key) })
          armOptimizeTimer(OPTIMIZE_ERROR_MS)
        },
        [armOptimizeTimer, translate],
      )

      /**
       * 请求一次改写：把当前草稿交给 Host，成功后原地替换并留一个「还原」。
       *
       * 开头那几个判断都只提示、不动草稿：空草稿没什么可改；命令草稿（`/xxx`）
       * 由宿主自己解释；带引用块（粘贴的整段引用）的草稿重排段落会让引用定位失真。
       */
      const runOptimize = useCallback(async () => {
        // 正在跑时再点一次就是取消。
        if (optimizeAbort.current !== null) {
          resetOptimize()
          return
        }
        const text = typeof draft === 'string' ? draft : ''
        const trimmed = text.trim()
        if (trimmed === '' || trimmed.startsWith('/')) return
        if (typeof phase === 'string' && phase !== 'plain') return
        const stash = captureDraft()
        // 行内引用（chip）靠占位符保住；对不上位置、重叠、或超过 99 个就不动草稿。
        const encoded = encodeDraft(text, occurrences)
        if (encoded === null) {
          noticeOptimize('optimize.references')
          return
        }
        if (typeof fetch !== 'function') {
          noticeOptimize('optimize.reason.model')
          return
        }
        const baseline = { draft: text, rev: draftRev }
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        optimizeSeq.current += 1
        const seq = optimizeSeq.current
        optimizeAbort.current = controller
        setOptimize({ state: 'running' })
        setOptimizeOriginal(null)
        let status = 0
        let payload
        let failed = false
        try {
          const timeout = setTimeout(() => {
            try {
              controller?.abort()
            } catch {
              // 只影响这次请求能否及时结束，同 resetOptimize。
            }
          }, OPTIMIZE_TIMEOUT)
          try {
            const response = await fetch(OPTIMIZE_ROUTE, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({ sessionId, text: encoded.text, mode }),
              signal: controller?.signal,
            })
            status = response.status
            payload = await response.json().catch(() => undefined)
          } finally {
            clearTimeout(timeout)
          }
        } catch {
          failed = true
        }
        // 已经取消、或又发了一次：这次的结果作废。
        if (optimizeSeq.current !== seq) return
        optimizeAbort.current = null
        if (status === 404 || status === 405) {
          // 宿主没挂这个接口（旧版插件包）：藏掉控件，别留一个点了没反应的按钮。
          setOptimizeMissing(true)
          setOptimize(null)
          return
        }
        const live = optimizeLatest.current
        const moved = live.draft !== baseline.draft || live.rev !== baseline.rev
        if (failed) {
          if (moved) setOptimize(null)
          else noticeOptimize('optimize.reason.network')
          return
        }
        const body = payload === null || typeof payload !== 'object' ? undefined : payload
        if (status !== 200 || body === undefined || body.ok !== true || typeof body.text !== 'string') {
          const reason = body !== undefined && typeof body.reason === 'string' ? body.reason : ''
          noticeOptimize(OPTIMIZE_REASONS[reason] ?? 'optimize.reason.model')
          return
        }
        if (moved) {
          noticeOptimize('optimize.stale')
          return
        }
        const decoded = decodeDraft(body.text, encoded.spans)
        if (decoded === null) {
          noticeOptimize('optimize.reason.marker')
          return
        }
        if (decoded.text.trim() === '' || decoded.text === baseline.draft) {
          noticeOptimize('optimize.reason.unchanged')
          return
        }
        const next = decoded.references.length > 0 ? { text: decoded.text, references: decoded.references } : decoded.text
        optimizeWritten.current = decoded.text
        try {
          inputActions.setDraft(next)
        } catch {
          optimizeWritten.current = null
          noticeOptimize('optimize.reason.model')
          return
        }
        setOptimizeOriginal(stash)
        setOptimize({ state: 'done' })
        armOptimizeTimer(OPTIMIZE_DONE_MS)
        // 收起状态下用快捷键改了一遍：把这一条带回来，「还原」得有地方点。
        if (hidden) setDismissed(null)
      }, [
        armOptimizeTimer,
        captureDraft,
        draft,
        draftRev,
        hidden,
        inputActions,
        mode,
        noticeOptimize,
        occurrences,
        phase,
        resetOptimize,
        sessionId,
      ])

      /** 还原到优化前的原稿：只在「已优化」还看得见时可点。 */
      const restoreOptimized = useCallback(() => {
        const stash = optimizeOriginal
        if (stash === null) return
        if (optimizeTimer.current !== null) {
          clearTimeout(optimizeTimer.current)
          optimizeTimer.current = null
        }
        optimizeWritten.current = null
        setOptimize(null)
        setOptimizeOriginal(null)
        restoreDraft(stash)
      }, [optimizeOriginal, restoreDraft])

      /** 切换优化幅度：这一档记住，下次打开页面还是它。 */
      const chooseMode = useCallback((next) => {
        const value = next === 'structure' ? 'structure' : 'clear'
        setMode(value)
        writeOptimizeMode(value)
      }, [])

      // 换会话或换一轮：上一轮的优化状态不跨轮保留，在途请求也停掉。
      useEffect(() => {
        optimizeSeq.current += 1
        resetOptimize()
      }, [sessionId, turn, resetOptimize])

      /**
       * 草稿被改动时不保留「已优化 · 还原」。
       *
       * 两个例外：投影刚把我们写的改写稿送回来（那是它自己）；以及正在运行时
       * 用户改草稿（结果回来会因修订号变化被丢掉，这里不动状态）。
       */
      useEffect(() => {
        if (typeof draft !== 'string') return
        const written = optimizeWritten.current
        if (written !== null) {
          if (draft === written) return
          optimizeWritten.current = null
        }
        if (optimizeTimer.current !== null) {
          clearTimeout(optimizeTimer.current)
          optimizeTimer.current = null
        }
        setOptimize((prev) => (prev !== null && prev.state !== 'running' ? null : prev))
        setOptimizeOriginal((prev) => (prev === null ? prev : null))
      }, [draft])

      // Cmd/Ctrl+Shift+Enter：焦点在输入框里时优化当前草稿。
      // 用捕获阶段：编辑器的 keymap 可能先在冒泡阶段把 Enter 当换行消费掉。
      useEffect(() => {
        if (typeof document === 'undefined') return undefined
        const onKeyDown = (event) => {
          if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
          if (!(event.metaKey || event.ctrlKey) || !event.shiftKey) return
          if (event.key !== 'Enter') return
          const target = event.target
          const editable =
            target !== null && target !== undefined && typeof target.closest === 'function'
              ? target.closest('[data-composer-input]')
              : null
          if (editable === null) return
          event.preventDefault()
          event.stopPropagation()
          optimizeLive.current()
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown, true)
        }
      }, [])

      // setDraft 通过编辑器异步投影回 InputState，等草稿真的变了再提交；
      // 没发出去（宿主忙/审批，或草稿根本没落到编辑器）时不覆盖用户的草稿，先还原再让用户决定。
      useEffect(() => {
        if (pendingSend === null) return undefined
        const settle = () => {
          setPendingSend(null)
          // 草稿里本来就是这个建议：内容已经就位，可以照发。
          if (phase !== 'plain' || (draft === pendingSend.baseline && draft !== pendingSend.prompt)) {
            restoreStash(pendingSend.stash)
            return
          }
          // 交出去之后要等宿主清空编辑器再回填，交给下面那个 effect。
          restoreRef.current = { stash: pendingSend.stash, at: Date.now() }
          try {
            inputActions.submit()
          } catch {
            restoreRef.current = null
            restoreStash(pendingSend.stash)
          }
        }
        const landed = draft !== pendingSend.baseline || draft === pendingSend.prompt
        if (landed) {
          settle()
          return undefined
        }
        const timer = setTimeout(settle, 600)
        return () => {
          clearTimeout(timer)
        }
      }, [draft, phase, pendingSend, inputActions, restoreStash])

      // 宿主接受消息后会清空编辑器；等它清空再回填原草稿，免得和清空动作抢。
      // 超过 RESTORE_WINDOW 还没清空，说明消息没被接受，就放弃回填，避免旧内容在以后某次清空时突然冒出来。
      useEffect(() => {
        const pending = restoreRef.current
        if (pending === null) return undefined
        if (draft !== '') {
          if (Date.now() - pending.at > RESTORE_WINDOW) {
            restoreRef.current = null
            sendingRef.current = false
          }
          return undefined
        }
        restoreRef.current = null
        restoreStash(pending.stash)
        return undefined
      }, [draft, restoreStash])

      /** 收起浮层并取消未触发的悬停计时。 */
      const hideHint = useCallback(() => {
        if (hintTimer.current !== null) {
          clearTimeout(hintTimer.current)
          hintTimer.current = null
        }
        setHintShown(false)
        setHint(null)
      }, [])

      /**
       * 悬停 HINT_DELAY 后在卡片上方弹出浮层；拿不到 portal 时静默跳过。
       * `via` 区分指针悬停与键盘聚焦，两种来源的失效条件不同。
       */
      const showHint = useCallback((node, text, via) => {
        if (createPortal === null || node === null || node === undefined) return
        if (hintTimer.current !== null) clearTimeout(hintTimer.current)
        hintTimer.current = setTimeout(() => {
          hintTimer.current = null
          // 计时器可能在切到后台或卡片已被卸载之后才到点，此时弹出来就是幽灵浮层。
          if (!node.isConnected || document.hidden) return
          if (via === 'hover' ? !node.matches(':hover') : !node.contains(document.activeElement)) return
          const rect = node.getBoundingClientRect()
          const dockRect = dockRef.current !== null ? dockRef.current.getBoundingClientRect() : null
          const base = dockRect !== null && dockRect.width > 0 ? dockRect.left : rect.left
          const maxRight = dockRect !== null && dockRect.width > 0 ? dockRect.right : rect.left + rect.width
          // 上方空间不足时改为在卡片下方展开，避免浮层跑出视口。
          const place = rect.top >= 160 ? 'above' : 'below'
          setHintShown(false)
          setHintLeft(rect.left)
          setHint({
            text,
            node,
            via,
            anchor: rect,
            base,
            maxRight,
            place,
            edge: place === 'above' ? window.innerHeight - rect.top + 8 : rect.bottom + 8,
          })
        }, HINT_DELAY)
      }, [])

      // 浮层宽度随内容变化，渲染后按实际宽度把它拉回对话框范围内，再显形。
      useEffect(() => {
        if (hint === null) return undefined
        // 来源卡片已经被卸载（比如换了一轮），浮层没有可信坐标，直接收掉。
        if (!hint.node.isConnected || document.hidden) {
          hideHint()
          return undefined
        }
        const node = hintRef.current
        if (node === null) return undefined
        const width = node.getBoundingClientRect().width
        let left = hint.anchor.left
        if (left + width > hint.maxRight) left = hint.maxRight - width
        if (left < hint.base) left = hint.base
        if (Math.abs(left - hintLeft) > 0.5) {
          setHintLeft(left)
          return undefined
        }
        setHintShown(true)
        return undefined
      }, [hint, hintLeft, hideHint])

      // 卸载时清掉两个计时器，避免离开会话后还回调；待回填的草稿也一并丢弃，
      // 免得切到别的会话后把上一个会话的内容写进新输入框。
      useEffect(
        () => () => {
          if (hintTimer.current !== null) clearTimeout(hintTimer.current)
          if (clickTimer.current !== null) clearTimeout(clickTimer.current)
          if (optimizeTimer.current !== null) clearTimeout(optimizeTimer.current)
          const active = optimizeAbort.current
          optimizeAbort.current = null
          if (active !== null) {
            try {
              active.abort()
            } catch {
              // 卸载路径上不能再抛出去。
            }
          }
          optimizeSeq.current += 1
          restoreRef.current = null
        },
        [],
      )

      // 浮层只该在当前轮、当前可见、且来源仍然有效时存在。
      // 轮次切换会让卡片整体重建，旧元素被卸载时不会派发 mouseleave，这一处是兜底。
      useEffect(() => {
        hideHint()
      }, [turn, running, hidden, hideHint])

      // 窗口失焦、页面隐藏、指针取消都属于「输入已经离开」，浮层必须收掉。
      useEffect(() => {
        if (hint === null) return undefined
        const onBlur = () => hideHint()
        const onVisibility = () => {
          if (document.hidden) hideHint()
        }
        window.addEventListener('blur', onBlur)
        document.addEventListener('visibilitychange', onVisibility)
        window.addEventListener('pointercancel', onBlur)
        // fixed 定位的坐标在任何滚动或改尺寸之后都会失真，与其重算不如直接收起。
        window.addEventListener('scroll', onBlur, true)
        window.addEventListener('resize', onBlur)
        return () => {
          window.removeEventListener('blur', onBlur)
          document.removeEventListener('visibilitychange', onVisibility)
          window.removeEventListener('pointercancel', onBlur)
          window.removeEventListener('scroll', onBlur, true)
          window.removeEventListener('resize', onBlur)
        }
      }, [hint, hideHint])

      // 指针一旦离开来源卡片就收起：不依赖 mouseleave，浏览器漏发时也能自愈。
      useEffect(() => {
        if (hint === null) return undefined
        const node = hint.node
        let frame = 0
        const onMove = (event) => {
          const x = event.clientX
          const y = event.clientY
          if (frame !== 0) return
          frame = requestAnimationFrame(() => {
            frame = 0
            if (!node.isConnected) {
              hideHint()
              return
            }
            const rect = node.getBoundingClientRect()
            if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) hideHint()
          })
        }
        window.addEventListener('pointermove', onMove, { passive: true })
        return () => {
          window.removeEventListener('pointermove', onMove)
          if (frame !== 0) cancelAnimationFrame(frame)
        }
      }, [hint, hideHint])

      /**
       * 点卡片：没选中就追加，已选中就按当初写进去的那段移除。
       *
       * 移除只认「文本仍然原样存在」：用户把这段改过之后，卡片已经自动取消
       * 高亮，这里也找不到可删的片段，于是只清掉选中态，不动用户改后的内容。
       */
      const togglePick = useCallback(
        (key, text) => {
          // 点卡片是另一条入口：退出历史模式，免得下一次 ↑ 接在旧下标上。
          historyAt.current = null
          const current = typeof draft === 'string' ? draft : ''
          const entry = picked.find((item) => item.key === key)
          if (entry !== undefined) {
            const next = removePickedText(current, entry)
            setPicked((prev) => prev.filter((item) => item.key !== key))
            if (next === null) return
            writtenDraftRef.current = next
            inputActions.setDraft(next)
            return
          }
          const appended = appendPickedText(current, text)
          writtenDraftRef.current = appended.next
          setPicked((prev) => [...prev, { key, text, chunk: appended.chunk }])
          inputActions.setDraft(appended.next)
        },
        [draft, inputActions, picked],
      )

      const sendNow = useCallback(
        (prompt) => {
          // 发送期间草稿会先变成这条建议、再被宿主清空；那都不是用户在编辑。
          sendingRef.current = true
          const stash = captureDraft()
          // 附件不跟着这条建议走：先摘下来（只是从草稿里移出，不释放对象），发完再挂回去。
          for (const id of stash.attachments) {
            try {
              inputActions.removeAttachment(id)
            } catch {
              // 摘不掉就照常发送，附件最多跟着这条消息走。
            }
          }
          setPendingSend({ prompt, baseline: typeof draft === 'string' ? draft : '', stash })
          inputActions.setDraft(prompt)
        },
        [captureDraft, draft, inputActions],
      )

      if (hidden) return null
      if (unavailable !== null) {
        // 写入面失效：不显示（已经过期的）建议，改成一行状态说明，并保留悬浮提示的原因。
        const reason = typeof unavailable.reason === 'string' ? unavailable.reason : ''
        return h(
          'div',
          { className: 'nsx-dock', ref: dockRef, 'data-state': 'unavailable' },
          h('style', { key: 'nsx-style' }, CSS),
          h(
            'div',
            { className: 'nsx-bar' },
            h(
              'div',
              { className: 'nsx-notice', role: 'status', title: reason === '' ? undefined : reason },
              h(AlertIcon),
              h('span', { className: 'nsx-notice-text' }, translate('notice.unavailable')),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'nsx-dismiss',
                title: translate('suggestion.dismiss'),
                'aria-label': translate('suggestion.dismiss'),
                tabIndex: 0,
                onClick: dismiss,
              },
              h(CloseIcon),
            ),
          ),
        )
      }
      const cards = []
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index]
        if (item === null || typeof item !== 'object') continue
        // 显示的就是发送的：统一取 prompt，兼容早期只写了 label 的历史数据。
        const raw = typeof item.prompt === 'string' ? item.prompt : item.label
        const text = typeof raw === 'string' ? raw.trim() : ''
        if (text === '') continue
        // 文案也进 key：同一轮里建议被刷新替换时，旧选中态不会误挂到新卡片上。
        const key = `${turn}-${index}:${text}`
        const isPicked = picked.some((entry) => entry.key === key)
        cards.push(
          h(
            'div',
            {
              key,
              className: 'nsx-card',
              'data-picked': isPicked ? 'true' : undefined,
              onMouseEnter: (event) => showHint(event.currentTarget, text, 'hover'),
              onMouseLeave: hideHint,
            },
            h(
              'button',
              {
                type: 'button',
                className: 'nsx-label',
                // 加进草稿后是选中态：再点一次把它从中移除。
                'aria-pressed': isPicked ? 'true' : 'false',
                // 单击先等一拍：这段时间里出现第二击就说明用户要的是双击发送。
                onClick: () => {
                  if (clickTimer.current !== null) clearTimeout(clickTimer.current)
                  clickTimer.current = setTimeout(() => {
                    clickTimer.current = null
                    togglePick(key, text)
                  }, CLICK_DELAY)
                },
                onDoubleClick: () => {
                  if (clickTimer.current !== null) {
                    clearTimeout(clickTimer.current)
                    clickTimer.current = null
                  }
                  sendNow(text)
                },
                onFocus: (event) => showHint(event.currentTarget, text, 'focus'),
                onBlur: hideHint,
              },
              clipCardText(text),
            ),
            h('span', { className: 'nsx-divider', 'aria-hidden': true }),
            h(
              'button',
              {
                type: 'button',
                className: 'nsx-send',
                title: translate('suggestion.send'),
                'aria-label': translate('suggestion.sendHint'),
                onClick: () => sendNow(text),
              },
              h(ArrowUpIcon),
            ),
          ),
        )
      }
      /**
       * 优化控件只依赖草稿本身，不依赖建议：建议还没生成、正在生成、或本轮建议
       * 已被收起时，草稿仍然可以优化。四个条件缺一不可——有内容、不是命令草稿、
       * 宿主处在可编辑阶段、接口确实挂上了。
       */
      const canOptimize =
        !optimizeMissing &&
        typeof draft === 'string' &&
        draft.trim() !== '' &&
        !draft.trim().startsWith('/') &&
        (typeof phase !== 'string' || phase === 'plain')
      /** 建议卡只在轮次结束、也没有在等用户回答时出现；优化不受这条限制。 */
      const showCards = cards.length > 0 && !running && !asking
      const diagnostics = showSource || projection?.showSource === true
      const sourceNode = showCards && diagnostics && source !== null
        ? h('span', {
            className: 'nsx-source',
            'data-source': source,
            title: translate(source === 'agent' ? 'source.agentHint' : 'source.modelHint'),
            'aria-label': translate(source === 'agent' ? 'source.agentHint' : 'source.modelHint'),
          }, translate(source === 'agent' ? 'source.agent' : 'source.model'))
        : null
      if (!showCards && !canOptimize) return null

      /** 幅度两档之一：选中的那档用底色 + 主文字色标出来。 */
      const modeButton = (value, label, title) =>
        h(
          'button',
          {
            type: 'button',
            className: 'nsx-opt-mode-btn',
            'data-active': mode === value ? 'true' : undefined,
            'aria-pressed': mode === value ? 'true' : 'false',
            title,
            onClick: () => chooseMode(value),
          },
          label,
        )

      /**
       * 优化控件：左边是动作，右边是幅度，再右边是状态。
       *
       * 三种状态共用按钮那一个格子：运行中（再点一次取消）、已优化（可还原）、
       * 失败原因（几秒后自己消失）。高度一致，整条不会因为状态变化而跳动。
       */
      const optimizeNode = canOptimize
        ? h(
            'div',
            { className: 'nsx-opt' },
            optimize !== null && optimize.state === 'running'
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'nsx-opt-btn',
                    'data-running': 'true',
                    title: translate('optimize.cancel'),
                    'aria-label': translate('optimize.cancel'),
                    onClick: resetOptimize,
                  },
                  translate('optimize.running'),
                )
              : optimize !== null && optimize.state === 'done'
                ? h(
                    'div',
                    { className: 'nsx-opt-status', role: 'status' },
                    h('span', null, translate('optimize.done')),
                    h(
                      'button',
                      { type: 'button', className: 'nsx-opt-undo', onClick: restoreOptimized },
                      translate('optimize.restore'),
                    ),
                  )
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'nsx-opt-btn',
                      title: translate('optimize.hint'),
                      'aria-label': translate('optimize.hint'),
                      onClick: () => {
                        void runOptimize()
                      },
                    },
                    h(SparkleIcon),
                    translate('optimize.label'),
                  ),
            h(
              'div',
              { className: 'nsx-opt-mode', role: 'group', 'aria-label': translate('optimize.modeGroup') },
              modeButton('clear', translate('optimize.modeClear'), translate('optimize.modeClearHint')),
              modeButton('structure', translate('optimize.modeStructure'), translate('optimize.modeStructureHint')),
            ),
            optimize !== null && optimize.state === 'notice'
              ? h(
                  'div',
                  { className: 'nsx-opt-status', 'data-tone': 'error', role: 'status', title: optimize.text },
                  optimize.text,
                )
              : null,
          )
        : null

      const hintNode =
        hint !== null && createPortal !== null
          ? createPortal(
              h(
                'div',
                {
                  ref: hintRef,
                  className: hintShown ? 'nsx-hint nsx-hint-visible' : 'nsx-hint',
                  role: 'tooltip',
                  style:
                    hint.place === 'above'
                      ? { left: `${hintLeft}px`, bottom: `${hint.edge}px`, maxWidth: `${hint.maxRight - hint.base}px` }
                      : { left: `${hintLeft}px`, top: `${hint.edge}px`, maxWidth: `${hint.maxRight - hint.base}px` },
                },
                h('div', { className: 'nsx-hint-text' }, hint.text),
                h('div', { className: 'nsx-hint-rule' }, translate('hint.rule')),
              ),
              document.body,
            )
          : null

      return h(
        'div',
        { className: 'nsx-dock', ref: dockRef },
        h('style', { key: 'nsx-style' }, CSS),
        h(
          'div',
          { className: 'nsx-bar' },
          optimizeNode,
          sourceNode,
          showCards
            ? h(
                'div',
                { className: 'nsx-row', 'data-source': diagnostics ? source ?? undefined : undefined, role: 'group', 'aria-label': translate('suggestions.label') },
                edges.left
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'nsx-nav nsx-nav-prev',
                        title: translate('nav.prev'),
                        'aria-label': translate('nav.prev'),
                        onClick: () => scrollToEdge('start'),
                      },
                      h(ChevronLeftIcon),
                    )
                  : null,
                h('div', { className: 'nsx-viewport', ref: viewportRef }, cards),
                edges.right
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'nsx-nav nsx-nav-next',
                        title: translate('nav.next'),
                        'aria-label': translate('nav.next'),
                        onClick: () => scrollToEdge('end'),
                      },
                      h(ChevronRightIcon),
                    )
                  : null,
              )
            : null,
          showCards
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'nsx-dismiss',
                  title: translate('suggestion.dismiss'),
                  'aria-label': translate('suggestion.dismiss'),
                  'aria-hidden': holdDismiss ? 'true' : undefined,
                  'data-held': holdDismiss ? 'true' : undefined,
                  tabIndex: holdDismiss ? -1 : 0,
                  onClick: dismiss,
                },
                h(CloseIcon),
              )
            : null,
        ),
        hintNode,
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'follow-up-prompts: dictionaries')
        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.dock',
              id: 'follow-up-prompts',
              order: 30,
              locale: NS,
            },
            FollowUpPromptsDock,
          ),
        )
      },
    }
  },
})
