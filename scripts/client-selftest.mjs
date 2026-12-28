// 用迷你 React 跑真实组件，验证「点 ↑ → 发送 → 回填草稿/附件」的整条链路：
// 有草稿、宿主忙、草稿没落地、空草稿、草稿等于建议、附件等宿主可写再挂回。
import assert from 'node:assert/strict'

const storage = new Map()
globalThis.window = {
  localStorage: {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
  },
  addEventListener() {},
  removeEventListener() {},
  requestAnimationFrame: (fn) => setTimeout(fn, 0),
  // 没有选中文本：方向键翻历史的前提。
  getSelection: () => ({ isCollapsed: true, rangeCount: 0 }),
}
/** document 级监听的落点：组件把 keydown 挂在 document 上，这里记下来手动派发。 */
const docListeners = new Map()
globalThis.document = {
  hidden: false,
  body: {},
  addEventListener(type, fn) {
    if (!docListeners.has(type)) docListeners.set(type, new Set())
    docListeners.get(type).add(fn)
  },
  removeEventListener(type, fn) {
    docListeners.get(type)?.delete(fn)
  },
}
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
globalThis.cancelAnimationFrame = () => {}

// ---- 迷你 React ----
let hooks = []
let cursor = 0
let queued = []
const cleanups = new Map()
let scheduled = false
let tree = null

const sameDeps = (a, b) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))

const React = {
  createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
  useState(init) {
    const i = cursor++
    if (!(i in hooks)) hooks[i] = { value: typeof init === 'function' ? init() : init }
    const set = (next) => {
      const v = typeof next === 'function' ? next(hooks[i].value) : next
      if (Object.is(v, hooks[i].value)) return
      hooks[i].value = v
      scheduled = true
    }
    return [hooks[i].value, set]
  },
  useRef(init) {
    const i = cursor++
    if (!(i in hooks)) hooks[i] = { current: init }
    return hooks[i]
  },
  useCallback(fn, deps) {
    const i = cursor++
    const prev = hooks[i]
    if (prev !== undefined && sameDeps(prev.deps, deps)) return prev.fn
    hooks[i] = { fn, deps }
    return fn
  },
  useEffect(fn, deps) {
    const i = cursor++
    const prev = hooks[i]
    const changed = prev === undefined || !sameDeps(prev.deps, deps)
    hooks[i] = { deps }
    if (changed) queued.push({ index: i, fn })
  },
}

// ---- 加载插件客户端 ----
let mod = null
window.__ModuleLoader__ = {
  load: ({ factory }) => {
    mod = factory((name) => {
      if (name === 'react') return React
      throw new Error(`unexpected require: ${name}`)
    })
  },
}
await import(new URL('../client.js', import.meta.url).href + '?' + Date.now())
assert.ok(mod !== null, 'module loaded')

let Component = null
mod.apply({
  effect: (fn) => fn(),
  locale: { register: () => () => {} },
  slots: {
    inject: (_name, fn) => fn(),
    register: (_meta, Comp) => {
      Component = Comp
      return () => {}
    },
  },
})
assert.ok(typeof Component === 'function', 'component registered')

function renderOnce() {
  cursor = 0
  queued = []
  tree = Component(props)
  for (const { index, fn } of queued) {
    const cleanup = cleanups.get(index)
    if (typeof cleanup === 'function') cleanup()
    const next = fn()
    cleanups.set(index, typeof next === 'function' ? next : undefined)
  }
}
function flush() {
  let guard = 0
  while (scheduled && guard++ < 50) {
    scheduled = false
    renderOnce()
  }
}

// ---- 假宿主 ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function makeHost({ doc, attachments = [], phase = 'plain', occurrences = [] }) {
  const calls = []
  const state = { doc, attachmentIds: attachments, phase, occurrences, draft: doc.text }
  const host = {
    calls,
    state,
    inputActions: {
      persistDraft() {
        calls.push(['persistDraft'])
        window.localStorage.setItem('dsh.conversation.s1', JSON.stringify({ draft: state.doc }))
      },
      setDraft(value) {
        calls.push(['setDraft', value])
        state.doc = typeof value === 'string' ? { text: value, references: [] } : value
        state.draft = state.doc.text
        window.localStorage.setItem('dsh.conversation.s1', JSON.stringify({ draft: state.doc }))
        scheduled = true
        queueMicrotask(flush)
      },
      removeAttachment(id) {
        calls.push(['removeAttachment', id])
        state.attachmentIds = state.attachmentIds.filter((x) => x !== id)
        scheduled = true
        queueMicrotask(flush)
        return true
      },
      addAttachments(ids) {
        calls.push(['addAttachments', ids])
        state.attachmentIds = [...state.attachmentIds, ...ids]
        scheduled = true
        queueMicrotask(flush)
        return true
      },
      submit() {
        calls.push(['submit'])
      },
    },
  }
  return host
}

let props = null
function mount(host, projection, history, questions) {
  props = {
    sessionId: 's1',
    t: (key) => key,
    inputActions: host.inputActions,
    useInput: (sel) => sel(host.state),
    useSession: (sel) => sel({ running: false }),
    useProjection: (key) =>
      key === 'followUpPrompts'
        ? projection
        : key === 'promptHistory'
          ? history
          : key === 'userQuestions'
            ? questions
            : undefined,
  }
  hooks = []
  // 重挂载前先跑上一轮的清理：document 监听不清掉，派发时会同时命中旧闭包。
  for (const cleanup of cleanups.values()) {
    if (typeof cleanup === 'function') cleanup()
  }
  cleanups.clear()
  scheduled = false
  renderOnce()
  flush()
}

function findByClass(node, cls) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByClass(child, cls)
      if (hit !== null) return hit
    }
    return null
  }
  if (node === null || typeof node !== 'object') return null
  const children = node.props?.children
  if (node.props?.className === cls) return node
  if (Array.isArray(children)) {
    for (const child of children) {
      const hit = findByClass(child, cls)
      if (hit !== null) return hit
    }
  }
  return null
}

function findAllByClass(node, cls) {
  const hits = []
  const walk = (current) => {
    if (Array.isArray(current)) {
      for (const child of current) walk(child)
      return
    }
    if (current === null || typeof current !== 'object') return
    if (current.props?.className === cls) hits.push(current)
    const children = current.props?.children
    if (Array.isArray(children)) for (const child of children) walk(child)
  }
  walk(node)
  return hits
}

const projection = { turn: 7, items: [{ prompt: '建议文案' }] }
const log = (name) => console.log(`\n=== ${name}`)

// A. 有草稿 + 有附件：发送后文本结构原样回填、附件挂回
log('A 有草稿 + 附件')
{
  const snapshot = {
    text: '我的草稿',
    references: [{ offset: 3, length: 2, label: '@foo.ts', source: 'file', ref: 'f1', clipboardText: '@foo.ts' }],
  }
  const host = makeHost({ doc: snapshot, attachments: ['a1'] })
  mount(host, projection)
  host.calls.length = 0
  findByClass(tree, 'nsx-send').props.onClick()
  flush()
  assert.deepEqual(host.calls[0], ['persistDraft'])
  assert.deepEqual(host.calls[1], ['removeAttachment', 'a1'])
  assert.deepEqual(host.calls[2], ['setDraft', '建议文案'])
  host.state.doc = { text: '建议文案', references: [] }
  host.state.draft = '建议文案'
  scheduled = true
  flush()
  await sleep(50)
  assert.ok(host.calls.some(([n]) => n === 'submit'), 'accepted: submit called')
  // 宿主接受后清空编辑器
  host.state.doc = { text: '', references: [] }
  host.state.draft = ''
  scheduled = true
  flush()
  const restored = host.calls.filter(([n]) => n === 'setDraft').at(-1)
  assert.deepEqual(restored[1], snapshot, 'structured draft restored as-is')
  assert.deepEqual(host.calls.filter(([n]) => n === 'addAttachments').at(-1), ['addAttachments', ['a1']])
  console.log('ok: 快照原样回填 + 附件挂回')
}

// B. 宿主忙（phase 非 plain）：只回填，不发送
log('B 宿主忙')
{
  const snapshot = { text: '别丢我', references: [] }
  const host = makeHost({ doc: snapshot, phase: 'submitting' })
  mount(host, projection)
  host.calls.length = 0
  findByClass(tree, 'nsx-send').props.onClick()
  flush()
  await sleep(700)
  flush()
  assert.ok(!host.calls.some(([n]) => n === 'submit'), 'busy: no submit')
  const last = host.calls.filter(([n]) => n === 'setDraft').at(-1)
  assert.deepEqual(last[1], snapshot, 'busy: draft restored instead of leaving suggestion')
  console.log('ok: 忙时不发送，草稿被还原')
}

// C. 草稿没落到编辑器：超时后不发，且还原
log('C 草稿未落地')
{
  const snapshot = { text: '原文', references: [] }
  const host = makeHost({ doc: snapshot })
  host.inputActions.setDraft = ((orig) => (value) => {
    host.calls.push(['setDraft-noop', value])
    // 模拟宿主忽略了写入：draft 不变
  })(null)
  mount(host, projection)
  host.calls.length = 0
  findByClass(tree, 'nsx-send').props.onClick()
  flush()
  await sleep(700)
  flush()
  assert.ok(!host.calls.some(([n]) => n === 'submit'), 'not landed: no submit')
  console.log('ok: 未落地时不发送')
}

// D. 空草稿：照发，回填也是空的
log('D 空草稿')
{
  const host = makeHost({ doc: { text: '', references: [] } })
  mount(host, projection)
  host.calls.length = 0
  findByClass(tree, 'nsx-send').props.onClick()
  flush()
  host.state.doc = { text: '建议文案', references: [] }
  host.state.draft = '建议文案'
  scheduled = true
  flush()
  await sleep(50)
  assert.ok(host.calls.some(([n]) => n === 'submit'), 'empty draft: submit called')
  host.state.doc = { text: '', references: [] }
  host.state.draft = ''
  scheduled = true
  flush()
  const last = host.calls.filter(([n]) => n === 'setDraft').at(-1)
  assert.equal(last[1].text, '', 'empty draft restored as empty')
  console.log('ok: 空草稿照发并回到空')
}

// E. 草稿正好等于这条建议：内容已就位，直接发
log('E 草稿等于建议')
{
  const host = makeHost({ doc: { text: '建议文案', references: [] } })
  mount(host, projection)
  host.calls.length = 0
  findByClass(tree, 'nsx-send').props.onClick()
  flush()
  await sleep(50)
  assert.ok(host.calls.some(([n]) => n === 'submit'), 'identical draft: still submits')
  console.log('ok: 内容已就位时照常发送')
}

// F. 发送期间摘下的附件：等宿主回到 plain 再挂回
log('F 附件等宿主可写再挂回')
{
  const snapshot = { text: '带附件的草稿', references: [] }
  const host = makeHost({ doc: snapshot, phase: 'plain', attachments: ['a1', 'a2'] })
  mount(host, projection)
  host.calls.length = 0
  findByClass(tree, 'nsx-send').props.onClick()
  flush()
  host.state.doc = { text: '建议文案', references: [] }
  host.state.draft = '建议文案'
  scheduled = true
  flush()
  await sleep(50)
  host.state.phase = 'sending'
  host.state.doc = { text: '', references: [] }
  host.state.draft = ''
  scheduled = true
  flush()
  assert.ok(!host.calls.some(([n]) => n === 'addAttachments'), 'sending phase: deferred')
  host.state.phase = 'plain'
  scheduled = true
  flush()
  const add = host.calls.filter(([n]) => n === 'addAttachments').at(-1)
  assert.deepEqual(add, ['addAttachments', ['a1', 'a2']], 'attachments restored once host is writable')
  console.log('ok: 附件在可写阶段挂回')
}

// G. ↑/↓ 翻找已发送文本
log('G 历史翻找')
{
  /** 输入框 DOM 桩：textContent 决定“空不空”，closest 认得 composer 选择器。 */
  function composerStub(text = '', phase = 'plain') {
    const node = {
      textContent: text,
      dataset: { phase },
      closest(selector) {
        return selector === '[data-composer-input]' ? node : null
      },
    }
    return node
  }
  function keyEvent(key, target, extra = {}) {
    return {
      key,
      target,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 0,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      preventDefault() {
        this.defaultPrevented = true
      },
      ...extra,
    }
  }
  const press = (key, target, extra) => {
    const event = keyEvent(key, target, extra)
    for (const fn of docListeners.get('keydown') ?? []) fn(event)
    return event
  }
  const lastDraft = (host) => {
    const call = host.calls.filter(([n]) => n === 'setDraft').at(-1)
    return call === undefined ? undefined : call[1]
  }

  const history = { texts: ['最近一条', '上一条'] }
  const quiet = { turn: 0, items: [], createdAt: 0, unavailable: null }
  const host = makeHost({ doc: { text: '', references: [] } })
  const composer = composerStub('')
  mount(host, quiet, history)
  host.calls.length = 0

  let event = press('ArrowUp', composer)
  assert.equal(lastDraft(host), '最近一条', 'empty draft + up recalls the newest')
  assert.ok(event.defaultPrevented, 'up is consumed so the caret does not also move')

  press('ArrowUp', composer)
  assert.equal(lastDraft(host), '上一条', 'second up goes one step older')
  press('ArrowUp', composer)
  assert.equal(lastDraft(host), '上一条', 'oldest entry stays put, no wrap-around')
  assert.equal(host.calls.filter(([n]) => n === 'setDraft').length, 3, 'bounds: recalled in place')

  press('ArrowDown', composer)
  assert.equal(lastDraft(host), '最近一条', 'down goes back towards the newest')
  const exit = press('ArrowDown', composer)
  assert.equal(lastDraft(host), '', 'down past the newest clears the input')
  assert.ok(exit.defaultPrevented, 'the exiting down is still consumed')

  composer.textContent = ''
  host.calls.length = 0
  press('ArrowDown', composer)
  assert.equal(host.calls.filter(([n]) => n === 'setDraft').length, 0, 'down on empty input does nothing')

  // 有内容时不进入历史，也不拦原生光标移动。
  composer.textContent = '正在写的内容'
  event = press('ArrowUp', composer)
  assert.equal(event.defaultPrevented, false, 'non-empty draft keeps the native caret move')
  assert.equal(host.calls.filter(([n]) => n === 'setDraft').length, 0)

  // 编辑动作退出历史模式：下一次 ↑ 从最新一条重新开始。
  composer.textContent = ''
  press('ArrowUp', composer)
  assert.equal(lastDraft(host), '最近一条')
  press('a', composer)
  composer.textContent = 'a'
  const afterEdit = press('ArrowUp', composer)
  assert.equal(afterEdit.defaultPrevented, false, 'after editing, up is not consumed anymore')

  // 菜单展开时 keymap 已消费事件。
  composer.textContent = ''
  host.calls.length = 0
  event = press('ArrowUp', composer, { defaultPrevented: true })
  assert.equal(event.defaultPrevented, true)
  assert.equal(host.calls.filter(([n]) => n === 'setDraft').length, 0, 'menu-consumed arrow is left alone')

  // 修饰键、组合输入、选中文本都不翻历史。
  host.calls.length = 0
  press('ArrowUp', composer, { shiftKey: true })
  press('ArrowUp', composer, { isComposing: true })
  press('ArrowUp', { closest: () => null })
  const previousSelection = globalThis.window.getSelection
  globalThis.window.getSelection = () => ({ isCollapsed: false, rangeCount: 1 })
  press('ArrowUp', composer)
  globalThis.window.getSelection = previousSelection
  assert.equal(host.calls.filter(([n]) => n === 'setDraft').length, 0, 'guards hold')

  // 建议条不可用/隐藏时历史照常可用：监听不依赖 dock 是否渲染。
  const hiddenHost = makeHost({ doc: { text: '', references: [] } })
  mount(hiddenHost, { turn: 0, items: [], createdAt: 0, unavailable: { reason: 'x' } }, history)
  hiddenHost.calls.length = 0
  const hiddenComposer = composerStub('')
  press('ArrowUp', hiddenComposer)
  assert.equal(lastDraft(hiddenHost), '最近一条', 'history works while the suggestion bar is unavailable')

  // 空历史时什么都不做。
  const emptyHost = makeHost({ doc: { text: '', references: [] } })
  mount(emptyHost, quiet, { texts: [] })
  emptyHost.calls.length = 0
  press('ArrowUp', composerStub(''))
  assert.equal(emptyHost.calls.filter(([n]) => n === 'setDraft').length, 0, 'no history: no interception')

  console.log('ok: ↑/↓ 翻找、边界与守卫')
}

// H. 单击追加、再次单击移除、逗号拼接、手动编辑后不再移除
log('H 单击追加与取消')
{
  const multi = {
    turn: 7,
    items: [{ prompt: '写测试' }, { prompt: '补文档' }, { prompt: '跑一遍' }],
  }
  const host = makeHost({ doc: { text: '', references: [] } })
  mount(host, multi)
  const labels = () => findAllByClass(tree, 'nsx-label')
  const cardAt = (index) => findAllByClass(tree, 'nsx-card')[index]
  const pick = async (index) => {
    labels()[index].props.onClick()
    await sleep(300)
    flush()
  }

  await pick(0)
  assert.equal(host.state.draft, '写测试', 'first pick appends to the empty draft')
  assert.equal(cardAt(0).props['data-picked'], 'true', 'picked card is highlighted')

  await pick(1)
  assert.equal(host.state.draft, '写测试，补文档', 'second pick appends with a full-width comma')
  await pick(2)
  assert.equal(host.state.draft, '写测试，补文档，跑一遍', 'third pick keeps the sentence going')

  await pick(1)
  assert.equal(host.state.draft, '写测试，跑一遍', 'clicking a picked card removes its text and one separator')
  assert.equal(cardAt(1).props['data-picked'], undefined, 'removed card loses the highlight')

  await pick(0)
  assert.equal(host.state.draft, '跑一遍', 'removing the first chunk strips the leading comma')
  assert.equal(cardAt(2).props['data-picked'], 'true', 'the remaining chunk stays highlighted')

  await pick(0)
  assert.equal(host.state.draft, '跑一遍，写测试', 'removed card can be appended again')

  // 手动改掉这一段：卡片自动取消高亮，点击也不会删改后的内容。
  host.state.doc = { text: '跑一遍，写测试改', references: [] }
  host.state.draft = '跑一遍，写测试改'
  scheduled = true
  flush()
  assert.equal(cardAt(0).props['data-picked'], undefined, 'manually edited chunk is no longer picked')
  assert.equal(cardAt(2).props['data-picked'], 'true', 'untouched chunk keeps its highlight')

  await pick(0)
  assert.equal(host.state.draft, '跑一遍，写测试改，写测试', 'clicking an unpicked card appends instead of deleting')

  // 英文文案用半角逗号 + 空格，移除首条时也不留下前导逗号。
  const english = { turn: 8, items: [{ prompt: 'Add tests' }, { prompt: 'Update docs' }] }
  const englishHost = makeHost({ doc: { text: '', references: [] } })
  mount(englishHost, english)
  await pick(0)
  await pick(1)
  assert.equal(englishHost.state.draft, 'Add tests, Update docs', 'English picks join with a comma and a space')
  await pick(0)
  assert.equal(englishHost.state.draft, 'Update docs', 'removing the first English pick strips the leading separator')
  console.log('ok: 追加、撤销、逗号清理与手动编辑保护')
}

// I. 正在问用户：建议条让位给问题卡
log('I 正在问用户')
{
  const host = makeHost({ doc: { text: '', references: [] } })
  mount(host, projection, undefined, {
    active: [{ callId: 'q1', questions: [{ id: 'q1', question: '选哪个？' }], state: 'open' }],
    settled: [],
  })
  assert.equal(tree, null, 'suggestion bar hidden while a question is open')

  // 问题已答完：建议照常出现。
  const answered = makeHost({ doc: { text: '', references: [] } })
  mount(answered, projection, undefined, { active: [], settled: [{ callId: 'q1', answers: [] }] })
  assert.ok(findByClass(tree, 'nsx-card') !== null, 'suggestions come back after the question settles')
  console.log('ok: 问用户时隐藏、答完后恢复')
}


// J. 优化：引用 chip 换成占位符送出，回来后按新位置挂回，并且可还原
log('J 优化草稿')
{
  const reference = { offset: 7, length: 7, label: '@foo.ts', source: 'file', ref: 'f1', clipboardText: '@foo.ts' }
  const host = makeHost({
    doc: { text: '把这段写清楚 @foo.ts', references: [reference] },
    occurrences: [{ occurrenceId: 'o1', ...reference }],
  })
  const requests = []
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init })
    return { status: 200, json: async () => ({ ok: true, text: '请把这段说明写清楚，参考 ⟦1⟧。' }) }
  }
  mount(host, projection)
  assert.equal(findByClass(tree, 'nsx-opt-btn').props['data-running'], undefined, 'idle: plain button')
  findByClass(tree, 'nsx-opt-btn').props.onClick()
  await sleep(20)
  flush()

  const sent = JSON.parse(requests[0].init.body)
  assert.equal(sent.text, '把这段写清楚 ⟦1⟧', 'chip becomes its marker before leaving the page')
  assert.equal(sent.mode, 'clear', 'default mode is the light one')
  assert.equal(sent.sessionId, 's1', 'request carries the session so the host can pick the route')

  const written = host.calls.filter(([name]) => name === 'setDraft').at(-1)
  assert.deepEqual(
    written[1],
    { text: '请把这段说明写清楚，参考 @foo.ts。', references: [{ ...reference, offset: 13 }] },
    'marker comes back as a chip at its new offset',
  )
  assert.equal(findByClass(tree, 'nsx-opt-status').props.children[0].props.children[0], 'Optimized')

  // 还原：把优化前的结构快照原样放回去。
  findByClass(tree, 'nsx-opt-undo').props.onClick()
  flush()
  assert.deepEqual(
    host.calls.filter(([name]) => name === 'setDraft').at(-1)[1],
    host.state.doc,
    'undo restores the pre-optimize draft',
  )

  // 幅度切到「结构」：写进 localStorage，下次打开还是这一档。
  const modeButton = (label) =>
    findAllByClass(tree, 'nsx-opt-mode-btn').find((node) => [].concat(node.props.children)[0] === label)
  modeButton('Structure').props.onClick()
  flush()
  assert.equal(storage.get('dsh.follow-up-prompts.optimizeMode'), 'structure')
  assert.equal(modeButton('Structure').props['data-active'], 'true', 'active mode is marked')
  assert.equal(modeButton('Clearer').props['data-active'], undefined, 'the other mode is not')
  console.log('ok: 占位符回填引用、还原、幅度切换持久化')
}

// K. 优化失败：只提示，不动草稿；没有接口时整条隐藏
log('K 优化失败')
{
  const host = makeHost({ doc: { text: '改我', references: [] } })
  globalThis.fetch = async () => ({ status: 200, json: async () => ({ ok: false, reason: 'too-long' }) })
  mount(host, projection)
  findByClass(tree, 'nsx-opt-btn').props.onClick()
  await sleep(20)
  flush()
  assert.ok(!host.calls.some(([name]) => name === 'setDraft'), 'failure leaves the draft untouched')
  const notice = findByClass(tree, 'nsx-opt-status')
  assert.equal(notice.props['data-tone'], 'error')
  assert.equal([].concat(notice.props.children)[0], 'Draft too long to optimize')

  // 旧版宿主没挂接口：藏掉控件，建议照常。
  const legacy = makeHost({ doc: { text: '改我', references: [] } })
  globalThis.fetch = async () => ({ status: 404, json: async () => undefined })
  mount(legacy, projection)
  findByClass(tree, 'nsx-opt-btn').props.onClick()
  await sleep(20)
  flush()
  assert.equal(findByClass(tree, 'nsx-opt-btn'), null, 'missing route hides the control')
  assert.ok(findByClass(tree, 'nsx-card') !== null, 'suggestions still render on an old host')

  // 空草稿：控件不出现，建议条也不因为草稿为空而消失。
  const empty = makeHost({ doc: { text: '', references: [] } })
  mount(empty, projection)
  assert.equal(findByClass(tree, 'nsx-opt-btn'), null, 'nothing to optimize when the draft is empty')
  assert.ok(findByClass(tree, 'nsx-card') !== null, 'suggestions unaffected by an empty draft')
  console.log('ok: 失败只提示、旧宿主隐藏、空草稿隐藏')
  // 收尾：重挂一次触发清理，别让失败提示的定时器拖住进程。
  mount(makeHost({ doc: { text: '', references: [] } }), projection)
}

log('L 建议来源标识')
{
  const host = makeHost({ doc: { text: '', references: [] } })
  storage.set('dsh.follow-up-prompts.showSource', '1')
  mount(host, { ...projection, source: 'agent' })
  const badge = findByClass(tree, 'nsx-source')
  assert.equal(badge.props['data-source'], 'agent')
  assert.deepEqual(badge.props.children, ['Agent'])
  assert.equal(badge.props['aria-label'], 'Submitted by the main Agent with full task context')
  assert.equal(findByClass(tree, 'nsx-row').props['data-source'], 'agent')

  mount(host, { ...projection, source: 'model' })
  const model = findByClass(tree, 'nsx-source')
  assert.equal(model.props['data-source'], 'model')
  assert.deepEqual(model.props.children, ['Independent model'])
  assert.equal(findByClass(tree, 'nsx-row').props['data-source'], 'model')

  mount(host, projection)
  assert.equal(findByClass(tree, 'nsx-source'), null, '旧会话没有来源时不显示标识')
  storage.delete('dsh.follow-up-prompts.showSource')
  mount(host, { ...projection, source: 'agent' })
  assert.equal(findByClass(tree, 'nsx-source'), null, '正式默认隐藏诊断标识')
  assert.equal(findByClass(tree, 'nsx-row').props['data-source'], undefined)
  console.log('ok: Agent/独立模型标识、悬停说明与旧数据兼容')
}

console.log('\nALL PASSED')
