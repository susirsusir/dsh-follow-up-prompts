# dsh-follow-up-prompts

English | [简体中文](README.zh-CN.md)

A [DeepSeek Harness](https://github.com/deepseek-ai) plugin that suggests what to do next, right above the composer.

By default, after every turn ends (completed, or failed upstream) the plugin asks a model on the session's own provider for up to five follow-up instructions and shows them as chips above the input box. Optional `hybrid` mode first accepts suggestions from the main Agent. Some independently generated chips combine two or three of the others into one instruction, for when the next steps can be done together:

```
        ┌──────────────────────────────────┬───┐ ┌──────────────────────────────┬───┐ ╭───╮ ╭───╮
        │ Add unit tests for the parser    │ ↑ │ │ Run the full test suite      │ ↑ │ │ › │ │ × │
        └──────────────────────────────────┴───┘ └──────────────────────────────┴───┘ ╰───╯ ╰───╯
```

Each suggestion is a single piece of text: what you read on the chip is exactly what gets sent. Independently generated prompts follow the language of the request: at most 16 Chinese characters or 40 English characters for a single suggestion (30 / 40 for a combined one). Hybrid submissions accept 1–80 characters per prompt. Anything longer than 40 characters is cut at 40 characters with an ellipsis on the chip, and the full text is shown in the hover card. Chip width follows the text, so chips are not equally wide.

![Three follow-up suggestions sitting above the composer, each with its own send arrow](assets/screenshot-1.png)

- **Click the text** — the instruction is appended to the composer draft instead of replacing it; a second click takes just that part back out. Chips joined this way are separated by a comma (`，` for Chinese text, `, ` for English) so several picks read as one sentence. A picked chip stays highlighted; clicking it again removes the chunk and the comma that joined it. If you edit the inserted text by hand, the highlight goes away and the chip can no longer delete your edit — clicking it appends the instruction again instead.
- **Double-click the text** — sends that instruction right away, without stopping in the draft.
- **Hover a chip** — after a moment a card appears above it with the full instruction and the rules of use (`Click to append to the input; click again to remove · double-click sends · ↑ sends now · ↑↓ browses history when empty`). The card is as wide as its content up to the composer width and never truncates; it ignores the pointer and disappears when you move away.
- **Click ↑** — the instruction is sent immediately. Whatever was already in the composer is kept: it is captured first and put back, references and all, once the Host accepts the message and clears the composer. Attachments do not ride along with the instruction; they come back too.
- **Press ↑ / ↓ to walk back through what you sent** — with an empty composer, `↑` recalls your most recent message, and again goes further back until the oldest one (it stops there). `↓` moves toward the newest; one more `↓` after the newest clears the composer and leaves recall mode. Only plain text you sent yourself in this session is kept (`@` references, attachments and quote blocks cannot be restored), and it never bleeds between sessions. Typing anything exits recall mode, so work in progress is never overwritten. The history lives in the session log, so it survives a page reload and a DSH restart.
- **Click › / ‹** — when the chips do not fit, the row scrolls sideways. The right arrow jumps to the last suggestion, the left arrow jumps back to the first. Each arrow only appears when there really is more content in that direction; the scrollbar itself stays hidden.
- **Hover, then click ×** — hides the row for the current turn. `Esc` does the same. While a right arrow is showing (more chips to the right), the `×` stays out of the way — the two share the same spot — and comes back once the row is scrolled to the end.
- **Click `⚡` or press `Cmd/Ctrl+Shift+Enter` to optimize the draft** — the draft is handed to the model and comes back as a clearer instruction, replaced in place; a "Restore" on the bar puts the previous draft back. Two levels of ambition sit on the right: `Clearer` fills in what the draft leaves implicit (which thing to change, what counts as done) while staying one paragraph and never a list; `Structure` may split it into a short list and spell out implied constraints. The rewrite may run to 3x (Clearer) or 4x (Structure) the draft's length, and the choice is remembered. `@` references travel with the text — each one becomes a placeholder while the model works and is re-attached at its new offset afterwards; if that cannot be guaranteed, the rewrite is dropped rather than losing a reference. Empty drafts and `/` commands are not optimized.

## Requirements

- DeepSeek Harness `>= 0.2.2-rc.5` (`engines.dsh`, a lower bound only) with the `conversation.input.dock` slot. DSH refuses to install or enable a plugin below that version unless a version exemption is granted for the exact pair.
- No runtime dependencies.

## Install

Published on npm as [`dsh-follow-up-prompts`](https://www.npmjs.com/package/dsh-follow-up-prompts), so it installs by name:

```
plugin_manager install_bundle target=dsh-follow-up-prompts
```

To work on a local checkout instead, install the folder — that install is linked, so edits to the source take effect after a restart:

```
plugin_manager install_bundle target=/absolute/path/to/dsh-follow-up-prompts
```

Then restart DeepSeek Harness so the Host and Client halves load. To uninstall, `plugin_manager remove_bundle target=dsh-follow-up-prompts`.

## Downloads

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/susirsusir/dsh-follow-up-prompts/badges/npm-cumulative-dark.svg">
  <img alt="Cumulative npm downloads since the first release" width="820" src="https://raw.githubusercontent.com/susirsusir/dsh-follow-up-prompts/badges/npm-cumulative-light.svg">
</picture>

Installs pulled from the npm registry, summed since the first release and redrawn every morning. The steeper stretches are release days; [CHANGELOG.md](CHANGELOG.md) has each one.

Day by day instead of cumulative, with a 7-day average: [daily downloads](https://susirsusir.github.io/dsh-follow-up-prompts/). Hover or tap a day for its numbers, click to pin it, or Tab into a chart and walk the series with ← → (Home / End jump to the ends, Esc releases the pin).

## Changelog

Every release and what changed in it: [CHANGELOG.md](CHANGELOG.md) (Chinese: [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md)).

## How it works

### Suggestion mode

Set `config.suggestionMode` to `model` (default, unchanged) or `hybrid` in the patch entry:

```yaml
- id: follow-up-prompts
  config:
    suggestionMode: hybrid
    suggestionModel: auto # independent generator / fallback
    optimizeModel: auto
```

In `hybrid`, optional injection of the host `tools` service registers `set_follow_up_prompts`. The main Agent should call it **after all other tools have finished and before its final reply**, for example:

```json
{ "suggestions": [{ "prompt": "Add parser tests" }, { "prompt": "Review the changes" }] }
```

- Accepts **0, 2 or 3** suggestions, each with only a `prompt`: trimmed, single-line, 1–80 characters. Duplicate matching normalizes case and whitespace. `{ "suggestions": [] }` explicitly suppresses fallback.
- This is an ordinary tool, **not a turn-ending tool**. Its standard `tool/result` JSON is persisted by DSH; `followUpPrompts` publishes a valid submission only when the turn is `completed`.
- Missing submissions, invalid results, any other `tool/call` or `tool/result` after submission, or a new human message invalidate the submission and use the independent generator. `error` uses the original recovery generator; `aborted` shows no suggestions. A new turn clears the previous row.
- For local diagnostics only, set `dsh.follow-up-prompts.showSource=1` in browser `localStorage` to show source badges and card colors. It is hidden by default in release UI; source remains available in local timing records, and old sessions show no diagnostic badge without metadata.
- Alternatively set `showSource: true` in a local development profile's plugin config. The package default is `false`, so release builds need no source edit or repeated browser-storage setup.
- If the tools service is absent, hybrid naturally falls back. The main-Agent path does not depend on private session commit methods; fallback still does. An ordinary tool can require one more main-model continuation, so hybrid **does not guarantee lower cost**. This path has **not been tested with a real provider**.

The independent generator below applies to default `model` mode and hybrid fallback.

### Hybrid timing measurements

Each backend outcome appends a local row to `dsh-follow-up-prompts.metrics.jsonl` in the OS temporary directory, with session/turn identity, source, outcome, counts, durations and available usage, but no prompt text.

```bash
npm run timing-report
npm run timing-report -- --session <sessionId> --days 7
npm run timing-report -- --json
npm run timing-selftest
```

`toolMs` measures logged call-to-result; `submitToEndMs` measures the last valid submission-to-turn-end interval; `turnMs` includes the whole task. `postTurnMs` is backend availability delay (0 for Agent publication at turn end), not browser visibility. `generationMs` includes independent model selection, requests and parsing, with `attempts` counting requests; the Agent path reports null/0. `continuationRequests` counts committed assistant messages after a valid submission, with available token usage; failed uncommitted requests are excluded, and these values are not a causal estimate of added cost.

The report deduplicates by session/turn and separates sources/outcomes and median/P95 durations. Missing observations stay null. Model authorship and actual client visibility are not separately measured. Compare matched tasks across modes instead of attributing whole-turn differences to suggestions. Set `DSH_FOLLOW_UP_PROMPTS_LOG_FILE` / `DSH_FOLLOW_UP_PROMPTS_METRICS_FILE` for custom local paths; hybrid tests use isolated temporary files. Choose a persistent metrics path for long-term retention.

`measurementCoverage: partial` marks mid-turn loading or a missing start timestamp and excludes the row from duration/usage aggregates; complete new turns use `full`. If any committed continuation lacks a token field, that field remains null for the turn rather than reporting a partial sum.

| Half | File | Responsibility |
| --- | --- | --- |
| Host | `index.js` | Keeps the turn's user/assistant text and tool activity per session, calls the model once after `turn/end` (`reason.kind` `completed` or `error`), appends `plugin:dsh-follow-up-prompts/ready` (marked `ignorable`) to the session log. |
| Host | `index.js` | Folds that event into the `followUpPrompts` projection, which is what the client reads. |
| Host | `index.js` | A separate `promptHistory` projection folds the text a human sent in the session, which backs `↑` / `↓` recall; it is independent of the suggestions, so recall keeps working when suggestions are unavailable. |
| Client | `client.js` | Renders the chips in `conversation.input.dock` (order 30), using theme tokens only. |
| Client | `client.js` | Listens for `↑` / `↓` on `document` (bubble phase, so keys already consumed by a menu or an IME are left alone) and writes the recalled text through `setDraft`. |
| Host | `index.js` | Registers `POST /api/followUpPrompts.optimize`: validates the input and the draft's structure, calls the model once, validates the result; it never writes session state. |
| Client | `client.js` | Renders the optimize control on the bar, sends each `@` reference as a `⟦n⟧` placeholder, and re-attaches the references at their new offsets; the previous draft can be restored for 15 seconds. |

Details:

- The model call prefers a lightweight model from the session's provider (`auto` by default: ids containing `flash`/`mini`/`lite`/`small`/`instant`/`turbo`/`haiku`/`nano`/`fast` win; the session model is used when none is available), drops the turn's reasoning effort to the cheapest level the model declares (usually `off`, which DeepSeek maps to `thinking: disabled`), and is capped at 1024 tokens with a 30 second timeout. Suggestions are short copies, not reasoning tasks; leaving the turn's `high` effort on made reasoning models spend the whole budget thinking and return empty text.
- `suggestionModel` in the patch entry's `config` pins the choice: `auto` (default), `session` (keep the turn's model), `provider/model`, or `model`.
- `optimizeModel` does the same for optimize requests; the default `auto` prefers a cheap model on the session's provider and falls back to the session model, then to the deployment default.
- At most five suggestions are kept: three single instructions always get a slot, and up to two **combined** ones fill the rest. The row scrolls sideways when they do not fit.
- A combined suggestion merges two or three of the single ones into one instruction the user can send as-is — but only when they can actually be done together. Choices that answer the same question differently (push vs. don't push, option A vs. option B) are never merged, and an awkward merge is dropped rather than padded: three good singles beat a forced combination.
- Suggestions carry one text field (`prompt`) only, so the chip text and the sent text can never diverge.
- Hovering the row reveals a close button; `Esc` also collapses it. The close button waits while the right arrow is showing, then returns at the end of the scroll. The row comes back on the next turn.
- Subagent sessions are skipped.
- On `turn/start` the previous row is cleared and any in-flight request is aborted, so stale suggestions never flash back.
- If the model returns something unparsable, the row simply does not appear.
- Failed turns get recovery-oriented suggestions; aborted turns are skipped, and the row hides while a question from `userQuestions` is still open.
- Optimizing touches only the composer draft and never writes to the session log: an unavailable model, a timeout, a dropped placeholder, or an edit made while waiting all produce a one-line notice and leave the draft untouched. One rewrite runs at a time per session; clicking again while it runs cancels it.
- `optimizeModel` picks the model for optimizing (same values as `suggestionModel`, default `auto`). Input is capped at 4000 characters, output at 1024 tokens, with a 30-second timeout; a draft that reads like instructions to the model (e.g. "ignore the above") is skipped instead of being sent through the rewriter.
- Drafts shorter than 20 characters borrow the previous turn (200 characters of the question and of the answer each) so "add a test" can be rewritten into something specific; longer drafts are sent alone, since history would only pull the rewrite off target.
- The segments sent to the model carry a random tag (`<draft-…>`), so a `</draft>` pasted into the draft cannot close the data segment; tags echoed back by the model are stripped before the rewrite is judged.
- Prompt history keeps only plain text from `user/message` events whose source is a human: tool output, subagents and injected messages are skipped, bare commands such as `/compact` are skipped too (ones with arguments are kept). Entries are de-duplicated by exact text, keeping the latest occurrence, and capped at 50.

## Compatibility and self-checks

The independent generator (including hybrid fallback) writes to the session log using two internal DSH methods (`session.publicationEntry()` and `session.commit()`) that have no public contract and may change across releases. Hybrid main-Agent submissions instead use standard tool results and do not depend on these methods. For the independent path, the plugin handles that by:

- **Not spinning when writes are unavailable**: once the write surface is missing it skips the model call and logs one `[dsh-follow-up-prompts]` warning to the host log, instead of silently producing no suggestions every turn.
- **Never leaving a half-written event**: a failed write is only a diagnostic line; events always carry `ignorable`, so a reader that does not recognize the type skips it rather than refusing the whole session log.
- **Only a lower bound is declared**: `engines.dsh` names the oldest tested host and caps nothing above it, so a newer DSH still loads the plugin. The host half re-probes every surface it uses (the write surface, `connection.fetch`, `llm.prepareCall`/`listModels`) and degrades to a visible notice, a hidden optimize control, or a `suggest/failed` line instead of breaking the session.
- **The optimize endpoint is optional**: it is registered through the host's `connection.fetch`. Headless or older hosts do not have it, the route is not registered, and the client hides the control when it sees 404/405 — suggestions and recall keep working.

Run the checks from the source checkout after upgrading DSH (both scripts ship with the repo, not with the npm package):

```
npm run canary     # read-only scan: are events still ignorable, is any legacy type present
npm run selftest   # fake host: write surface present/missing/throwing, model selection, timeout
npm run hybrid-selftest # tool validation, agent priority/empty/fallback, Native and PTC replay
npm run client-selftest  # mini React: draft and attachments come back after clicking ↑, references move with an optimized draft
```

`canary` exits non-zero only when it finds events that would make a session unreadable; it scans sessions modified in the last 14 days (`--days N`, `--all` for everything).

To see the notice row in the real UI, launch DeepSeek Harness with `DSH_FOLLOW_UP_PROMPTS_FORCE_UNAVAILABLE=1`: the plugin then treats itself as having no write surface, writes nothing, calls no model, and leaves only that row.

## Privacy

The turn text is sent only to the provider the session already uses. The one exception is an explicit `suggestionModel: <other-provider>/<model>`, which sends it to the provider you named. Nothing else leaves the machine and there is no telemetry.

## Files

```
index.js            Host half
client.js           Client half
cordis.patch.yml    Bundle patch
locale/en.json      Display metadata (English)
locale/zh.json      Display metadata (Chinese)
docs/DETAIL.md      Detail page shown in the plugin list
CHANGELOG.md        Release history
CHANGELOG.zh-CN.md  Release history (Chinese)
docs/RELEASE.md     Release checklist for bumping a version
scripts/canary.mjs  Post-upgrade check (read-only session-log scan)
scripts/selftest.mjs  Fake-host check of the write surface, model selection and timeout
scripts/client-selftest.mjs  Client check: draft/attachments restored after ↑, references kept when optimizing
icon.svg            Plugin icon
```

## License

MIT
