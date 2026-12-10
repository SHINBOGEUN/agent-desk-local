
## Round 54 — Briefing polish after the first real MOYEOGO briefing

- The first briefing had the right shape (goal, next work, improvements with file:line and request sentences) but two flaws:
  - parts mixed 합니다 and 한다 styles, because three researchers' reports are assembled without another model call;
  - the improvements were theoretical (subset search for a friend group, Math.random idempotency keys, intermediate safe-integer overflow on KRW sums).
- LANGUAGE_NOTE (ko) now asks for the 합니다/습니다 style throughout.
- New researcher rule: report only problems that would really bite at the project's real inputs and scale, most harmful first; fewer findings is fine.
- The survey request asks for real-use problems in impact order and for documents that no longer match the code (the briefing itself found BUILD_PLAN.md out of date).

## Round 55 — Windows reading note fixed (from the MOYEOGO briefing events)

- The briefing run took 2 minutes; three researchers ran in parallel and all three reports were accepted (the Holder.turn fix holds).
- Tokens: about 665k in total over 27 model calls, but about 85% of input was cache reads; uncached input was about 95k and output about 8k.
- 14 of the researchers' commands were wasted: `rg -n "" file` exits 1 with no output, because Windows PowerShell drops an empty argument to a native program. Our own WINDOWS_NOTE recommended that form.
- Piping `rg ... | rg ...` in PowerShell turned Korean into `?` (settlement.ts messages), even though plain rg output was fine.
- WINDOWS_NOTE now says: read with rg alone, never piped; print a file with `rg -n . file`; use `rg -n -C 20 "word" file` for a part; never pass an empty pattern.

## Round 56 — Harness steps no longer pile up in the Codex app's thread list

- The user saw "Step: research. User request: ..." and "Step: classify ..." entries piling up in the Codex app's thread list, one per harness step.
- Threads already start with `ephemeral: true`, but this Codex build still lists them.
- CodexSession.close() now also calls `thread/archive` (5 s limit, errors ignored). It is skipped when AGENT_DESK_CODEX_KEEP_SESSIONS=1, the diagnostic mode that keeps sessions.
- New test: closing a session archives its thread (the fake app-server logs the archived id).
- Entries made before this change stay; archive or delete them in the Codex app.

## Round 57 — check/verify scripts count as verify commands; AI team draft

- The user asked whether "초안 만들기" in the team settings reads the project and writes role rules and skills. It did not: it is a rule-based starter (no model call). Role files come out as empty templates. MOYEOGO's `npm run check` was not detected as a verify command, so no verify skill was made either.
- Detection:
  - init now lists `check` and `verify` scripts.
  - When a `check` or `verify` script exists, the draft uses it alone (it usually runs types and tests together).
  - `detectVerify` (used when no verify command is configured) falls back to `npm run check` / `npm run verify` after `npm test`.
- AI team draft (`packages/service/src/team-draft.ts`):
  - One read-only lead session (the project's lead runtime, effort medium) reads the instruction files, docs, task notes and code.
  - It replies with JSON: up to 8 rules per role, up to 3 project skills (description with when / when not, a "Why:" line, steps, examples, trigger cases), and the sources it used.
  - It is told not to repeat AGENTS.md / CLAUDE.md (both runtimes read those already), not to invent policies, and to write Korean in the 합니다 style when the UI is Korean.
  - `parseTeamDraft` drops malformed entries.
  - `applyTeamDraft` writes only what the user picked:
    - skills first, through saveProjectFile (skill checks), with triggers.json;
    - then role files: rules go under "## Project rules", new skills are added to the frontmatter list, and a rule already in the file is not added twice.
  - Server endpoints: POST /api/project/team-draft and POST /api/project/team-draft/apply (refused while a run is active).
- UI: the Roles and Skills tabs of the team settings get an "AI 초안 만들기" bar.
  - The review list shows rules per role and skills with checkboxes; a skill can be expanded to its body; the sources are listed.
  - A skill that would replace an existing one starts unchecked. "선택한 항목 적용 (n)" writes the checked items.
  - The old button is renamed "기본 틀 만들기".
- Tests: 266 passing.
  - New service tests: parse, run without writing, apply passes the project checks, no duplicate rules, template fill.
  - A detectVerify `check` case.

## Round 58 — AI team draft knows what each role can do

- The first real draft (MOYEOGO) was grounded in the right files, but some rules did not fit the harness:
  - the lead was asked to route requests by docs/AI_WORKFLOW.md, split work across roles with a separate review, and write to PRODUCT_HISTORY.md and DECISIONS.md (the lead is read-only and picks only answer, build or investigate);
  - the verifier was told not to edit files (it is read-only already).
- The draft instructions now state each role's limits.
- They also list what the harness already does (verify after every build, an independent review, a restore point, run records), so no rules are written for those.
- A project's own agent roles and workflow are translated only where they fit the four roles.

## Round 59 — Investigation conclusion, readable answer, design-first to-do list

User feedback: investigation answers were hard to take in.
- They were three researchers' reports pasted together, so the same facts appeared in every section.
- The conclusion was buried, and file:line citations broke every sentence.
- The user also asked for design first: the harness should draft the plan as a to-do list, keep done and not done with checkboxes while developing, and show it on a page or popup.

**A. Conclusion step**
- After the researchers, one short lead turn (step "report", effort low) writes a `synthesis` report: `headline` (two or three sentences) and `next` (up to 5 `{title, request}`).
- It works only from the reports: it is told not to open files and to say each fact once.
- New report kind `synthesis`; AnswerReport gains optional `headline` and `next`.
- If the conclusion fails, the assembled reports stand and the run still completes.

**B. Investigation view**
- The result shows "한눈에 보기" (headline) and "다음에 할 일" (next steps).
- Each next step has "요청하기" (fills the composer) and "할 일에 추가" (adds it to the to-do list).
- "관점별 상세" (claims, with evidence in small mono) and "근거 파일" are folded.
- Research left the 계획·리뷰 tab (no duplicate).

**Design and to-do list**
- Storage: `packages/project/src/todo.ts` keeps `.agent-desk/todo.json`: goal, and items with id, title, detail (acceptance), request, phase, status todo/doing/done, runs and evidence.
- Operations:
  - add (skips duplicate titles), edit, remove;
  - replace (a re-design keeps status and runs for items with the same title, and keeps started items it dropped);
  - linkTodoRun (doing);
  - finishTodoRun (done only for a completed run; anything else stays doing).
- A copy is written to the vault as `specs/개발 계획.md` with checkboxes by phase, so the lead and builder see the plan in their notes list.
- Design: `packages/service/src/design.ts` runs one read-only lead session (effort medium).
  - It reads the goal and planning docs, the notes and the code, and replies with JSON phases and items (at most 6 phases and 40 items).
  - Each item is one buildable request with an acceptance condition. Items already built come back done with evidence.
  - It stays within the stated goal; a missing decision becomes its own item.
- Server:
  - GET/POST /api/project/todo (add, replace, edit) and POST /api/project/todo/design;
  - POST /api/runs accepts `todoId`: start links the run, and a completed finish checks the item off;
  - the note is rewritten on each change.
- UI:
  - a "할 일 n/m" button in the conversation header opens the 개발 계획 popup: goal, progress bar, next up, items by phase with a checkbox, a 진행 중 #run badge and 시작 (starts the item's request as a run);
  - expanding an item shows its request, evidence, runs and 삭제;
  - items can be added by hand;
  - "AI로 설계하기" / "다시 설계하기" takes an optional brief, then shows the draft to save or discard;
  - the start card gets a "설계부터 하기" block.
- Tests: 274 passing.
  - Conclusion: workflow test.
  - to-do: project tests.
  - design: service tests.
  - Server: a run from an item ends done, the note is written, edit and errors.

## Round 60 — Design and team draft submit through submit_report

- The first real design run failed with "The reply could not be read as a plan": the model's final text was not a single parseable JSON object, and the error said nothing more.
- The plan and the team draft now come through `submit_report`, like every other step. A malformed object is answered with the expected shape, so the model fixes it and sends it again.
- Nested lists sent as JSON strings are read back.
- The text reply is still the fallback; a fenced ```json block is read first.
- When nothing can be read, the error shows how the reply began, or that no reply came.
- Tests: 276 passing.

## Round 61 — MOYEOGO "정산 진행과 완료": why it went wrong

The run took 3 attempts (redo 2) and did what the user had asked it not to do.

**Causes**
1. Harness bug: the answer to "이 계획으로 구현을 시작할까요?" was only checked for "중지".
   - The user's conditions ("앱 쪽만, 서버 API·마이그레이션은 만들지 말 것, 이미 된 것은 근거만") were thrown away.
   - The requirements from classify still said "서버 정산 요청의 미완성 범위를 구현", so the harness sent the builder back until it wrote the server RPC and a migration.
2. Project state: `npm run check` already failed before any change, because of an outdated RPC test and Node module resolution.
   - Attempt 1 changed nothing and was sent back for it, with no hint that the failure was old.
   - The builder later fixed the test and tsconfig.
3. Attempt 3 ran in a new session, told to list "every file changed since the start of the task".
   - It listed `.agent-desk/*` (todo.json, role files, skills, notes) as changed files: git status showed them as uncommitted.
   - The harness never counts `.agent-desk/`, so G2 would have called these false claims with the redo limit already used.

**Fixes**
- `confirmPlan` may return `{ proceed, note }`. `planAnswer()` reads the answer:
  - 중지 / stop → stop;
  - 진행 / 네 / empty → go;
  - anything else → go with the text as the user's conditions.
- The conditions are added to the request for the build and the review (`userPlanNote`): they override the plan and the requirements, and an excluded requirement is reported "unverified" with the reason, not as a failure.
- The question now says conditions can be typed.
- G2 drops reported paths under `.agent-desk/`. The builder rules say to leave out `.agent-desk/` and files that were already uncommitted ("git status is not the list").
- When G3 fails and no file has changed yet, the redo reason says the check was already failing before the task and asks for the old cause.
- UI:
  - the attempts no longer list their files;
  - "변경된 파일" is folded with a count;
  - the question block says to answer in the composer instead of stopping.
- Tests: 279 passing.

## Round 62 — Setup docs run (MOYEOGO): the review earned its cost

- The request: setup docs so another PC can run the project, plus a phone test checklist.
- The first attempt passed `npm run check`, but the independent review found six real gaps:
  - `google-services.json` must go to `android/app/`;
  - `debug.keystore` is not in git, and a new signature cannot install over the old app;
  - JDK 17, ANDROID_HOME and adb were missing;
  - the Node minimum comes from the lockfile (22.13);
  - `npm run android` does not re-apply app.json to a committed `android/`;
  - the README had lost links nobody asked to remove.
- One redo fixed all six.
- Bug found: the warning for a detected verify command always said `npm test`, even when the harness ran `npm run check`. It now names the command that ran.

## Round 63 — Commit and push from the dashboard, with commit rules

The user wanted the harness to commit and push, with rules for messages: Korean only, and never say that Codex or Claude did it.

**Builder**
- The builder report gains an optional `commitMessage`.
- The builder gets the commit rules in its notes:
  - built-in rules by language (Korean: write in Korean, first line about 50 characters, body for why, no tool or model names, no Co-Authored-By or Generated-with lines);
  - then the project's own `config.commit.rules`.
- The builder is told not to run git add, commit or push itself.

**`packages/project/src/git-commit.ts`**
- `gitInfo`: branch, upstream, ahead and behind, and changed files.
  - It uses `-uall` and decodes quoted Korean paths.
  - Each file is flagged as a secret or a harness file (`.agent-desk/`).
- `commitFiles`: `git add` and `git commit --only -F -`, for exactly the chosen files.
  - It refuses secrets: .env*, except the example/sample/template files, keystore/jks/pem/p12/key, google-services.json, GoogleService-Info.plist, id_rsa/ed25519, service-account and credentials JSON.
- `pushBranch`: `git push`, or `push -u origin <branch>` when there is no upstream. `GIT_TERMINAL_PROMPT=0` keeps it from hanging.
- `cleanCommitMessage` drops attribution lines. `commitMessageProblems` refuses tool or model names (CLAUDE.md as a file name is fine) and, for Korean, a first line without Hangul.

**Config and server**
- New config block `commit: { language, rules, push }`.
- GET /api/project/git returns the state and the selected run's suggested message, cleaned.
- POST /api/project/commit validates the message, commits, pushes if asked, and is refused while a run is active.

**UI**
- A "커밋" button in the conversation header opens "커밋과 푸시":
  - branch and upstream;
  - project files checked;
  - `.agent-desk/` folded and unchecked;
  - secrets listed but not selectable;
  - the message prefilled from the run;
  - a "커밋 후 푸시" checkbox, then "커밋하고 푸시".

**Tests**: 284 passing (project git tests on a temp repo, a server endpoint test).

## Round 64 — To-do memo

- The user wanted to leave a memo on a to-do item (T7: implementation done, but the remote migration and the phone test remain).
- TodoItem has `note`. It is edited in the expanded item ("메모", 저장), shown under the item title, and written to the vault plan as a quote under the item.
- When a run started from an item finishes, its `unverified` list is added to the memo as "#<run> 확인 못 함:" (at most 5 lines, once per run), whether or not the run completed. What was left unchecked stays visible after the box is ticked.
- An item still in progress says how its last run ended (round 63 follow-up).
- Tests: 285 passing.

## Round 65 — changedFiles rule worded wrong (T8 run)

- Round 61 told the builder to leave out "files that were already uncommitted before you started".
- In the T8 run the builder edited docs/DECISIONS.md, which already had uncommitted changes, and left it out of changedFiles. G2 sent it back for one needless redo.
- The rule now says: list every file you touched in this task, even one that already had uncommitted changes (the harness compares contents, not git status); leave out only .agent-desk/ and files you did not touch.

## Round 66 — The user can drive alone: next actions, plan warnings, a guide, a readable result

The user wanted to stop relying on the chat to read results and decide next steps, and found results hard to take in ("구구절절 다 설명하는 느낌 말고").

**Next actions** (`nextActions` in model.ts; plain rules, no model call)
- A "다음 행동" bar under the outcome, most urgent first:
  - resume;
  - review findings or suggestions (opens the 계획·리뷰 tab);
  - a DB change note (any .sql or migrations/ file: check locally before applying remotely);
  - "확인 못 한 것 N개 할 일에 남기기";
  - commit (opens the commit dialog);
  - revert preview for a failed run with changes.
- Keeping unchecked items: the new todo op `run-note` (`noteRunInTodo`) adds them to the memo of the item the run belongs to, or creates "#<run> 남은 확인" with them.

**Plan warnings** (`planWarnings` in service)
- Plain rules: the file list is open ("조사 후 확정", empty, TBD); DB or server files are included; the scope is large (more than 5 requirements or more than 8 steps).
- They come first in the plan question as ⚠ lines. The question block shows them as a warning box, and the plan below scrolls.

**Readable build result** (`BuildResult`)
- 한 일: clamped to 3 lines, with 더 보기.
- 요구사항: a checklist with ✓ / ? / ✕ icons and a done count; one line each, and a click shows the evidence.
- 확인 못 한 것: the first sentence of each, 3 at most, then 더 보기. The per-requirement "Requirement R4 was reported as unverified" lines are dropped (the checklist shows them).
- Folded: "재작업 n회 · 지적 m건" (the first sentence of each finding with its file:line, via `shortReason`) and "세부 정보" (files, commands, restore point).
- Warnings: one small line.

**Help**
- A "도움말" button in the top bar opens a short guide by task (ko/en): starting, design and to-dos, asking, reading results, commit and revert, trouble.

**Tests**: 289 passing (`shortReason`, `nextActions`, `planWarnings`, `noteRunInTodo`).

## Round 67 — Commit messages came out in English (MOYEOGO runs #76–78)

- The user asked in the chat for a commit message. The lead classified it as an investigation, and the researcher wrote `Implement group settlement requests and transfer confirmations`.
- Cause: the commit rules went only to the builder (round 63), so the lead and the researcher never saw "write in Korean".
- The project memory also held "커밋 메시지를 사용자에게 먼저 보여 주고 승인받은 뒤 푸시합니다", but no role commits.
- Fixes:
  - every role gets the commit rules in its notes;
  - LEAD: a request to commit, push or write a commit message is "answer": write the message to the rules and point to the Commit button (the harness never runs git commit or push), reading no more than `git status` and `git diff --stat`;
  - the help says the same.
- Also seen: MOYEOGO has no `.agent-desk/config.json`, so no verify command is set (the harness falls back to `npm run check`).

## Round 68 — "메시지 제안" in the commit dialog

- When the commit dialog has no prefilled message (old runs, several runs' changes at once, a question run selected), "메시지 제안" writes one.
- Server: POST /api/project/commit/suggest gathers the project's runs since the last commit (`lastCommitTime`) that changed files, with their own commitMessage, and the `diffStat` of the chosen files (secrets left out, new files named).
- `suggestCommitMessage`:
  - one run with a valid message → that message, no model call;
  - otherwise one read-only lead turn (effort low) that does not open files and gets the runs, the diff summary and the commit rules;
  - the message comes through submit_report and is checked by `commitMessageProblems`, so an English subject is sent back for a fix.
- Tests: 292 passing.

## Round 69 — UX pass on the real dashboard (MOYEOGO data, built-in browser)

I opened the user's own dashboard in the desktop app's browser and read it with real runs.

**Seen**
- The chat repeated "프로젝트 파일을 바탕으로 답했습니다…" on every answer.
- Long requests filled the run title and the chat.
- Answers showed raw `**bold**`.
- One-step answers still drew a timeline and a "변경 파일 확인 통과" chip.
- The outcome reason of run #72 was a paragraph of file names.
- The to-do list kept every finished item at full size.
- The notes graph opened with run records and missing-link nodes, and the labels overlapped.

**Harness**
- Run #72 ended needs_review only because the builder listed files that an earlier run had changed. All requirements were done, and the review had fixed 7 findings.
- G2 now treats "listed but not changed" as a warning, not a redo. Only unreported changes send work back.
- The run brief gains "한 일:" (the builder summary), which also helps the project history.

**UI**
- Chat replies show what came out: the answer's gist or what the builder did, one sentence. Failures show the short reason.
- User bubbles are clamped to 4 lines, with the full text in the tooltip.
- The run title is 16px and 2 lines.
- The chat header loses the duplicate project button.
- A small Markdown renderer (`md.tsx`: headings, lists, bold, code, links, no HTML) is used for answers, the investigation headline, research summaries and the build summary.
- Answer runs start with the timeline folded and no gate chips.
- The outcome reason is cut to one sentence, with 더 보기.
- To-do:
  - a "다음 차례" card with its own 시작 / 다시 시작 button;
  - finished phases fold to one line with ✓;
  - finished items hide their detail.
- Notes graph: run records and missing links are off by default.

**Tests**: 293 passing.

## Round 70 — Design layer v3, "the review desk"

The user found the UI cheap-looking next to other AI tools. Plan, then build:

- Subject: a desk where one developer reviews what a small AI team did. The memorable thing is model identity (Codex teal, Claude violet); everything else stays quiet.
- Color: a warm graphite family (#141517 / #1a1b1e / #222326 / #26272b), warm white ink (#edece8), muted (#a3a19b).
  - Hue is kept for the two models and for status.
  - Selection, tabs and the primary button use ink, not a third accent color. This replaces the blue-gray SaaS dark and its periwinkle accent.
- Type: Pretendard Variable (jsDelivr) as the one UI family, JetBrains Mono for code and paths, tabular numbers for meta, tighter heading tracking.
- Structure: fewer boxes.
  - The run pane is one column of sections separated by space and hairlines.
  - The timeline, tabs and reply cards lose their card borders and shadows; only overlays float, with a soft shadow and a blurred backdrop.
  - Outcome, next-up and the question use a 2px left rule.
- Components:
  - buttons are quiet (outline or ghost), with one ink-filled primary;
  - status badges are a dot and a word instead of filled pills;
  - tabs are underlined;
  - checkboxes use the ok color.
- Tried and dropped: `font-feature-settings: "ss06"` drew boxed letters and digits with the fallback CJK font.
- Checked by screenshots of the result pane, the conversation and the to-do popup (fallback font in the container).

## Round 71 — Autopilot: hand over the to-do list end to end

The user wanted to give the whole plan and not approve, answer and commit at every step.

**Decisions** (`packages/server/src/autopilot.ts`)
- `autopilotAnswer`: the plan question gets "진행". Any other agent question gets "decide from the documents and code, take the safest and most reversible choice, and say what you chose".
- `commitFor`:
  - files: what the harness saw change (the last G2 `changed`), never secrets or `.agent-desk/`;
  - message: the builder's message, cleaned, if it passes the rules; otherwise the item title.
- `afterRun`: a completed run goes on. Needs review goes on only when the user allowed it. Failed, interrupted, needs-user or a user stop end the autopilot with a reason.

**Server loop**
- `startRun` takes hooks: `answer` replaces the person for questions, and `onFinish` runs after the active run is cleared.
- The autopilot takes the open items in order, starts each with its `todoId`, and after a completed run commits (and pushes, if chosen) through `commitFiles` / `pushBranch`. A commit or push failure stops it.
- Endpoints:
  - GET /api/autopilot;
  - POST /api/autopilot/start (refused while a run or an autopilot is active, or with no open items);
  - POST /api/autopilot/stop (after the current item, or now, which aborts the run).
- The state lives in memory; a server restart ends it.

**UI**
- In the to-do popup, "자동 진행: 남은 n개 항목을 순서대로 맡기기" opens options:
  - auto commit (on);
  - push (on);
  - go on after needs review (off);
  - a warning when uncommitted changes exist (they stay out of the autopilot commits).
- A banner above the conversation (polled every 3 s) shows the state, progress, the current item (click to open its run), "이번 항목 후 멈추기" / "지금 멈추기", and a log with commits and pushes.
- The help explains it.

**Tests**: 297 passing (decision helpers, and a server test where two items run one after another to done with no person answering).

## Round 72 — Autopilot to the end, chosen items, waiting out usage limits

**Go to the end** (`untilEnd`, on by default in the form)
- A run that does not complete (needs review, failed, interrupted, needs user) no longer stops the autopilot.
- `leftoverNote` writes an account to the item's memo:
  - status and the first sentence of the reason;
  - up to 3 review findings;
  - up to 3 unverified items;
  - "changes left uncommitted".
- The item stays in progress, and the next item starts.

**Chosen items**
- The form lists the open items with checkboxes (all checked, with select all / clear), and only those run.

**Usage limits**
- A run that ends with `failureType: 'limit'` puts the autopilot in `waiting`.
- `resumeTime` reads Codex's windows: it waits until every window at 95% or more has reset, plus 2 minutes. With no reading (Claude) it checks again in 30 minutes. It is never less than a minute or more than 8 days away.
- A timer then resumes the same run with `resumeOf`. If a manual run is active, it retries every minute.
- The banner shows "사용량 한도 · {time}에 이어서 진행" with "지금 이어하기" and stop.
- A server restart drops the wait: the state is in memory.

**Tests**: 301 passing (memo text, resume time, a failed item that is noted while the next one runs, a limit that waits and can be stopped).

## Round 73 — Supervisor and Telegram: ask the person only when needed, as numbered choices

**Supervisor** (`packages/service/src/supervisor.ts`)
- When an autopilot item ends needs_review, failed or interrupted, a read-only verifier session reads the run summary and decides: retry (with a note), accept, revert, or ask.
- An ask carries 2–4 numbered options, each mapped to retry / accept / revert / skip.
- Guards: at most 2 retries per item, then it must ask; accept is allowed only when `canAccept` passes (no failed checks); otherwise it becomes an ask.
- The decision and reason go into the to-do memo.

**Questions**
- Open questions wait in the autopilot state. The autopilot runs the other items, then stops with "질문 n개".
- Answering (dashboard buttons or Telegram) queues the chosen action and restarts the autopilot if it had stopped.
- `POST /api/autopilot/answer {question, choice}`.

**Telegram** (`packages/server/src/telegram.ts`)
- Long polling, no webhook or public address. Bot token in machine.json only.
- Linking: a one-time code; only the chat that sends it is accepted, other chats are ignored.
- Questions arrive with inline number buttons (or type the number). Also sends done / stopped / waiting-for-limit notices.
- Dashboard: a "텔레그램" button in the top bar (token → code → linked, test, unlink); the autopilot form gets "감독관" (default on).

**Tests**: 306 passing (decision parsing, supervisor ask → answer → retry completes, Telegram link and answer with a fake fetch).

## Round 74 — Telegram: progress on request and per item

- Send "상태" (also "진행", "진행상황", "현황", "/status") to the bot and it replies with:
  - the state and the count done;
  - the current item with its run number and minutes so far;
  - one line per chosen item with a mark (✅ ⏳ ⚠️ ❌ ⏸ ↩️ ⏭ ▫️) and the commit;
  - the waiting time for a limit, and the number of open questions.
- When an item ends, one silent line (`disable_notification`) arrives: mark, item, status, run, done n/total. Questions and done/stopped notices still ring.
- Entries now record `startedAt`.
- `statusText`, `itemDoneText` and `isStatusRequest` live in autopilot.ts.

**Tests**: 307 passing.

## Round 75 — Autopilot: at a Codex limit, ask whether Claude should continue

- The run-start fallback (Codex window ≥ 95% → Claude does Codex's roles) only helped new runs. A run that hit the limit mid-way made the autopilot wait for the reset, even with Claude available.
- Now on a limit failure the autopilot still schedules the resume at the reset. If a Codex window reads ≥ 95% and Claude is installed, it also asks once per item (dashboard and Telegram, numbered):
  1. Claude로 지금 이어서 하기 → resumes the same run now (the run start hands Codex's roles to Claude)
  2. {time}까지 기다렸다가 Codex로 하기 → keeps the scheduled resume
  3. 자동 진행 멈추기
- No answer means it waits as before. When the run resumes (by answer, "지금 이어하기" or the reset), the open limit question is closed so it does not block the queue.
- A second limit on the same item does not ask again; it just waits.

**Tests**: 308 passing (limit with Claude available → question → choice 1 → the same item completes).

## Round 76 — Telegram: questions of runs you started too

- A manual run's open question (the plan confirmation "진행 / 중지", or any question a role asks) now also goes to Telegram:
  - "팀이 답을 기다립니다 (실행 #n)", the question (cut at 2,800 characters, "전체는 대시보드에서"), the numbered options, and buttons.
- A tapped or typed number answers with that option. A typed sentence answers in words, like the dashboard's text box (conditions on a plan).
- Answering in the dashboard first leaves the Telegram buttons stale; a late tap gets "이미 답했거나 끝난 질문입니다".
- Routing: button ids `run…` go to the run; a bare number goes to the run's question if one is waiting, else to the autopilot.

**Tests**: 309 passing (run question → Telegram buttons → tapping 2 answers "pg" → the run completes).

## Round 77 — Telegram: a run you started reports how it ended

- Runs started from the dashboard (not the autopilot, which sends its own lines) send one message when they end:
  - mark, project, status, run number, and the request's first 80 characters;
  - the headline (investigations) or the builder's summary;
  - the reason when the run did not complete;
  - up to 3 next steps, and the count of unchecked items.
- `runDoneText` in autopilot.ts.

**Tests**: 309 passing (the manual-run Telegram test now also waits for the end message).

## Round 78 — Telegram end message lists the unchecked items

- The end message listed only the count of unchecked items ("대시보드에서 보기"). It now lists them (up to 5, 160 characters each), with "외 n개는 대시보드에서" past that.

**Tests**: 310 passing.

## Round 79 — Reviewer suggestions: fewer, and only ones that matter

- Seen on MOYEOGO #95 → #96 → #97: every run ended with 2–3 "optional" suggestions (shared constants, more unit tests, moving widths too). Sending them made another run that produced more of the same, so a finished to-do list never looked finished.
- Verifier prompt: at most 2 optional entries, only what a product user would notice or a real risk to later work. No polish (helpers, more tests for tested code, moving constants, renames). Empty is the normal result for solid work. Never suggest reversing a choice the user or this run made on purpose.
- Dashboard: blank suggestion lines are dropped.

**Tests**: 310 passing.

## Round 80 — Telegram as a chat

- A message that is not a number, "상태" or a command, sent while no question is waiting, becomes a request draft for the project of the most recent run:
  - "이 요청으로 실행할까요?" with "1. 보내기 / 2. 취소" buttons (a number typed also works);
  - 1 starts a run (language ko, the project's default team, like the autopilot), and replies "실행 #n을 시작했습니다".
- From there the run talks over Telegram as before: questions (plan confirmation, with words for conditions) and the end message.
- While a run or the autopilot is busy, the message is not queued: "진행 중입니다. 끝나면 다시 보내 주세요."
- "상태" while a manual run is going shows that run (number, request, whether the team waits for an answer).
- Not yet: choosing another project from Telegram, attaching images.

**Tests**: 311 passing (text → draft → tap 1 → run on the last project → end message).

## Round 81 — Top-bar usage refreshes by itself

- The Codex usage in the top bar was read once, when the page loaded. It now reads again every 2 minutes while the tab is visible, and right away when the tab becomes visible again. A failed read keeps the last value. The server already caches the reading for 20 seconds.

## Round 82 — Hand checks, project documents, review suggestions to the to-do list, Git state

**Hand checks** (`packages/project/src/checks.ts`, `web/src/checks.tsx`)
- Every finished run adds what it could not check (the builder's unverified lines, without per-requirement echoes) to `.agent-desk/checks.json`. A line still open or failed is not added twice (spacing and a final period are ignored).
- "직접 확인 n" in the chat header opens the list. It has three tabs: to check / did not work / done.
  - Each check can be marked works, did not work (with a note on what happened), or skip.
  - A failed check, or all failed ones together, becomes a fix request in the composer, with the notes and run numbers.
  - "지난 실행에서 확인 못 한 것 가져오기" back-fills from the last 200 runs.
- API: `GET /api/project/checks`; `POST /api/project/checks` with `{op: add | import | edit}`. At most 300 checks; finished ones are dropped first.

**Project documents** (`packages/project/src/docs.ts`, `web/src/docs.tsx`, `web/src/mermaid-view.tsx`)
- "문서" opens the project's Markdown files: the top level, then docs/, then the rest. Dot folders, node_modules, build, android and ios folders are skipped, with at most 400 files at depth 5.
- Rendered as React elements: headings, tables, task lists, quotes, code. Relative .md links open in the viewer.
- Mermaid fences are drawn by `mermaid` (new web dependency), loaded only when a diagram appears, with `securityLevel: 'strict'` and the dark theme.
- `GET /api/project/doc` reads only Markdown inside the project (real path checked), with a 1 MB limit.
- `scripts/update.ps1` now also installs when web/package.json is newer than the last install, so the new package arrives with the next update.
- CSP: style-src allows inline styles (Mermaid's SVG) and the two font hosts index.html already used. Before this, the Pretendard and JetBrains Mono stylesheets were blocked by the dashboard's own CSP.

**Review suggestions**
- Next to "선택한 n개로 다음 요청 쓰기":
  - "n개 할일에 추가" adds them under the phase "리뷰 제안", with the run number in the request;
  - "무시" folds them away for that run (remembered in the browser), with "다시 보기".

**Git state**
- A chip after the project picker shows the branch, "변경 n" (files not committed, harness files excluded), ↑ to push and ↓ behind. A tooltip gives the words.
- It refreshes every minute while visible, when the tab comes back, and when a run ends. It is hidden below 1320px.
- The chat header's 시작하기 and 팀 설정 편집 moved into a "⋯" menu, so the header stays one row.

**Fixes**: the autopilot banner no longer breaks when an older server sends no `questions`.

**Tests**: 315 passing (checks: dedupe, marking, back-fill and endpoints; docs: listing order, skipped folders, path escapes).

## Round 83 — The dashboard on a phone (Tailscale) and a generic app preview

**Phone access** (`packages/server/src/remote.ts`, `web/src/remote.tsx`)
- A second listener on the PC's Tailscale IPv4 address (100.64.0.0/10) only, never 0.0.0.0, on the dashboard's port.
  - It is off by default; "폰에서 보기" in the top bar turns it on.
  - It re-checks every minute, so it follows Tailscale coming up later or changing address.
- Pairing: the PC makes a one-time 8-character code. It is valid for 10 minutes and closes after 5 wrong tries. The phone enters it once and gets an HttpOnly, SameSite=Strict device cookie for a year. machine.json keeps only the SHA-256 of the token. Paired devices are listed with their last use and can be removed. Telegram is told when a new device pairs.
- Gates on that listener:
  - Host must be the Tailscale address or a MagicDNS name on the same port; Origin must match.
  - Without a valid device cookie, only the page shell and `POST /api/remote/pair` answer; every other API is 401.
  - POST still needs the CSRF token.
  - PC-only: folder browsing and picking, Telegram, the pairing endpoints, cloning, deleting history.
- The PC panel shows the address as text, a QR code and "텔레그램으로 보내기", plus the pairing code and the device list. The phone sees a pairing screen first.
- Narrow screens (≤760px):
  - the conversation and the result take turns behind a "대화 / 결과 #n" switch; tapping a reply opens its result;
  - panels are full screen; the language switch and brand label are hidden;
  - the composer uses 16px text so iOS does not zoom;
  - on the phone, a project is picked from the run history when none is saved.

**Preview** (`packages/project/src/preview.ts`, `packages/server/src/preview.ts`, `web/src/preview.tsx`)
- `config.preview { command, url? }` first. Otherwise detection:
  - Expo → `npx expo start`, with `REACT_NATIVE_PACKAGER_HOSTNAME` set to the Tailscale address when phone access is on;
  - Vite, Next, CRA, Astro, SvelteKit → the dev script (asked to listen on 0.0.0.0 only when phone access is on);
  - otherwise scripts.dev / scripts.start, then Django, Flask, or a static index.html.
  - The lock file picks npm, pnpm, yarn or bun.
- One preview process at a time. It runs with CI=1 and no colour, keeps the last 200 lines, and reads http(s)/exp URLs from the output. Stop kills the process tree (taskkill /T on Windows).
- The panel shows the status, command and source, and an Expo QR (with "Expo Go로 열기" on the phone). Web addresses come with their phone version (localhost → the Tailscale address) and a QR, plus the log tail. The button shows a dot while it runs.
- `web/src/qr.ts`: a dependency-free QR encoder (byte mode, level M, versions 1–10). Checked with OpenCV's WeChat decoder: 35 strings × 2 scales, all decoded.

**Tests**: 320 passing. Covered:
- Tailscale address pick and Host rules;
- pairing (one use, 5 tries, hash only);
- the phone listener end to end (401 before pairing, cookie after, PC-only 403, CSRF, Origin, device removal, turning off);
- preview detection, URL extraction, and start / show / stop over HTTP.

## Round 84 — Preview on a real Expo project (MOYEOGO)

- Seen on MOYEOGO:
  - with CI=1, Expo printed only `http://localhost:8081` and said Metro reloads were disabled;
  - so the panel offered the http address, which serves the manifest JSON, not the app;
  - the phone's browser and the scanned QR showed that JSON.
- The Expo plan now carries `exp://<Tailscale address>:8081` itself when phone access is on, and an exp:// plan address is always shown.
- The http address is hidden for Expo (round 83b).
- The preview no longer sets CI, so Metro keeps reloading on changes. stdin is closed, so nothing waits for keys. BROWSER=none keeps dev servers from opening a window.
- Still the user's side: Expo Go on the App Store has to support the project's SDK (MOYEOGO is on SDK 57), and Expo Go now asks to be logged in, both in the app and in the CLI.

## Round 85 — Preview port

- `config.preview.port` (1024–65535). `preview.command` is now optional, so the port can be set on its own for a detected project.
- Detection passes the port the way each tool takes it:
  - Expo `--port`, Vite/Astro/SvelteKit `--port`, Next `-p`;
  - CRA and unknown dev/start scripts `PORT`;
  - Django `runserver host:port`, Flask `--port`, http-server `-p`.
  - The expected address and the exp:// address follow the port.
- The preview panel has a port field: "이 포트로 저장" writes config.json through `setPreviewPort`, and "기본 포트로" removes it. A running preview says to restart when its command differs from the plan.
- The dashboard's own port is refused. Changing the port is PC-only.
- `GET /api/preview` adds `port` and `portChosen`.

**Tests**: 320 passing (save, use in the plan, refusals, reset).

## Round 86 — Supabase migrations applied by the harness (backup, checked transaction, rollback)

**The rule changes:** agents still never connect to a remote Supabase. The harness applies migrations itself, through the Supabase Management API (`POST /v1/projects/{ref}/database/query`). It uses the user's access token, which stays in machine.json; the dashboard takes it, and it never reaches a prompt or the SQL.

**Files a migration needs** (the team writes them; "팀에게 만들어 달라고 요청하기" drafts the request):
- `supabase/checks/<version>.sql`: one read-only SELECT returning a boolean `applied`;
- `supabase/rollback/<version>.sql`: undoes only that migration.

**Status** (`packages/server/src/supabase-db.ts`)
- Each migration is checked in order:
  1. the harness ledger `agent_desk.migrations` (created inside the first apply; anon/authenticated have no access);
  2. Supabase CLI history `supabase_migrations.schema_migrations`;
  3. the check file, run with `read_only`.
- Otherwise the state is "unknown". The project ref comes from `.env*` (`https://<ref>.supabase.co`), the CLI link, or the panel.
- A paused project (status ≠ ACTIVE_HEALTHY) is reported with how to resume it.

**Apply** (in order; earlier ones must be applied or marked first)
1. Backup to `<data>/db-backups/<ref>/<time>_<version>.json`. It holds what the migration touches: function definitions, and for each touched table its columns, policies, triggers and rows (up to 20,000 per table).
2. One transaction:
   - ledger DDL;
   - the migration, with its own BEGIN/COMMIT lines dropped (CONCURRENTLY and VACUUM are refused);
   - a DO block that raises when the check is not true;
   - the ledger row.
   A failed statement or check leaves the database unchanged.
3. "apply-pending" stops at the first failure. Results go to Telegram, silently.

**Rollback**
- Only the newest applied one in the ledger, and only with its rollback file.
- One transaction: the rollback SQL, then the check must be false; then `rolled_back_at` is set.

**Mark**
- Migrations applied by hand before can be recorded: those whose check passes, plus every unknown one up to a chosen version. They are then never run again.

**Dashboard**
- A "DB" button appears when supabase/migrations exists. The panel has ref and token setup, the status table (state, how it was known, check/undo files), "적용됨으로 표시", "n개 적용하기" with a plain confirmation, rollback on the newest, the action log and the backup list.
- The token is set on the PC only; status, apply and rollback also work from a paired phone.

**Tests**: 322 passing. With a fake Management API: token refusal, ref detection, unknown/pending states, ordering block, mark, backup then apply, a failing check changing nothing, rollback order and success, and the token never in SQL.

## Round 87 — The conversation header on one row

- With 문서, 미리보기 and DB added, the header wrapped into two rows and the "대화" title overlapped the to-do button.
- Now one row: 할 일, 직접 확인, 미리보기, 커밋, then "⋯". The menu holds 문서, DB (Supabase), 시작하기 and 팀 설정 편집. The redundant "대화" title is gone.

## Round 88 — Check SQL that ends in a comment

- The check is embedded as `(select applied from (<check>) ...)`. A check whose last line is a `-- comment` would comment out the closing parenthesis. It now sits on its own lines, and the final semicolon is removed even when a comment follows it. Test added.

## Round 89 — DB errors say what happened

- A failed backup query used to escape the apply step and reach the user as "internal error". It is now in the log ("the backup could not be taken, so nothing was applied: …") and goes to Telegram.
- Any other Supabase error in a DB action comes back as `502 Supabase: <message>`.
- First real run on MOYEOGO (myg): the checks show 1–24 applied and 25–31 not applied.

## Round 90 — DB status in three requests instead of thirty-three

- The DB panel took long to open on MOYEOGO. Status asked Supabase once per migration check (31) plus four history queries, one after another.
- Now:
  1. one query sees which history tables exist;
  2. only the existing ones are read;
  3. all checks go in one read-only `union all` query.
- If the batched query fails (one broken check), it falls back to one query per check, so the broken one is named.

## Round 91 — Migration 26 failed: "end;" inside function bodies was dropped

- MOYEOGO 202612020001 failed three times; 25 (202611260001) went in.
- Cause: `bodyOf` dropped every line that looked like transaction control, `end;` included. In PL/pgSQL bodies a lone `end;` closes the block, so CREATE FUNCTION failed. Every time the transaction rolled back, so nothing changed.
- Why 25 passed: its bodies close with `end; $$;` on one line, which the old pattern did not match.
- Now only top-level lines go: the scanner tracks dollar quotes, so `begin`/`end;` inside `$$…$$` or `$tag$…$tag$` stay.
- CONCURRENTLY and VACUUM are looked for outside bodies and string literals.
- Checked against MOYEOGO 25–31, migrations and rollbacks: only the top-level `begin;` and `commit;` lines are removed, and every `end;` is kept.

## Round 92 — A preview left running by an earlier dashboard

- Seen on MOYEOGO: after an update restarted the dashboard, the next preview exited at once with "Port 8089 is being used by another process". Expo Go spun on a server that was not answering.
- The preview now records its pid and port in `<data>/preview.json` and clears the record when it ends.
- On start, and when the dashboard starts listening, a leftover record is cleaned up:
  - the recorded process tree is stopped;
  - on Windows, also a node.exe still listening on that port, found through netstat and tasklist. Only node.exe is ever stopped.
- The log says so when it happened.

## Round 93 — A run left "running" after a restart

- Seen on MOYEOGO #137: the dashboard restarted while the run waited for its plan answer. The run showed "실행 중" for a day, although nothing ran (`/api/state` active: null).
- `recoverInterrupted` (mark stale "running" rows interrupted) was only called when the next run started. The dashboard now calls it when it starts listening. Such runs show as interrupted right away, with "이어하기".

**Tests**: 323 passing.
