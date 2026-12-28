# Changelog

All notable changes to `dsh-follow-up-prompts` are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [semantic versioning](https://semver.org/spec/v2.0.0.html). Chinese version: [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md).

## [Unreleased]

### Added

- Optional local source diagnostics: set `dsh.follow-up-prompts.showSource=1` in `localStorage` to show Agent/independent-model badges and card accents. Hidden by default for release; provenance remains in timing records.
- A local profile can instead set `showSource: true`; either switch enables the badge, while the release default remains `false`.

- Local per-session/turn timing records for Agent submission, submission-to-end, whole turns, committed continuation usage and independent generation/attempts. A `timing-report` script summarizes median/P95 with missing values preserved; hybrid test logs are isolated. Backend availability is explicitly distinguished from actual client visibility.

- Optional `config.suggestionMode: hybrid`; default `model` behaviour is unchanged. With the optional `tools` service, the main Agent can call ordinary `set_follow_up_prompts` after other tools finish and before its final reply. It accepts `{suggestions:[{prompt}]}` with 0, 2 or 3 trimmed, single-line, 1–80-character prompts, deduplicated by normalized case and whitespace.
- Hybrid persists standard `tool/result` JSON and publishes valid submissions only on `completed`; an empty list suppresses fallback. Missing/invalid submissions, later other tool calls or results, or a new human message use the independent generator. `error` retains the recovery generator, `aborted` stays hidden, and new turns clear suggestions.
- The main-Agent path avoids private session commit methods; fallback still needs them and runs naturally without the tools service. An ordinary tool may add a main-model continuation, so lower cost is not guaranteed. **Not yet tested with a real provider.**

## [1.6.0] - 2026-12-13

### Added

- **Optimize the draft.** A `⚡` button (also `Cmd/Ctrl+Shift+Enter`) sits at the left of the suggestion bar: it rewrites the draft into a clearer instruction, replaces it in place, and leaves a "Restore" that puts the previous draft back. Two levels of ambition — `Clearer` fills in what the draft leaves implicit while staying one paragraph, `Structure` may split it into a short list and spell out implied constraints; the rewrite may run to 3x / 4x the draft's length, and the choice is remembered.
- **Inline references survive the rewrite.** Each `@` reference is swapped for a placeholder that records its position, and is re-attached at the new offset afterwards. If the model drops, reorders, or invents a placeholder, the rewrite is discarded with a one-line notice and the draft stays untouched.
- **Failures only notify.** Empty drafts, `/` commands, drafts over 4000 characters, drafts that read like instructions to the model, timeouts, unavailable models, and drafts edited while waiting all show a reason on the bar that fades after a few seconds. One rewrite per session at a time; clicking again while it runs cancels it.
- **Short drafts borrow the previous turn.** Drafts of 20 characters or fewer (the "change it", "add a test" kind) also send 200 characters of the previous question and answer, so the rewrite lands on the object the user means; longer drafts are sent alone.
- **Data segments carry a random tag.** Each request gets a 12-character hex suffix (`<draft-…>`), so a `</draft>` pasted in from elsewhere can no longer close the segment and turn the tail into instructions; tags echoed back by the model are stripped before the rewrite is judged.

### Changed

- **Only a lower bound is declared.** `engines.dsh` narrows to `>= 0.2.2-rc.5`: a newer DSH keeps loading the plugin instead of being refused at install/enable time, and the runtime re-probes the write surface, `connection.fetch`, and the `llm` methods it needs.
- **The bar is no longer tied to suggestions.** With a non-empty draft the optimize control is available even when there are no suggestions for this turn (model failed, still running, or dismissed), and it no longer shifts around when cards appear or disappear.

## [1.5.0] - 2026-12-11

### Added

- **The hover card advertises history recall.** The rule line now ends with `↑↓ browses history when empty`, alongside append, double-click and `↑` send, so the shortcut is discoverable without opening the docs.

### Changed

- **Clicking a chip appends instead of replacing the draft, and clicking it again takes it back out.** Picked chips are joined by a comma (`，` for Chinese text, `, ` for English) so two or three suggestions read as one sentence, and each picked chip is highlighted. Clicking a highlighted chip removes exactly that chunk and its separator, keeping the surrounding commas clean. If the inserted text was edited by hand, the highlight clears and the chip stops deleting it — clicking it appends the instruction again instead.

## [1.4.0] - 2026-12-08

### Added

- **Failed turns get suggestions too.** A turn that ends with an upstream error (5xx, dropped connection) now shows chips as well, but the prompt asks for recovery steps — retry, find the cause, take another route — instead of a bare "continue". Empty retries without a user request, and turns the user aborted, stay silent.
- **The model sees what the turn actually did.** The request now carries a tool activity block: one line per call (tool name plus an argument digest), with `(failed)` on the one that failed; at most 40 calls and 1000 characters. The model can avoid suggesting work that already happened instead of guessing from the answer text alone.
- **No chip while a question is open.** The row reads DSH's `userQuestions` projection and steps aside whenever a question card is still live — including the case where the agent already continued after a timeout but the card can still be answered. It comes back once the question settles.

### Changed

- **Prompt length now follows the language.** At most 16 Chinese characters or 40 English ones for a single suggestion (30 / 40 for a combined one), replacing the flat "under 40 characters" — a 40-character Chinese chip never fits on the card.


## [1.3.0] - 2026-12-02

### Added

- **Walk back through what you sent with `↑` / `↓`.** With an empty composer, `↑` recalls the session's most recent message and keeps going back until the oldest one (it stops there); `↓` moves toward the newest, and one more `↓` after the newest clears the composer and leaves recall mode. Only plain text sent by a human is kept (`@` references, attachments and quote blocks cannot be restored); entries are de-duplicated by exact text, capped at 50, and bare commands such as `/compact` are skipped while ones with arguments are kept.
- **The history lives in the session log**, folded by a separate `promptHistory` projection: it survives a page reload and a DSH restart, and it does not depend on the write surface — recall keeps working when suggestions are unavailable.
- **Keys are never stolen**: recall stays out of the way while a `/` or `@` menu is open (the event was already consumed), during IME composition, with Shift/⌘/Ctrl/Alt held, with a non-empty selection, or with a non-empty draft; editing, switching sessions or entering the send phase exits recall mode.

## [1.2.1] - 2026-12-02

### Fixed

- **Clicking ↑ no longer wipes what was in the composer.** The chip used to replace the whole draft, so half-written text was lost. The draft is now captured before sending and put back once the Host accepts the message and clears the composer: text, `@` reference chips, quotes and commands all survive. Attachments no longer ride along with the chip either — they are detached before sending and re-attached afterwards.
- **A busy Host or an unsent instruction no longer overwrites the draft.** Before, the chip text stayed in the composer in that case and replaced what was there; now the original content is restored instead.

## [1.2.0] - 2026-12-02

### Added

- **Combined suggestions.** After the single instructions, the model may add up to two chips that merge two or three of them into one instruction (e.g. "补测试后提交推送"), for steps that can genuinely be done together. Each combined chip lists the singles it merges in a new optional `combines` field; a merge that is not a real one — too few parents, out-of-range or repeated indexes, a parent that was trimmed away — is dropped instead of shown.
- **Up to five suggestions instead of three.** Three single instructions always keep their slots, and up to two combined chips sit **in front of them** — when the user wants the whole thing in one go, the first chip is that one.

### Fixed

- **No flashback of the previous turn's chips after a restart.** The record that clears the old chips is now written unconditionally at every turn start; before, it was only written when the in-memory flag said the turn had produced chips, and a restart wiped that flag while the projection still held the previous turn's chips — so the old chips showed up for a couple of seconds before the new ones replaced them.

### Changed

- **The prompt now checks for combinable next steps**, and is explicit that mutually exclusive choices (push vs. don't push, option A vs. option B) must never be merged, and that an awkward or over-long merge is dropped rather than forced.
- **Suggestion output budget raised from 1024 to 1536 tokens**, to leave room for the two extra chips without truncating.

## [1.1.7] - 2026-11-28

### Added

- **`CHANGELOG.md` is now where version history lives.** These notes used to sit in the README, where they drifted from the description of the current state; the README now links here instead.
- **`CHANGELOG.zh-CN.md` mirrors this file in Chinese**, matching the two bilingual READMEs.
- **`docs/RELEASE.md` gained a step 0**: write the change under `[Unreleased]` first, then turn it into a version section when releasing.

### Changed

- **The README describes the current version only.** The per-version "What's new" sections are gone and the screenshot moved back into the introduction; history belongs to this file.

## [1.1.6] - 2026-11-23

### Fixed

- **The hover card can no longer get stuck.** Hovering a suggestion and then leaving the window, or letting a new turn replace the row, could leave the card on screen at coordinates captured when you hovered — it reappeared somewhere in the transcript and ignored pointer movement, because the element that owned the `mouseleave` handler had already been unmounted. The card now drops its state when its source card unmounts, when the window loses focus or the page goes hidden, when the turn changes, and on scroll or resize; a throttled pointer-move check backs those up so a missing `mouseleave` no longer strands it. Keyboard focus, the 250 ms delay and the placement above the chip are unchanged.

## [1.1.5] - 2026-11-23

### Fixed

- **The npm package now contains what 1.1.4 announced.** 1.1.4's GitHub tarball carried the storefront assets, but the npm build was published before the `files` whitelist was corrected, so `assets/`, `screenshots.json` and the release checklist were missing there and the packaged README's screenshot was broken for anyone installing by name.

### Added

- **`docs/RELEASE.md` ships in the package**, so the release checklist travels with the code.

### Changed

- **The README installs by name**: `plugin_manager install_bundle target=dsh-follow-up-prompts` first, with the local folder kept for development, plus the matching uninstall command.

## [1.1.4] - 2026-11-23

### Fixed

- **The tarball carries its own storefront assets.** `assets/` and `screenshots.json` were added to the `files` whitelist; before that the packaged README pointed its screenshot at a file that was not in the package.

## [1.1.3] - 2026-11-23

1.1.1 and 1.1.2 were version bumps during development and were never published; their work ships here, which is the first version on npm.

### Added

- **`suggestionModel` setting** to pin the model choice: `auto` (default), `session`, `provider/model`, or `model`.
- **Failures leave a trace.** The diagnostic log distinguishes "kept the session model" (`suggest/model-kept`), "the picked model was unusable, fell back" (`suggest/model-fallback`) and "hit the deadline" (`suggest/timeout`), instead of a silently missing row. `DSH_FOLLOW_UP_PROMPTS_TIMEOUT_MS` overrides the deadline for debugging.

### Changed

- **Suggestions no longer run on the turn's model.** Three short instructions do not need the heavy model that just answered; reusing it was slow, expensive, and in long sessions the thing that pushed the request past its deadline. `auto` now picks a lightweight model on the same provider and keeps the turn's model when the provider offers nothing cheaper, so the behaviour degrades to the old one instead of disappearing.
- **Timeout raised from 20 s to 30 s.** A long turn occasionally took longer than 20 s to produce its first token and was aborted with nothing to show.

### Fixed

- **Reasoning no longer eats the answer budget.** The request inherited the turn's `high` reasoning effort while keeping a 600-token cap, so a reasoning model spent everything thinking and returned empty text; the effort now drops to the cheapest level the model declares and the cap is 1024 tokens. The call also goes through `llm.prepareCall`, so the controls the model actually accepts are the ones sent.

## [1.1.0] - 2026-11-23

### Added

- **A visible notice when the write surface is unavailable.** Once a durable write fails, the row is replaced by "suggestions unavailable" instead of the plugin silently producing nothing every turn; hovering the notice explains why, and the row comes back when writes recover.

### Changed

- **The write surface is guarded and the tested DSH line is pinned.** `engines.dsh` stops at `0.3`, so an incompatible upgrade is caught at install or enable time instead of at some later turn.

## [1.0.1] - 2026-11-23

### Fixed

- **Durable records are ignorable events.** Records are written as `plugin:dsh-follow-up-prompts/ready` with `ignorable: true`, so a reader that does not recognize the type skips it instead of refusing to load the whole session log. The legacy `follow-up-prompts/ready` type stays readable.

## [1.0.0] - 2026-11-23

First public release.

### Added

- Up to three follow-up instructions above the composer after every completed turn, generated from the turn's own user and assistant text on the session's provider.
- Click a chip to put the instruction in the draft, double-click it or press `↑` to send it immediately.
- Hover card with the full instruction and the rules of use.
- Sideways scrolling with edge arrows when the chips do not fit, `×` (revealed on hover) and `Esc` to hide the row for the current turn.
- English and Chinese display metadata, theme tokens only for colors.

### Changed

- Published under the public package name `dsh-follow-up-prompts` with the `engines.dsh` range `>=0.2.2-rc.5 <0.3.0`.
