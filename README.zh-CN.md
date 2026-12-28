# dsh-follow-up-prompts

[English](README.md) | 简体中文

一个 [DeepSeek Harness](https://github.com/deepseek-ai) 插件：在输入框上方提示「接下来可以让我做什么」。

默认每轮回复结束后（正常完成，或上游报错），插件用当前会话所在 provider 上的一个模型再问一次，最多得到五条后续指令，以卡片形式显示在输入框上方；可选 `hybrid` 模式优先接收主 Agent 提交的建议。独立生成的建议中，一部分会把两条或三条合并成一条，适合接下来可以一起做的事：

```
        ┌──────────────────────────────────┬───┐ ┌──────────────────────────────┬───┐ ╭───╮ ╭───╮
        │ Add unit tests for the parser    │ ↑ │ │ Run the full test suite      │ ↑ │ │ › │ │ × │
        └──────────────────────────────────┴───┘ └──────────────────────────────┴───┘ ╰───╯ ╰───╯
```

每条建议只有一段文本：**卡片上看到的就是点击 ↑ 真正发送的内容**。独立生成的文案跟着提问的语言走：中文单条 16 字以内、英文单条 40 字符以内（合并建议中文 30 字、英文 40 字符以内）；hybrid 提交允许每条 1–80 字符。超过 40 字符时卡片只显示前 40 个字符加省略号，完整文案交给悬停浮层；卡片宽度由文案长度决定，几条并排时宽度并不相等。

![输入框上方浮现的三条后续建议，每条右侧各有发送箭头](assets/screenshot-1.png)

- **点击文案** —— 这条指令追加到输入框末尾，不再替换已有草稿；卡片会高亮，再点一次把这一段连同连接它的逗号一起移掉并恢复颜色。连续点多条会自动用逗号连成一句（中文用 `，`，英文用 `, `）。如果手动改过这段文案，高亮会自动取消，也不会再被清除——此时点它等于重新追加。双击文案则直接发送这一条。
- **点击 ↑** —— 直接发送这条指令。输入框里原本的内容不会丢：发送前先整份存下来，宿主收下这条消息、清空输入框之后原样放回（引用 chip、引用块、命令都在；附件不会跟着消息走，同样会挂回来）。
- **按 `↑` / `↓` 翻回发过的话** —— 输入框空着时按 `↑` 回到最近一条已发送内容，继续按往更早翻，到最老一条停住；往回按 `↓` 走到最新一条后再按一次，输入框清空、退出翻找。只记当前会话里你亲手发送的纯文本（`@` 引用、附件、引用块还原不了），换会话不会串；开始打字就退出翻找，不会覆盖正在写的内容。历史存在会话日志里，刷新页面、重启 DSH 之后仍然在。
- **点击 › / ‹** —— 建议放不下时，整行可以横向滚动。右箭头直接滑到最后一条，左箭头回到第一条。箭头只在对应方向确实还有内容时才出现，滚动条本身隐藏。
- **悬停后点击 ×** —— 收起本轮建议；按 `Esc` 同样收起。右侧还有没展示的建议（出现 `›`）时 `×` 先让位，等滑到最右、`›` 消失后再出现。下一轮会重新出现。
- **点 `⚡` 或按 `⌘/Ctrl+Shift+Enter` 优化提示词** —— 把正在写的草稿交给模型改写成一条更清楚的指令，成功后原地替换，条上留一个「还原」，点一下回到改写前。右侧两档控制幅度：`清晰化` 把句子补到没有歧义——补全省略的指代（改哪个东西、改到什么程度算完成），但保持一段话、不拆条；`补结构` 允许拆成短列表、把隐含约束逐条列出来。两档的篇幅上限分别是原文的 3 倍和 4 倍；选过的档会记住。`@` 引用跟着文本一起走——改写时换成占位符，回来按新位置重新挂成引用 chip，对不上就整条放弃，不会丢引用。空草稿与 `/` 开头的命令不优化。

## 环境要求

- DeepSeek Harness `>= 0.2.2-rc.5`（`engines.dsh` 只声明下限；低于它时 DSH 会拒绝安装或启用，用一个精确到版本的豁免可以强行装上，见 DSH 的插件版本豁免）。
- 无运行时依赖。

## 安装

已发布到 npm：[`dsh-follow-up-prompts`](https://www.npmjs.com/package/dsh-follow-up-prompts)，可以直接按包名安装：

```
plugin_manager install_bundle target=dsh-follow-up-prompts
```

想在本地改源码，就把目录作为 bundle 安装（本地目录安装是软链接，改完重启即生效）：

```
plugin_manager install_bundle target=/absolute/path/to/dsh-follow-up-prompts
```

然后重启 DeepSeek Harness，让 Host 与 Client 两半都加载。卸载用 `plugin_manager remove_bundle target=dsh-follow-up-prompts`。

## 下载量

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/susirsusir/dsh-follow-up-prompts/badges/npm-cumulative-dark.svg">
  <img alt="自首次发布以来的 npm 累计下载量" width="820" src="https://raw.githubusercontent.com/susirsusir/dsh-follow-up-prompts/badges/npm-cumulative-light.svg">
</picture>

从 npm 注册表拉取的安装量，自首次发布累加，每天上午自动重画。斜率变陡的地方是发版日，对应 [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md)。

每天的实际下载量（含 7 日均线）单独看：[每日下载图](https://susirsusir.github.io/dsh-follow-up-prompts/)。悬停或点按某天可看当天数字，点击钉住；Tab 进入图表后可用 ← → 逐日查看，Home / End 跳到首尾，Esc 取消钉住。

## 更新记录

每个版本改了什么都在中文版 [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md)，英文版见 [CHANGELOG.md](CHANGELOG.md)。

## 工作原理

### 建议模式

patch 条目的 `config.suggestionMode` 可设为 `model`（默认，行为不变）或 `hybrid`：

```yaml
- id: follow-up-prompts
  config:
    suggestionMode: hybrid
    suggestionModel: auto # 独立生成器 / 兜底选型
    optimizeModel: auto
```

`hybrid` 通过可选注入宿主 `tools` 服务注册 `set_follow_up_prompts`。主 Agent 应在**其他工具全部完成后、最终回复前**调用，例如：

```json
{ "suggestions": [{ "prompt": "补上解析器测试" }, { "prompt": "审阅这次改动" }] }
```

- 允许 **0、2、3 条**，每条只有 `prompt`：先 trim，必须单行、1–80 字符；按规范化大小写与空白去重。`{ "suggestions": [] }` 明确抑制兜底。
- 这是**普通工具，不会结束回合**。标准 `tool/result` JSON 由 DSH 持久化，`followUpPrompts` 投影只在 `completed` 回合发布有效提交。
- PTC 模式读取 `tool/ptc-dispatch` 嵌套结果；外层程序成功收尾保留候选，后续嵌套工具操作或外层失败使候选失效。
- 未提交、结果无效、提交后出现其他 `tool/call` 或 `tool/result`、或真人新消息，都会使提交失效并改走独立生成器。`error` 走原恢复建议生成器，`aborted` 不显示；新轮清空旧建议。
- 本地诊断可在浏览器 `localStorage` 设置 `dsh.follow-up-prompts.showSource=1`，显示来源徽章与卡片颜色；正式默认隐藏。来源始终保留在本地计时记录中，旧会话没有来源时不显示诊断标识。
- 也可在本地开发 profile 的插件 config 中设置 `showSource: true`；发布包默认 `false`，无需修改源码或在每次清理浏览器存储后重新设置。
- `tools` 服务不存在时 hybrid 自然兜底。主 Agent 路径不依赖 private session commit，fallback 仍依赖。普通工具可能引入一次主模型续答，**不能承诺省钱**；此路径**尚未在真实 provider 实测**。

下面的独立生成器说明适用于默认 `model` 模式及 hybrid 兜底。

### 持续验证 hybrid 耗时

每轮后端结果追加到系统临时目录的 `dsh-follow-up-prompts.metrics.jsonl`，只记录会话 ID、轮次、来源、数量、耗时和用量，不记录建议正文。可用以下命令查看最近七天，或按会话筛选：

```bash
npm run timing-report
npm run timing-report -- --session <sessionId> --days 7
npm run timing-report -- --json
npm run timing-selftest
```

| 指标 | 口径 |
| --- | --- |
| `toolMs` | 提交工具的日志调用到结果耗时，含执行与日志流程，不是主模型写建议的时间 |
| `submitToEndMs` | 最后有效提交结果到回合结束，含主模型续答与其他等待 |
| `turnMs` | 整轮起止时间，包含主任务，不能归因于建议功能 |
| `postTurnMs` | 回合结束到后端建议可用；Agent 路径在结束事件发布，计为 0；不是卡片渲染时间 |
| `generationMs` / `attempts` | 独立生成器含选型、请求与解析的耗时，以及实际请求尝试次数；Agent 路径为 null / 0 |
| `continuationRequests` / `continuation*Tokens` | 有效提交后的已提交助手消息数及其可获得用量；不包含未提交的失败请求，不能视为因建议而新增的净成本 |

报表按会话与轮次去重，并分别汇总来源、结果及耗时中位数/P95。缺失计时保留 null。旧日志无法补算主模型写建议时间，客户端真实可见时间尚未采集。对比同类型任务的两种模式，而不是直接把不同任务的整轮耗时相减。

`measurementCoverage: partial` 表示插件中途加载或缺少起始计时，只逐行展示，排除出耗时和用量聚合；新轮从完整 `turn/start` 开始采集后标记为 `full`。任一续答消息缺少对应 token 字段，该字段整轮保持 null，避免部分累计冒充完整用量。

`DSH_FOLLOW_UP_PROMPTS_LOG_FILE` 与 `DSH_FOLLOW_UP_PROMPTS_METRICS_FILE` 可指定本地日志位置；hybrid 自检使用独立临时目录，避免混入真实运行。默认指标文件属于临时目录，长期留存请指定持久路径。

| 半边 | 文件 | 职责 |
| --- | --- | --- |
| Host | `index.js` | 按会话保留本轮的用户请求、助手回答与工具轨迹，在 `turn/end`（`reason.kind` 为 `completed` 或 `error`）后调用一次模型，把 `plugin:dsh-follow-up-prompts/ready`（带 `ignorable` 标记）写入会话日志。 |
| Host | `index.js` | 把该事件折叠成 `followUpPrompts` projection，客户端读的就是它。 |
| Host | `index.js` | 另一个 `promptHistory` projection 折叠会话里真人发送过的文本，供 `↑` / `↓` 翻找；它与建议相互独立，建议不可用时历史照常可用。 |
| Client | `client.js` | 在 `conversation.input.dock`（order 30）渲染卡片，只用主题 token 上色。 |
| Client | `client.js` | 在 `document` 上监听 `↑` / `↓`（冒泡阶段，让过菜单与输入法已消费的按键），把历史文本 `setDraft` 进输入框。 |
| Host | `index.js` | 注册 `POST /api/followUpPrompts.optimize`：校验输入与草稿自带的结构、调一次模型、再校验输出；全程不写会话状态。 |
| Client | `client.js` | 在建议条上渲染优化控件，把 `@` 引用换成 `⟦n⟧` 占位符送出，回来按新位置还原成引用 chip；成功后 15 秒内可「还原」。 |

细节：

- 模型请求优先在同 provider 内换一个轻模型（缺省 `auto`：id 里带 `flash`/`mini`/`lite`/`small`/`instant`/`turbo`/`haiku`/`nano`/`fast` 的优先；没有可用的就沿用本轮模型），推理强度降到模型声明的最低档（通常是 `off`，DeepSeek 适配器会真正关掉 thinking），最多 1024 tokens，30 秒超时。建议只是短指令，不是推理任务；沿用 `high` 会让推理模型把预算全花在思考上，返回空文本。
- patch 条目的 `config.suggestionModel` 可以固定选型：`auto`（缺省）、`session`（沿用本轮模型）、`provider/model` 或 `model`。
- 优化的选型用 `config.optimizeModel`，取值相同；缺省沿用该会话在用的模型，换不到就退回部署默认模型。
- 最多保留五条建议：三条单条指令保底占位，其余最多两条是**合并**建议；放不下时整行横向滚动。
- 合并建议把两条或三条单条拼成一条可以直接发送的指令——但只在它们确实能一起做时才拼。对同一件事给出不同答案的选项（推送 / 不推送、方案一 / 方案二）绝不合并；拼出来读着别扭的直接不给，宁可只有三条单条。
- 建议只有 `prompt` 一个文本字段，因此卡片文案与发送内容不可能不一致。
- 失败轮（上游 5xx、连接中断）同样给建议，但提示模型给恢复步骤（重试、定位原因、换条路），而不是一句「继续」；用户主动打断的轮次不给。
- 请求里带本轮的工具轨迹（调了哪些工具、哪一步失败，最多 40 次调用），模型据此避免建议已经做完的事。
- 正在问用户（`userQuestions` 投影里还有问题卡，含超时后仍可补答的）时，整条建议让位给问题卡。
- 优化只改输入框里的草稿，不写会话日志：模型不可用、超时、输出丢了占位符、或等待期间草稿被改过，都只提示一句、草稿原样不动。同一会话同时只跑一次，运行中再点一次即取消。
- 草稿短于 20 字时，优化会带上上一轮的提问与回答（各截 200 字）来消除指代——「加个测试」这种草稿才改得具体；长草稿不塞历史，避免把改写带偏。
- 送给模型的数据段带随机标签（`<draft-…>`），草稿里预埋的 `</draft>` 无法闭合数据段；模型照抄标签时先剥掉再判断改没改。
- 优化用哪个模型由 `optimizeModel` 决定（取值与 `suggestionModel` 相同，缺省 `auto`）。输入上限 4000 字符，输出预算 1024 tokens，超时 30 秒；草稿读起来像在给模型下指令时（例如「忽略上面的要求」）直接跳过，不把原文送进改写流程。
- 子会话（subagent）不产生建议。
- `turn/start` 时清空上一轮建议并中止未完成的请求，不会闪回旧内容。
- 模型输出解析失败时，这一行就不显示。
- 输入历史只收 `user/message` 里由真人发送的纯文本：工具、子会话、系统注入不算；纯命令（如 `/compact`）跳过，带参数的照常收录。按文本去重保留最近一次，最多 50 条。
- 写入面不可用时，建议条位置换成一行「建议功能不可用」，悬浮可看到具体原因；已经过期的旧建议不再展示。

## 兼容性与自检

独立生成器（含 hybrid 兜底）写入会话日志依赖 DSH 的两个内部方法（`session.publicationEntry()` 与 `session.commit()`），它们没有对外契约，升级 DSH 时可能变化。hybrid 主 Agent 提交使用标准工具结果，不依赖这两个方法。独立路径的应对：

- **写不进去时不再空转**：首次发现写入面缺失就跳过模型请求，并在宿主日志打一条 `[dsh-follow-up-prompts]` 告警，而不是每轮静默没有建议。
- **界面上看得见**：写入面一旦失败，建议条位置显示「建议功能不可用」（而不是空着让人以为没有建议），写入恢复后自动换回建议。
- **不污染日志**：任何写入失败都只记录一条诊断信息，不会写出半截事件；事件本身始终带 `ignorable`，读取端认不出时也只是跳过，不会让会话打不开。
- **`engines.dsh` 只声明下限**：只要求不早于已实测的 `0.2.2-rc.5`，上面不封顶，更新的 DSH 仍然加载本插件；兼容性靠宿主端重新探测——写入面缺失、`connection.fetch` 不可用或 `llm` 能力不足时，降级成「提示行不可用」、隐藏优化控件或一条 `suggest/failed`，而不是把会话弄坏。
- **优化接口是可选的**：它靠宿主的 `connection.fetch` 注册；headless 或老版本宿主没有这个能力时不注册，客户端探测不到（404/405）就把优化控件藏起来，建议与历史照常工作。

升级 DSH 之后在仓库里跑一遍自检，比等某个会话打不开才发现要早（两个脚本只在源码仓库里，不随 npm 包发布）：

```
npm run canary     # 扫描会话日志：事件是否仍带 ignorable、是否混入会让读取端拒绝的旧类型
npm run selftest   # 用假宿主验证写入面可用/缺失/抛错、模型选型与超时诊断
npm run hybrid-selftest # 工具校验、主 Agent 优先/空列表/兜底、Native 与 PTC 日志重放
npm run client-selftest  # 用迷你 React 跑客户端：点 ↑ 之后草稿与附件是否原样放回，优化时引用 chip 是否按新位置挂回
```

`canary` 只读，退出码非 0 表示确实存在会让会话打不开的事件；它默认只看最近 14 天写过的会话，`--days N` 调窗口，`--all` 全量。

想在实际界面上确认提示行长什么样，可以带着 `DSH_FOLLOW_UP_PROMPTS_FORCE_UNAVAILABLE=1` 启动 DeepSeek Harness：插件把自己当作写入面不可用，不写事件也不调模型，只留那行提示。

## 隐私

本轮文本只发给会话本来就在使用的 provider。唯一的例外是你显式把 `suggestionModel` 指到别的 provider 上的模型，此时会发给那个 provider。除此之外不离开本机，也没有任何埋点。

## 文件

```
index.js            Host 半
client.js           Client 半
cordis.patch.yml    Bundle 补丁
locale/en.json      展示元数据（英文）
locale/zh.json      展示元数据（中文）
docs/DETAIL.md      插件列表里的详情页
CHANGELOG.md        版本更新记录（英文）
CHANGELOG.zh-CN.md  版本更新记录（中文）
docs/RELEASE.md     升版本号后的发版清单
scripts/canary.mjs  升级后自检（只读扫描会话日志）
scripts/selftest.mjs 写入面、模型选型与超时诊断的自检
scripts/client-selftest.mjs 点 ↑ 后回填草稿/附件的客户端自检
icon.svg            插件图标
```

## 许可证

MIT
