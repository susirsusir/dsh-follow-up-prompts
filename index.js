/**
 * Host 半：在一轮对话结束时（turn/end，原因为 completed 或 error）调用一次模型，
 * 让模型看着本轮的请求、工具轨迹与答复给出「下一步可以发送的指令」，并把结果作为
 * 自定义 durable 事件写入会话日志，由同名 projection 折叠成 Client 可直接读取的视图数据。
 */

import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 诊断日志路径：宿主日志不可见时用它定位「没有出现建议」的原因。 */
const DEBUG_FILE = join(tmpdir(), 'dsh-follow-up-prompts.log')

function debug(stage, detail) {
  try {
    const body = detail === undefined ? '' : typeof detail === 'string' ? detail : JSON.stringify(detail)
    appendFileSync(DEBUG_FILE, `${new Date().toISOString()} [${stage}] ${body}\n`)
  } catch {
    // 诊断日志写不进去不影响插件功能。
  }
}

function describe(error) {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error)
}

/**
 * 写入面可用性：按会话记，只活在内存里。
 *
 * 它不进会话日志（写入面坏了就写不进去），也不进 projection state（旧会话
 * 恢复时会读到过期结论），只作为 `wire.view` 的输入：投影视图每次被读取时
 * 顺带带上当前结论，Client 据此把「没有建议」换成「建议功能不可用」。
 */
const availability = new Map()
/** 上限只防止异常情况下无限增长；正常使用远到不了。 */
const AVAILABILITY_LIMIT = 256

function noteAvailability(session, status) {
  const id = typeof session?.id === 'string' ? session.id : ''
  if (id === '') return
  availability.delete(id)
  availability.set(id, status)
  if (availability.size > AVAILABILITY_LIMIT) {
    const oldest = availability.keys().next().value
    if (oldest !== undefined) availability.delete(oldest)
  }
}

function markUnavailable(session, reason) {
  noteAvailability(session, { available: false, reason })
}

function markAvailable(session) {
  noteAvailability(session, { available: true, reason: '' })
}

/**
 * 同一个会话的同一个原因只报一次：既有宿主日志（`ctx.logger.warn`），
 * 也留一条诊断记录。升级导致写入面变化时，宿主日志能直接看到，不必去翻临时目录。
 */
function createReporter(ctx) {
  const reported = new Set()
  return (session, key, message) => {
    // 即使已经报过，也要让建议条切到「不可用」：状态是给用户看的，告警是给日志看的。
    markUnavailable(session, message)
    const scoped = `${typeof session?.id === 'string' ? session.id : ''}\u0000${key}`
    if (reported.has(scoped)) return
    reported.add(scoped)
    debug('guard/report', { key, message })
    try {
      ctx.logger?.warn?.(`[dsh-follow-up-prompts] ${message}`)
    } catch {
      // 宿主没有 logger 时只留诊断日志。
    }
  }
}

/** 降级时展示的空列表；固定引用，避免视图被误判成变化。 */
const NO_ITEMS = Object.freeze([])
/** Client 视图：未降级时就是折叠出的数据，降级时换成一行提示。按会话缓存。 */
const VIEW_CACHE_LIMIT = 32
const viewCache = new Map()

function viewOf(state) {
  const status = state.sessionId === '' ? undefined : availability.get(state.sessionId)
  const reason = status !== undefined && status.available === false ? status.reason : ''
  // 写入面不可用时，上一轮的建议已经过期，直接不展示，换成提示行。
  const items = reason === '' ? state.items : NO_ITEMS
  const cached = viewCache.get(state.sessionId)
  // 视图对象必须复用引用，否则每次驱赶都当作变化推给 Client。
  if (
    cached !== undefined &&
    cached.reason === reason &&
    cached.items === items &&
    cached.turn === state.turn &&
    cached.createdAt === state.createdAt
  ) {
    return cached.view
  }
  const view = {
    turn: state.turn,
    items,
    createdAt: state.createdAt,
    unavailable: reason === '' ? null : { reason },
  }
  viewCache.delete(state.sessionId)
  viewCache.set(state.sessionId, { reason, items, turn: state.turn, createdAt: state.createdAt, view })
  if (viewCache.size > VIEW_CACHE_LIMIT) {
    const oldest = viewCache.keys().next().value
    if (oldest !== undefined) viewCache.delete(oldest)
  }
  return view
}

/** projection key，Client 通过 useProjection('followUpPrompts') 读取。 */
const PROJECTION_KEY = 'followUpPrompts'
/**
 * 输入历史的 projection key，Client 通过 useProjection('promptHistory') 读取。
 *
 * 与建议视图分开注册：建议每轮整体重写，历史只增不删，塞进同一个 key 会让
 * 任何一侧的变化都惊动另一侧。
 */
const HISTORY_KEY = 'promptHistory'
/** 历史最多保留的条数：够翻回几十条，又不会让每条 checkpoint 都变胖。 */
const HISTORY_LIMIT = 50
/** 历史文本总量上限：超大粘贴只留最近一条，不让整份历史跟着日志走。 */
const HISTORY_TOTAL_CHARS = 100_000
/** Client 读不到历史时的空列表；固定引用，避免被误判成变化。 */
const NO_TEXTS = Object.freeze([])
/**
 * 自定义 durable 事件类型。
 *
 * DSH 的持久化层只接受两类事件：核心白名单内的类型，或者带 `ignorable: true`
 * 标记的外部事件。外部插件必须用 `plugin:` 前缀声明自己的记录，否则读取端会
 * 拒绝解释整份日志（表现为「历史加载失败」）。
 */
const EVENT_TYPE = 'plugin:dsh-follow-up-prompts/ready'
/** 1.0.0 及更早版本写下的旧类型；读取端继续折叠，历史建议不会丢。 */
const LEGACY_EVENT_TYPE = 'follow-up-prompts/ready'
/**
 * 单次模型请求的超时时间。
 *
 * 20 秒曾经够用，但建议请求与本轮回答并行占上游配额，长会话偶发 20 秒以上
 * 才回第一个 token（实测 20.0 秒被中止、一条建议都没写）。这里留出余量：
 * 正常情况下轻模型 3~7 秒就返回，30 秒只是兜住偶发抖动，不会拖慢正常路径。
 */
const REQUEST_TIMEOUT_MS = 30_000
/**
 * 自检/排障用：把超时阈值临时改小，才能在秒级跑完「超时」用例。
 * 未设置或非法值时用 `REQUEST_TIMEOUT_MS`，正常运行不受影响。
 */
const TIMEOUT_ENV = 'DSH_FOLLOW_UP_PROMPTS_TIMEOUT_MS'

function requestTimeoutMs() {
  try {
    const raw = Number(process.env[TIMEOUT_ENV])
    return Number.isFinite(raw) && raw > 0 ? raw : REQUEST_TIMEOUT_MS
  } catch {
    return REQUEST_TIMEOUT_MS
  }
}
/**
 * 建议模型的选择策略与缓存。
 *
 * 建议只需要「快」——三条短指令，不需要推理。但同一 provider 里常常同时挂着
 * 推理重模型和轻模型，沿用它本轮用的 model 会既慢又贵，还更容易撞超时。
 * 这里按 provider 缓存可服务模型清单，让 auto 在同一 provider 内挑轻模型；
 * 清单是宿主内存里的已安装目录（不联网），缓存只为省掉每轮的重复枚举。
 */
const MODEL_CACHE_TTL_MS = 10 * 60 * 1_000
/** 名字里带这些片段的模型视为轻量档，按顺序优先。 */
const CHEAP_MODEL_HINTS = ['flash', 'mini', 'lite', 'small', 'instant', 'turbo', 'haiku', 'nano', 'fast']
/** `suggestionModel` 的取值：auto 自动挑、session 沿用本轮、其余按模型 id 固定。 */
const AUTO_MODEL = 'auto'
const SESSION_MODEL = 'session'
/** provider → { at, models }；provider 切换自然各存一份，不必手动清理。 */
const modelCache = new Map()
/**
 * 建议请求的输出预算。
 *
 * 最多五条短指令（其中至多两条是合并建议）加一层 JSON 外壳，关掉推理后
 * 1536 足够；留出余量是为了模型偶尔不守约（多写几条或加解释）时仍能解析。
 */
const SUGGESTION_MAX_TOKENS = 1_536
/** 最多保留五条建议；超出后由客户端横向滚动展示。 */
const MAX_SUGGESTIONS = 5
/** 单条建议的保底名额：有合并建议时也只让合并占用剩下的位置。 */
const MAX_PLAIN_SUGGESTIONS = 3
/** 合并建议的上限；再多就挤掉了单条的价值。 */
const MAX_COMBINED_SUGGESTIONS = 2
/** 单条建议与上下文的长度上限，避免把整轮长文塞进请求。 */
const MAX_PROMPT_CHARS = 80
const USER_EXCERPT_CHARS = 2_000
const ASSISTANT_EXCERPT_CHARS = 4_000
/** 本轮工具轨迹：最多记多少次调用、单条摘要多长、整段摘录多长。 */
const TOOL_ACTIVITY_LIMIT = 40
const TOOL_DIGEST_CHARS = 60
const ACTIVITY_EXCERPT_CHARS = 1_000

/**
 * 写入面守卫：`publicationEntry` 与 `commit` 是 DSH 的内部方法，没有对外契约，
 * 升级时可能被移除或收紧。它们不可用时建议既写不进日志、也折叠不出视图，
 * 所以必须显式报出来，而不是每轮静默丢弃。
 */
const REQUIRED_WRITE_METHODS = ['publicationEntry', 'commit']

/**
 * 自检开关：设为 1 时把本插件当作「写入面不可用」，用来在实际界面上确认
 * 提示行长什么样，而不用真的等一次 DSH 升级把它弄坏。
 */
const FORCE_ENV = 'DSH_FOLLOW_UP_PROMPTS_FORCE_UNAVAILABLE'

function forcedUnavailable() {
  try {
    return process.env[FORCE_ENV] === '1'
  } catch {
    return false
  }
}

/** 返回当前会话缺失的写入面方法名（空数组表示可用）。 */
function missingWriteMethods(session) {
  return REQUIRED_WRITE_METHODS.filter((name) => typeof session?.[name] !== 'function')
}

/**
 * 追加一条建议记录到会话日志。
 *
 * `session.append` 只接受 type/data 与 surface 选项，无法携带 `ignorable`
 * 标记，用它写外部类型会产出「未知且不可忽略」的事件，导致整份会话日志
 * 在校验时被拒绝（历史加载失败）。这里改为自行构造完整信封，再交给
 * `session.commit`：它负责顺序校验、写盘与观察者通知。
 *
 * 写入面缺失时抛出带固定前缀的错误，调用方据此降级并报一次告警。
 */
function appendReadyRecord(session, payload) {
  const missing = missingWriteMethods(session)
  if (missing.length !== 0) throw new Error(`write surface missing: ${missing.join(', ')}`)
  const entry = session.publicationEntry()
  const event = Object.freeze({
    type: EVENT_TYPE,
    seq: session.seq,
    time: Date.now(),
    data: payload,
    ignorable: true,
  })
  session.commit(event, entry)
  markAvailable(session)
}

const SYSTEM_PROMPT = [
  'You suggest the next instructions a user may want to send after an assistant turn.',
  '',
  'Rules:',
  '- Read the user request, the tool activity and the assistant answer below.',
  '- Each suggestion is one complete instruction the user can send as-is: what the user reads is exactly what gets sent.',
  '- Match the language of the user request. A single Chinese suggestion must be at most 16 characters; a single English one at most 40.',
  '- Start with a verb. Never repeat the previous request, never restate what was just completed, never add explanations.',
  '- Use the tool activity to avoid what this turn already did; suggest a genuinely different next step.',
  '- Return 2 or 3 distinct single suggestions, ordered by how likely the user wants them next.',
  '- If the turn failed, suggest concrete recovery steps (retry, find the cause, work around it). Never a bare "continue".',
  '- If two or three of them could be carried out in one instruction, also return up to two combined suggestions that name both actions concretely; skip a merge that reads awkwardly or contradicts itself (pushing versus not pushing, option A versus option B). A combined suggestion may run longer than a single one, but stay within 30 Chinese characters or 40 English ones.',
  '- "combines" lists the zero-based positions of the single suggestions a combined one merges.',
  '- Do not deliberate: emit the JSON object immediately, with no analysis, no plan, no commentary.',
  '- Reply with JSON only: {"suggestions":[{"prompt":"..."},{"prompt":"...","combines":[0,2]}]}',
].join('\n')

export const inject = ['llm', 'sessionProjections']

export function apply(ctx, config) {
  /**
   * 本插件的配置（来自 cordis patch 条目里的 `config` 字段）。
   *
   * 只认一个键：`suggestionModel`——`auto`（缺省，自动挑轻模型）/ `session`
   * （沿用本轮模型）/ `provider/model` 或 `model`（固定）。写错不影响启动，
   * 顶多是固定到一个不存在的模型，由 `suggest/model-fallback` 兜底。
   */
  const settings = Object.freeze({
    suggestionModel: typeof config?.suggestionModel === 'string' ? config.suggestionModel.trim() : '',
  })
  /** 按会话累积本轮的输入、输出与模型路由（WeakMap 不会阻止会话被回收）。 */
  const states = new WeakMap()
  const report = createReporter(ctx)
  /** 每个会话首次见到时检查一次写入面，让「升级后不兼容」在第一条事件上就现形。 */
  const probed = new WeakSet()

  const stateOf = (session) => {
    let state = states.get(session)
    if (state === undefined) {
      state = {
        turn: 0,
        route: undefined,
        user: '',
        assistant: '',
        tools: [],
        toolsDropped: 0,
        busy: false,
        controller: undefined,
      }
      states.set(session, state)
    }
    return state
  }

  /** 日志只写不读：这里把写入结果暴露成视图。 */
  const projection = ctx.effect(() => {
    let handle
    let disposed = false
    void ctx.sessionProjections
      .register({
        key: PROJECTION_KEY,
        // 纯 JS 插件不依赖 zod，运行时只需要 parse 方法存在。
        stateSchema: { parse: (value) => value },
        // sessionId 进入 state，视图才能查到该会话的运行时可用性。
        init: (header) => ({
          sessionId: typeof header?.id === 'string' ? header.id : '',
          turn: 0,
          items: [],
          createdAt: 0,
          rev: 0,
        }),
        apply: (state, event) => {
          // 每条事件都推进一次 rev：投影只在 state 引用变化时才重算视图，
          // 而「写入面是否可用」是运行时状态、不可能写进日志。少了这一步，
          // 可用性一变 Client 也读不到，提示行永远不会出现。
          const rev = (Number(state.rev) || 0) + 1
          // 新旧两种记录都折叠，保证升级后历史建议仍然可见。
          if (event.type !== EVENT_TYPE && event.type !== LEGACY_EVENT_TYPE) return { ...state, rev }
          const data = event.data
          if (data === null || typeof data !== 'object' || !Array.isArray(data.items)) return { ...state, rev }
          return {
            ...state,
            rev,
            turn: Number(data.turn) || 0,
            items: data.items,
            createdAt: Number(data.createdAt) || 0,
          }
        },
        wire: {
          viewSchema: { parse: (value) => value },
          view: viewOf,
        },
        // rev 让旧 checkpoints 的重放计数与新版本不一致，索性整体作废一次。
        stateVersion: 3,
      })
      .then(
        (value) => {
          handle = value
          if (disposed) void value.dispose()
        },
        (error) => {
          debug('projection/failed', describe(error))
          // key 冲突等注册失败只影响本插件，不打断会话。
        },
      )
    return () => {
      disposed = true
      void handle?.dispose()
    }
  }, 'follow-up-prompts: projection')

  /**
   * 输入历史：把「真人发出去的每句话」折叠成一份只读列表，供 Client 用 ↑/↓ 翻找。
   *
   * 数据必须存在会话日志里（而不是 Client 内存里）：刷新页面、重启 DSH 之后
   * 历史仍然在，才算「之前发过的话」。它也不依赖写入面——折叠的是别人已经写进
   * 日志的 `user/message`，所以写入面不可用时历史照常可用。
   */
  const history = ctx.effect(() => {
    let handle
    let disposed = false
    void ctx.sessionProjections
      .register({
        key: HISTORY_KEY,
        stateSchema: { parse: (value) => value },
        init: () => ({ texts: [] }),
        apply: (state, event) => {
          // 其余事件一律原样返回：投影只在引用变化时才重算视图。
          if (event?.type !== 'user/message') return state
          // 工具、子会话、系统注入都不是用户敲进来的，翻出来也发不出去。
          if (event.data?.source?.kind !== 'user') return state
          const text = historyTextOf(event.data.content)
          if (text === '') return state
          const texts = Array.isArray(state.texts) ? state.texts : NO_TEXTS
          const next = pushHistory(texts, text)
          if (next === texts) return state
          return { ...state, texts: next }
        },
        wire: {
          viewSchema: { parse: (value) => value },
          view: historyViewOf,
        },
        // 首次发布；以后改结构（比如加时间戳）再递增。
        stateVersion: 1,
      })
      .then(
        (value) => {
          handle = value
          if (disposed) void value.dispose()
        },
        (error) => {
          debug('history/failed', describe(error))
          // key 冲突等注册失败只影响历史翻找，不打断会话。
        },
      )
    return () => {
      disposed = true
      void handle?.dispose()
    }
  }, 'follow-up-prompts: history projection')

  const onEvent = (session, event) => {
    if (event === null || typeof event !== 'object') return
    if (!probed.has(session)) {
      probed.add(session)
      // 子会话本来就不产生建议，不必为它探测写入面，也不会在子会话界面挂提示。
      if (session.header?.origin !== 'subagent') {
        if (forcedUnavailable()) {
          report(session, 'forced', `建议功能不可用（${FORCE_ENV}=1，自检用）`)
          return
        }
        const missing = missingWriteMethods(session)
        if (missing.length !== 0) {
          report(session, 'write-surface', `当前 DSH 未提供 ${missing.join(' / ')}，建议功能不可用（本轮起不再请求模型）`)
        }
      }
    }
    const type = event.type
    const data = event.data

    if (type === 'request/header') {
      const config = data?.header?.config
      if (typeof config?.provider === 'string' && typeof config?.model === 'string') {
        stateOf(session).route = {
          provider: config.provider,
          model: config.model,
          ...(typeof config.reasoningEffort === 'string' ? { reasoningEffort: config.reasoningEffort } : {}),
        }
      }
      return
    }

    if (type === 'turn/start') {
      const state = stateOf(session)
      state.turn = Number(data?.turn) || 0
      state.user = ''
      state.assistant = ''
      state.tools = []
      state.toolsDropped = 0
      // 新一轮开始时取消上一轮还在路上的请求，并清空旧建议，避免结束时闪回上一条。
      // 清空必须无条件写：进程重启后内存里没有「上一轮有建议」的标记，而投影可能
      // 还留着上一轮的卡片，那一轮结束时就会先闪回旧建议再换成新的。
      state.controller?.abort()
      state.controller = undefined
      const turn = state.turn
      setTimeout(() => {
        try {
          appendReadyRecord(session, { turn, items: [], createdAt: 0 })
        } catch (error) {
          // 会话已销毁时同样落到这里：只记一条，不打断新一轮。
          debug('guard/clear-failed', { turn, error: describe(error) })
          report(session, `clear:${describe(error)}`, `清空上一轮建议失败：${describe(error)}`)
        }
      }, 0)
      return
    }

    if (type === 'tool/call') {
      const state = stateOf(session)
      if (state.tools.length >= TOOL_ACTIVITY_LIMIT) {
        // 轨迹只是给模型看「做了什么」，超出的只记数量，不把整轮工具日志搬进请求。
        state.toolsDropped += 1
        return
      }
      state.tools.push({
        callId: typeof data?.callId === 'string' ? data.callId : '',
        name: typeof data?.name === 'string' && data.name !== '' ? data.name : 'tool',
        digest: toolDigest(data?.arguments),
        failed: false,
      })
      return
    }

    if (type === 'tool/result') {
      // 只关心失败：建议模型需要知道哪一步没成，成功的调用名已经足够。
      const failed = data?.message?.isError === true || data?.error !== undefined
      if (!failed) return
      const state = stateOf(session)
      const callId =
        typeof data?.message?.toolCallId === 'string'
          ? data.message.toolCallId
          : typeof data?.message?.source?.callId === 'string'
            ? data.message.source.callId
            : ''
      for (let index = state.tools.length - 1; index >= 0; index -= 1) {
        if (callId === '' || state.tools[index].callId === callId) {
          state.tools[index].failed = true
          break
        }
      }
      return
    }

    if (type === 'user/message') {
      // 只统计真人输入，工具或注入的消息不算。
      if (data?.source?.kind !== 'user') return
      const text = textOf(data.content)
      if (text !== '') stateOf(session).user = text
      return
    }

    if (type === 'assistant/message') {
      const text = textOf(data?.message?.content)
      if (text === '') return
      const state = stateOf(session)
      state.assistant = state.assistant === '' ? text : `${state.assistant}\n\n${text}`
      return
    }

    if (type !== 'turn/end') return

    const reasonKind = data?.reason?.kind
    const state = stateOf(session)
    const turn = Number(data?.turn) || state.turn
    const snapshot = {
      turn,
      kind: reasonKind === 'error' ? 'error' : 'completed',
      error: errorTextOf(data),
      user: state.user,
      assistant: state.assistant,
      activity: activityText(state),
    }
    // 用户主动打断（aborted）不给建议：那是「我刚才想换话题」，不是「下一步做什么」。
    if (reasonKind !== 'completed' && reasonKind !== 'error') {
      debug('skip/reason', { turn, reason: reasonKind })
      return
    }
    // 失败轮至少要有用户请求可谈；没有的多半是一次空重试，建议只会是空话。
    if (snapshot.kind === 'error' && snapshot.user.trim() === '') {
      debug('skip/error-without-request', { turn })
      return
    }
    // 正常完成但没有任何助手输出，说明这一轮什么也没做，建议只会是空话。
    if (snapshot.kind === 'completed' && snapshot.assistant.trim() === '') {
      debug('skip/empty-assistant', { turn })
      return
    }
    if (session.header?.origin === 'subagent') {
      debug('skip/subagent', { turn })
      return
    }
    // append 在发布边界内会被拒绝，所以先让出一拍再做外部调用。
    setTimeout(() => {
      void suggest(session, snapshot)
    }, 0)
  }

  const suggest = async (session, snapshot) => {
    const state = stateOf(session)
    if (state.busy) return
    // 写入面不可用时建议写不进日志、也折叠不出视图，直接跳过，别白烧一次模型调用。
    const missing = missingWriteMethods(session)
    if (missing.length !== 0) {
      debug('skip/no-write-surface', { turn: snapshot.turn, missing })
      return
    }
    if (forcedUnavailable()) {
      debug('skip/forced-unavailable', { turn: snapshot.turn })
      return
    }
    // 请求头事件只在配置变化时写入，长时间未变更时会缺省，因此优先读会话缓存的 header。
    const route = readRoute(session) ?? state.route
    if (route === undefined) {
      debug('skip/no-route', { turn: snapshot.turn })
      return
    }
    // busy 必须在任何 await 之前置位：否则连发两轮时两个建议请求会同时在路上。
    state.busy = true
    // 选型只读宿主内存里的模型目录，不联网；失败会退回本轮模型，不会中断建议。
    const target = await chooseModel(ctx, route, settings, snapshot.turn).catch(() => ({
      provider: route.provider,
      model: route.model,
      source: 'session',
    }))
    // 选型期间可能已经开始下一轮：旧一轮的建议已经过期，别再写回去。
    if (state.turn !== 0 && state.turn !== snapshot.turn) {
      state.busy = false
      debug('skip/stale-turn', { turn: snapshot.turn, current: state.turn })
      return
    }
    debug('suggest/start', {
      turn: snapshot.turn,
      kind: snapshot.kind,
      route,
      target,
      userChars: snapshot.user.length,
      assistantChars: snapshot.assistant.length,
      activityChars: snapshot.activity.length,
      errorChars: snapshot.error.length,
    })

    const controller = new AbortController()
    state.controller = controller
    // 区分「定时器超时」与「turn/start 主动取消」：两者的 finish 都是 aborted，
    // 但前者是上游变慢（值得记一条），后者是正常取消（不该当故障）。
    let timedOut = false
    const timeoutMs = requestTimeoutMs()
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    const startedAt = Date.now()
    const logTimeout = (phase, used, finish) => {
      debug('suggest/timeout', {
        turn: snapshot.turn,
        ms: Date.now() - startedAt,
        timeoutMs,
        phase,
        source: used.source,
        provider: used.provider,
        model: used.model,
        finish: finish ?? 'none',
      })
    }

    /**
     * 派发一次建议请求并收完整条流。
     *
     * prepareCall 解析出的配置必须原样回传，否则宿主以 INVALID_PREPARED_CALL
     * 拒绝派发；推理档在这里按目标模型自己的能力重挑，不沿用本轮强度。
     */
    const requestOnce = async (used) => {
      const prepared = await ctx.llm.prepareCall(
        {
          provider: used.provider,
          model: used.model,
          temperature: 0.5,
          maxTokens: SUGGESTION_MAX_TOKENS,
        },
        controller.signal,
        (controls, model) => {
          const effort = cheapestEffort(model?.reasoning)
          return effort === undefined ? controls : { ...controls, reasoningEffort: effort }
        },
      )
      const stream = prepared.stream({
        ...prepared.config,
        messages: [{ role: 'user', content: [{ type: 'text', text: buildPrompt(snapshot) }] }],
        system: SYSTEM_PROMPT,
        sessionId: session.id,
        signal: controller.signal,
      })
      debug('suggest/controls', {
        turn: snapshot.turn,
        model: used.model,
        source: used.source,
        routeEffort: route.reasoningEffort ?? null,
        reasoningEffort: prepared.config.reasoningEffort ?? null,
        maxTokens: prepared.config.maxTokens ?? null,
      })
      let text = ''
      let finish
      let usage
      for await (const chunk of stream) {
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
        else if (chunk?.type === 'finish') finish = chunk.reason?.kind
        else if (chunk?.type === 'usage') usage = chunk.usage
      }
      return { text, finish, usage }
    }

    let result
    let used = target
    try {
      try {
        result = await requestOnce(target)
      } catch (error) {
        if (timedOut) logTimeout('request', target)
        debug('suggest/failed', { turn: snapshot.turn, model: target.model, source: target.source, error: describe(error) })
        // 本轮模型也会失败：没有更安全的退路，直接放弃这一轮。
        if (target.source === 'session' || timedOut) return
        // 选型不能保证模型一定可用（目录已下线该模型、provider 临时拒绝）。
        // 清掉缓存让下一轮重新探测，这一轮退回本轮模型再试一次。
        modelCache.delete(target.provider)
        debug('suggest/model-fallback', {
          turn: snapshot.turn,
          source: target.source,
          provider: target.provider,
          model: target.model,
          reason: describe(error),
        })
        used = { provider: route.provider, model: route.model, source: 'session' }
        try {
          result = await requestOnce(used)
        } catch (retryError) {
          if (timedOut) logTimeout('request', used)
          debug('suggest/failed', { turn: snapshot.turn, model: used.model, source: used.source, retry: true, error: describe(retryError) })
          return
        }
      }
    } finally {
      clearTimeout(timer)
      state.busy = false
      if (state.controller === controller) state.controller = undefined
    }

    const items = parseSuggestions(result.text)
    const elapsedMs = Date.now() - startedAt
    debug('suggest/parsed', {
      turn: snapshot.turn,
      model: used.model,
      source: used.source,
      chars: result.text.length,
      items: items.length,
      finish: result.finish ?? 'none',
      reasoningTokens: result.usage?.reasoningTokens ?? 0,
      outputTokens: result.usage?.outputTokens ?? 0,
      ms: elapsedMs,
    })
    if (timedOut) logTimeout('stream', used, result.finish)
    if (items.length === 0) {
      // 预算被推理吃光时文本为空、finish 为 max-tokens；留一条能直接定位的
      // 记录，而不是每轮静默不显示建议。
      if (result.finish === 'max-tokens') {
        debug('suggest/truncated', {
          turn: snapshot.turn,
          model: used.model,
          chars: result.text.length,
          reasoningTokens: result.usage?.reasoningTokens ?? 0,
          outputTokens: result.usage?.outputTokens ?? 0,
          ms: elapsedMs,
        })
      }
      return
    }
    try {
      appendReadyRecord(session, { turn: snapshot.turn, items, createdAt: Date.now() })
      debug('suggest/appended', { turn: snapshot.turn, model: used.model, items: items.length })
    } catch (error) {
      debug('suggest/append-failed', { turn: snapshot.turn, error: describe(error) })
      // 会话已销毁或数据不可序列化时静默放弃；同样的原因只告警一次。
      report(session, `append:${describe(error)}`, `第 ${snapshot.turn} 轮建议写入失败：${describe(error)}`)
    }
  }
  ctx.on('session/event', onEvent)
  // projection 注册依赖 effect 清理，这里只保证 effect 被引用以免被裁剪。
  void projection
  void history
}

/** 从会话缓存的请求头里读出模型路由。 */
function readRoute(session) {
  try {
    const config = session.requestHeader?.()?.config
    if (typeof config?.provider !== 'string' || typeof config?.model !== 'string') return undefined
    return {
      provider: config.provider,
      model: config.model,
      ...(typeof config.reasoningEffort === 'string' ? { reasoningEffort: config.reasoningEffort } : {}),
    }
  } catch {
    // 会话未建立请求头时退回事件累积的路由。
    return undefined
  }
}

/** 把内容块数组拼接成纯文本。 */
function textOf(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    }
  }
  return parts.join('\n\n').trim()
}

/**
 * 一条历史候选：只收真人能再次发送的整句文本。
 *
 * 纯命令（`/compact`、`/goal` 不带参数）回填到输入框没有意义：下一次回车会被
 * 当成待发送指令，而不是「继续把这句话说完」。带参数的（`/goal 改一下`）照常收录。
 */
function historyTextOf(content) {
  const text = textOf(content)
  if (text === '') return ''
  if (/^\/[^\s/]+$/.test(text)) return ''
  return text
}

/** 历史视图：texts 引用不变就复用对象，避免每次事件都把整份历史推给 Client。 */
let historyViewSource
let historyView
function historyViewOf(state) {
  const texts = Array.isArray(state?.texts) ? state.texts : NO_TEXTS
  if (historyViewSource === texts) return historyView
  historyViewSource = texts
  historyView = { texts }
  return historyView
}

/**
 * 把一条新文本折进历史：置顶、去重（保留最近一次）、限量。
 *
 * 返回原数组表示没有变化——投影契约要求不关心的事件返回同一引用。
 */
function pushHistory(texts, text) {
  if (texts[0] === text) return texts
  const next = [text]
  let chars = text.length
  for (const older of texts) {
    if (next.length >= HISTORY_LIMIT) break
    if (older === text) continue
    if (chars + older.length > HISTORY_TOTAL_CHARS) break
    next.push(older)
    chars += older.length
  }
  // 重发一条旧内容时 next 一定以 text 开头；这里兜住「重建后完全一样」的边界。
  if (next.length === texts.length && next.every((entry, index) => entry === texts[index])) return texts
  return next
}

/**
 * 解析 `suggestionModel` 配置。
 *
 * - 缺省 / `auto` → 在本轮 provider 内自动挑一个轻模型（默认行为）；
 * - `session` → 沿用本轮模型，只把推理档压到最低（1.1.2 的行为）；
 * - `provider/model` → 固定到指定模型，跨 provider 也允许（显式配置优先）；
 * - `model` → 固定模型，provider 沿用本轮。
 */
function parseModelChoice(config) {
  const raw = typeof config?.suggestionModel === 'string' ? config.suggestionModel.trim() : ''
  if (raw === '' || raw === AUTO_MODEL) return { mode: 'auto' }
  if (raw === SESSION_MODEL) return { mode: 'session' }
  const slash = raw.indexOf('/')
  if (slash > 0 && slash < raw.length - 1) {
    return { mode: 'fixed', provider: raw.slice(0, slash), model: raw.slice(slash + 1).trim() }
  }
  return { mode: 'fixed', model: raw }
}

/** 读取某 provider 当前可服务的模型清单，10 分钟内复用缓存。 */
async function listedModels(ctx, provider) {
  const cached = modelCache.get(provider)
  const now = Date.now()
  if (cached !== undefined && now - cached.at < MODEL_CACHE_TTL_MS) return cached.models
  // 宿主早期版本没有 listModels；抛出后由 chooseModel 统一降级。
  if (typeof ctx.llm?.listModels !== 'function') throw new Error('llm.listModels unavailable')
  const models = await ctx.llm.listModels(provider)
  if (!Array.isArray(models)) throw new Error('llm.listModels returned non-array')
  modelCache.set(provider, { at: now, models })
  return models
}

/** 轻量档排名：命中前缀越靠前越小；都不命中返回 HINTS.length（表示「不是轻模型」）。 */
function cheapRank(model) {
  const id = typeof model?.id === 'string' ? model.id.toLowerCase() : ''
  if (id === '') return CHEAP_MODEL_HINTS.length + 1
  const hit = CHEAP_MODEL_HINTS.findIndex((hint) => id.includes(hint))
  return hit === -1 ? CHEAP_MODEL_HINTS.length : hit
}

/**
 * 从模型清单里挑一个适合出建议的轻模型。
 *
 * 只接受支持文本输入的模型；只在小模型里选——如果整个目录都没有轻量档，
 * 换模型没有收益，返回 undefined 让调用方沿用本轮模型（行为可预期）。
 * 选中项不可能是本轮已经在用的模型。
 */
function pickCheapModel(models, currentModel) {
  const pool = models.filter((model) => {
    if (typeof model?.id !== 'string' || model.id === '' || model.id === currentModel) return false
    if (!Array.isArray(model.inputModalities) || model.inputModalities.length === 0) return true
    return model.inputModalities.includes('text')
  })
  const ranked = pool.filter((model) => cheapRank(model) < CHEAP_MODEL_HINTS.length)
  if (ranked.length === 0) return undefined
  ranked.sort((a, b) => cheapRank(a) - cheapRank(b) || a.id.length - b.id.length || (a.id < b.id ? -1 : 1))
  return ranked[0].id
}

/**
 * 决定这一轮用哪个模型，永不抛错。
 *
 * 任何一步出问题（没有 listModels、目录为空、目录里没有轻模型）都退回本轮
 * 模型 + 最低推理档，也就是 1.1.2 的行为——最坏情况不劣于今天，不会因为
 * 换模型把建议功能整个弄没。
 */
async function chooseModel(ctx, route, config, turn) {
  const sessionChoice = { provider: route.provider, model: route.model, source: 'session' }
  const choice = parseModelChoice(config)
  if (choice.mode === 'session') return sessionChoice
  if (choice.mode === 'fixed') {
    // 显式配置优先：即使跨 provider 也照用，失败由调用方降级回本轮模型。
    return { provider: choice.provider ?? route.provider, model: choice.model, source: 'config' }
  }
  // 本轮已经在用轻模型：换它没有收益，还会平白多一次目录枚举。
  if (cheapRank({ id: route.model }) < CHEAP_MODEL_HINTS.length) {
    debug('suggest/model-kept', { turn, provider: route.provider, model: route.model, reason: 'already-cheap' })
    return sessionChoice
  }
  try {
    const models = await listedModels(ctx, route.provider)
    const picked = pickCheapModel(models, route.model)
    if (picked === undefined) {
      debug('suggest/model-kept', { turn, provider: route.provider, model: route.model, pool: models.length })
      return sessionChoice
    }
    return { provider: route.provider, model: picked, source: 'auto' }
  } catch (error) {
    debug('suggest/model-kept', { turn, provider: route.provider, model: route.model, reason: describe(error) })
    return sessionChoice
  }
}

/**
 * 从模型声明的推理档里挑最省的一档。
 *
 * 生成建议只是照抄三条短指令，推理没有收益，反而会吃掉输出预算：V4-Pro 在
 * high 档会把整个预算花在 reasoning 上，可见文本为 0，建议条就再也不出现。
 * 各 adapter 都按「由弱到强」声明档位，因此优先取 off；没有 off 时取第一档。
 * 模型没有推理能力（`reasoning` 缺省）时返回 undefined，表示不要传推理档，
 * 否则宿主会以 UNSUPPORTED_REASONING_EFFORT 拒绝整个请求。
 */
function cheapestEffort(reasoning) {
  if (reasoning === null || typeof reasoning !== 'object' || !Array.isArray(reasoning.efforts)) return undefined
  for (const effort of reasoning.efforts) {
    if (effort?.id === 'off') return 'off'
  }
  const first = reasoning.efforts[0]?.id
  return typeof first === 'string' ? first : undefined
}

/**
 * 构造给模型的提示词：用户请求 + 本轮工具轨迹 + 失败原因 + 助手回答摘要。
 *
 * 轨迹是这一轮真正做过的事（调了哪些工具、有没有失败）。没有它，模型只能从
 * 答复文本里猜下一步，容易建议已经做完的事；有了它才能提出「不重复上一步、
 * 接着往下走」的建议。
 */
function buildPrompt(snapshot) {
  const parts = ['<user_request>', clip(snapshot.user, USER_EXCERPT_CHARS), '</user_request>', '']
  if (snapshot.activity !== '') parts.push('<turn_activity>', snapshot.activity, '</turn_activity>', '')
  if (snapshot.error !== '') parts.push('<turn_error>', snapshot.error, '</turn_error>', '')
  const answer = clip(snapshot.assistant, ASSISTANT_EXCERPT_CHARS)
  parts.push(
    '<assistant_answer>',
    answer === '' ? '(the turn ended before any answer text)' : answer,
    '</assistant_answer>',
  )
  return parts.join('\n')
}

/** 工具参数里最能说明「这一步在做什么」的键；一个都没有时退回最短的字符串值。 */
const TOOL_ARGUMENT_KEYS = ['file_path', 'path', 'pattern', 'query', 'command', 'cmd', 'url', 'goal', 'task', 'description']

/** 把一次工具调用的参数压成一句短摘要；解析不了就留空，只保留工具名。 */
function toolDigest(argumentsText) {
  if (typeof argumentsText !== 'string' || argumentsText === '') return ''
  let parsed
  try {
    parsed = JSON.parse(argumentsText)
  } catch {
    return ''
  }
  if (parsed === null || typeof parsed !== 'object') return ''
  const squash = (value) => clip(value.replace(/\s+/g, ' '), TOOL_DIGEST_CHARS)
  for (const key of TOOL_ARGUMENT_KEYS) {
    const value = parsed[key]
    if (typeof value === 'string' && value.trim() !== '') return squash(value)
  }
  let shortest = ''
  for (const value of Object.values(parsed)) {
    if (typeof value !== 'string' || value.trim() === '') continue
    if (shortest === '' || value.length < shortest.length) shortest = value
  }
  return shortest === '' ? '' : squash(shortest)
}

/** 把本轮记下的工具调用拼成一段紧凑的轨迹文本。 */
function activityText(state) {
  if (state.tools.length === 0) return ''
  const lines = state.tools.map((entry) => {
    const digest = entry.digest === '' ? '' : `: ${entry.digest}`
    return `${entry.name}${digest}${entry.failed ? ' (failed)' : ''}`
  })
  if (state.toolsDropped > 0) lines.push(`(+${state.toolsDropped} more calls)`)
  return clip(lines.join('\n'), ACTIVITY_EXCERPT_CHARS)
}

/** 失败轮的错误文案：只取一行，别把整段堆栈塞进提示词。 */
function errorTextOf(data) {
  const message = data?.reason?.error?.message
  return typeof message === 'string' && message.trim() !== '' ? clip(message.trim(), 400) : ''
}

/** 解析模型输出，容忍代码围栏、前后缀文本与非法结构。 */
function parseSuggestions(raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') return []

  const candidates = []
  const candidatesFrom = (parsed) => {
    if (Array.isArray(parsed)) candidates.push(...parsed)
    else if (parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.suggestions)) {
      candidates.push(...parsed.suggestions)
    }
  }
  const objectStart = text.indexOf('{')
  const objectEnd = text.lastIndexOf('}')
  if (objectStart !== -1 && objectEnd > objectStart) {
    try {
      candidatesFrom(JSON.parse(text.slice(objectStart, objectEnd + 1)))
    } catch {
      // 继续尝试数组形态。
    }
  }
  if (candidates.length === 0) {
    const arrayStart = text.indexOf('[')
    const arrayEnd = text.lastIndexOf(']')
    if (arrayStart !== -1 && arrayEnd > arrayStart) {
      try {
        candidatesFrom(JSON.parse(text.slice(arrayStart, arrayEnd + 1)))
      } catch {
        // 模型没按约定输出，放弃本轮建议。
      }
    }
  }

  // 先按模型给出的顺序收集候选：单条与合并建议分开记，合并建议带着它要合并的
  // 单条下标（origin 是它在原始数组里的位置，即使中间有非法候选也不会错位）。
  const parsed = []
  for (let origin = 0; origin < candidates.length && parsed.length < MAX_SUGGESTIONS * 2; origin += 1) {
    const candidate = candidates[origin]
    if (candidate === null || typeof candidate !== 'object') continue
    // 建议只保留一段文本：显示的就是发送的，避免卡片文案与实际发送内容不一致。
    const raw = typeof candidate.prompt === 'string' ? candidate.prompt : candidate.label
    const prompt = typeof raw === 'string' ? raw.trim() : ''
    if (prompt === '') continue
    const combines = Array.isArray(candidate.combines) ? candidate.combines.filter((value) => Number.isInteger(value)) : []
    parsed.push({ prompt: clip(prompt, MAX_PROMPT_CHARS), combines, origin })
  }
  if (parsed.length === 0) return []

  const plain = parsed.filter((item) => item.combines.length === 0)
  const combined = parsed.filter((item) => item.combines.length > 0)
  // 单条保底：只要模型给了合并建议，也先留下三条单条，合并最多再占两席。
  const keptPlain = plain.slice(0, combined.length > 0 ? MAX_PLAIN_SUGGESTIONS : MAX_SUGGESTIONS)
  const promptOfOrigin = new Map(keptPlain.map((item) => [item.origin, item.prompt]))

  const plainItems = keptPlain.map((item) => ({ prompt: item.prompt }))
  if (combined.length === 0) return plainItems

  // 合并建议排在最前面：它代表「一次做完」，是最该被看见、被点中的一颗。
  const taken = new Set(plainItems.map((item) => item.prompt))
  const merged = []
  // 合并建议必须是「至少两条、全部指向已在卡片里的单条」的真合并：
  // 下标越界、只合一条、把合并建议再合并一次，一律整条丢弃，宁可少给。
  for (const item of combined) {
    if (merged.length >= MAX_COMBINED_SUGGESTIONS) break
    if (item.combines.length < 2) continue
    if (new Set(item.combines).size !== item.combines.length) continue
    const parents = []
    let resolvable = true
    for (const origin of item.combines) {
      const prompt = promptOfOrigin.get(origin)
      if (prompt === undefined) {
        resolvable = false
        break
      }
      parents.push(prompt)
    }
    if (!resolvable) continue
    if (parents.includes(item.prompt)) continue
    if (taken.has(item.prompt)) continue
    taken.add(item.prompt)
    merged.push({ prompt: item.prompt })
  }
  if (merged.length === 0) return plainItems
  return [...merged, ...plainItems].slice(0, MAX_SUGGESTIONS)
}

/** 超长时在最近的标点处收短，不添加省略号（界面上要求完整可读）。 */
function clip(text, limit) {
  const value = typeof text === 'string' ? text.trim() : ''
  if (value.length <= limit) return value
  const head = value.slice(0, limit)
  const boundaries = ['\u3002', '\uff1b', '\uff0c', '\u3001', '. ', '; ', ', ', ' ']
  let cut = -1
  for (const mark of boundaries) {
    const index = head.lastIndexOf(mark)
    if (index > cut) cut = index
  }
  const kept = cut > limit * 0.5 ? head.slice(0, cut) : head
  return kept.trimEnd()
}