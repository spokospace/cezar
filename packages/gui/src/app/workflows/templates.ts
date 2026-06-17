import type { FlowStep, FlowTrigger } from './actions';

/**
 * Starter templates shown in the "+ Flow" dropdown. Picking one prefills the
 * editor with a working starting point — beats staring at a blank flow.
 *
 * Templates are pure data. Skills referenced here must exist (or be added)
 * in the workspace's repo under `.ai/skills/<name>.md`; we list common ones
 * by convention but the user can edit any step before running.
 *
 * Decomposition matters: each step gets its own fresh token budget
 * (`autofix.tokenBudgetPerAttempt`, default 250k). A single mega-step that
 * tries to triage + analyze + fix + push + open PR will blow the budget on
 * anything non-trivial. The autofix template below mirrors the built-in
 * `autofixWorkflow` (packages/core/src/workflows/definitions/autofix.workflow.ts)
 * — five focused steps, each with a narrow read-only or write scope.
 */

/**
 * Shared step list for any flow that fixes a GitHub issue. Steps:
 *   1. verify-in-repo — read-only gate; stops cleanly on NO_ACTION_NEEDED
 *   2. root-cause     — read-only analysis
 *   3. fix            — edits files in the worktree
 *   4. open-pr        — commits, pushes, opens draft PR (emits PR_URL/PR_NUMBER markers)
 *   5. review-pr      — second agent comments on the resulting PR
 *
 * Each step references a skill that must exist at `.ai/skills/<name>.md` in the
 * workspace's repo. The skill body provides the actual instructions; the
 * `systemNotes` here is a per-step scaffolding hint (read-only vs write, what
 * the next step expects). Edit any step in the GUI before running.
 */
function autofixSteps(): FlowStep[] {
  return [
    {
      skill: 'verify-in-repo',
      argsTemplate:
        'Issue #{{input}} — verify whether this is a real, still-unfixed defect.\n\n' +
        '— EXISTING CEZAR PR ON THIS ISSUE (if any) —\n' +
        '{{existingCezarPr}}',
      stopChainIfContains: 'NO_ACTION_NEEDED',
      systemNotes:
        'This is the VERIFY gate. Read-only: do NOT edit files. Use only Read/Grep/Glob ' +
        'and read-only `git log`/`git diff`/`git show`/`git status`.\n\n' +
        'Step 0 — pre-check the marker: if the user message says `EXISTING CEZAR PR ON THIS ISSUE` ' +
        'and the line below it is non-empty and mentions a PR classified as `active`, this issue ' +
        'already has an open Cezar PR. Write `NO_ACTION_NEEDED` on a line by itself with a one-line ' +
        'reason like "PR #N already open (state: changes-requested) — operator should resolve there." ' +
        'Do NOT re-verify or re-fix. Only when the existing-PR line is empty, or its state is ' +
        '`merged` / `closed`, proceed with the normal verification below.\n\n' +
        'Decide quickly whether the issue describes a real, still-unfixed defect on the current ' +
        'branch — as opposed to expected behavior, something already fixed, or a usage error.\n\n' +
        'If no action is needed (already fixed / not a bug / out of scope), write `NO_ACTION_NEEDED` ' +
        'on a line by itself with a one-paragraph reason. The chain will stop cleanly.\n\n' +
        'Otherwise, write a short paragraph confirming it is a real defect with file/commit evidence.',
    },
    {
      skill: 'root-cause',
      argsTemplate:
        'Issue #{{input}} — find the root cause and propose the minimal fix.\n\n' +
        '— PREVIOUS STEP (verify-in-repo) said —\n' +
        '{{previousOutput}}',
      systemNotes:
        'This is the ANALYZE step. Read-only: do NOT edit files.\n\n' +
        'Produce: (1) a one-paragraph summary of the bug, (2) the file(s) that need to change, ' +
        '(3) the proposed minimal change. Keep it tight — the next step implements it.\n\n' +
        'End with `Status: blocked` on its own line if you cannot locate a confident root cause; ' +
        'the chain will stop and surface the failure instead of cascading into a hallucinated fix.',
    },
    {
      skill: 'fix',
      argsTemplate:
        'Issue #{{input}} — implement the fix per the analyzer brief below.\n\n' +
        '— PREVIOUS STEP (root-cause) said —\n' +
        '{{previousOutput}}',
      systemNotes:
        'This is the FIX step. Implement the minimal change EXACTLY as the analyzer described above. ' +
        'Do NOT invent your own root cause; if the brief is unclear or contradicts the repo, end with ' +
        '`Status: blocked` and explain what is missing.\n\n' +
        'Use Edit/Write to change files; run tests with Bash if needed to verify the change holds.\n\n' +
        'Do NOT commit, push, or open a PR — the next step handles that.\n\n' +
        'On the success path, end with `Status: ready` plus a one-paragraph summary of what you changed ' +
        'and which files were touched. On the blocked path, end with `Status: blocked` and a short reason ' +
        '— the chain will stop cleanly.',
    },
    {
      skill: 'open-pr',
      argsTemplate:
        'Issue #{{input}} — commit, push, and open a draft PR for the fix from the previous step.\n\n' +
        '— PREVIOUS STEP (fix) said —\n' +
        '{{previousOutput}}',
      // Default systemNotes (DEFAULT_STEP_NOTES) documents the PR_URL=/PR_NUMBER= marker
      // contract that the review-pr step needs — leave systemNotes unset to inherit it.
      // The skill itself emits `Status: blocked` when there are no changes to commit;
      // the flow runner recognises that marker and stops the chain cleanly.
    },
    {
      skill: 'auto-review-pr',
      argsTemplate:
        'Review PR #{{previousPullRequestNumber}} at {{previousPullRequestUrl}}.\n\n' +
        '— PREVIOUS STEP (open-pr) said —\n' +
        '{{previousOutput}}',
      systemNotes:
        'This is the REVIEW step. Read the PR diff and post a review comment on the PR. ' +
        'Be specific about blockers vs nits. Read-only: do NOT push further commits.\n\n' +
        'If `{{previousPullRequestNumber}}` is empty, the upstream open-pr step did not open a PR — ' +
        'end with `Status: blocked` and a one-line reason. Do not invent a PR number.\n\n' +
        'After posting the review, emit ONE final line so the issue\'s `cezar:pr-link` marker ' +
        'reflects the PR\'s new state:\n' +
        '  PR_STATE=review              ← clean review, no blockers\n' +
        '  PR_STATE=changes-requested   ← blockers found / changes needed\n' +
        '  PR_STATE=approved            ← LGTM\n' +
        'The marker is what later flow runs see when deciding "this issue already has a PR" — ' +
        'a stale `draft` marker would let a re-run hallucinate a fresh fix attempt.',
    },
  ];
}

export interface FlowTemplate {
  id: string;
  label: string;
  /** One-line description shown next to the label in the dropdown. */
  description: string;
  /**
   * Bump this whenever the template's `steps` / `triggers` change. Flows created
   * from this template record the version they were synced to; when this number
   * is higher, `/workflows` shows an "update available" badge + a Sync button.
   */
  version: number;
  build: () => {
    name: string;
    steps: FlowStep[];
    triggers: FlowTrigger[];
  };
}

export const FLOW_TEMPLATES: FlowTemplate[] = [
  {
    id: 'blank',
    version: 1,
    label: 'Blank flow',
    description: 'Start from scratch.',
    build: () => ({
      name: 'new flow',
      steps: [{ skill: '', argsTemplate: '{{input}}' }],
      triggers: [],
    }),
  },
  {
    id: 'fix-and-review',
    version: 1,
    label: 'Fix → Review PR (5 steps)',
    description: 'Decomposed autofix: verify → analyze → fix → open PR → review. Each step gets its own token budget.',
    build: () => ({
      name: 'fix github issue',
      steps: autofixSteps(),
      triggers: [],
    }),
  },
  {
    id: 'triage-and-label',
    version: 1,
    label: 'Triage → Label',
    description: 'Read an incoming issue and apply triage labels. Stops cleanly if no action is needed.',
    build: () => ({
      name: 'triage incoming',
      steps: [
        {
          skill: 'auto-triage',
          argsTemplate: 'Triage issue #{{input}}',
          stopChainIfContains: 'NO_ACTION_NEEDED',
        },
      ],
      triggers: [{ kind: 'issue.opened' }],
    }),
  },
  {
    id: 'on-label-fix',
    version: 1,
    label: 'Label trigger → Fix (5 steps)',
    description: 'Auto-fix any issue that gets the `auto-fix` label, using the decomposed verify → analyze → fix → open PR → review pipeline.',
    build: () => ({
      name: 'fix on label',
      steps: autofixSteps(),
      triggers: [{ kind: 'issue.labeled', label: 'auto-fix' }],
    }),
  },
  {
    id: 'spec-to-roadmap',
    version: 1,
    label: '1. Spec → RoadMap',
    description: 'rs-init → rs-prd → rs-roadmap. The roadmap step also opens a tracking Issue in the repo.',
    build: () => ({
      name: '1. Spec -> RoadMap',
      steps: [
        {
          skill: 'rs-init',
          argsTemplate: 'Issue #{{input}}',
        },
        {
          skill: 'rs-prd',
          argsTemplate:
            'Issue #{{input}}\n\n' +
            '— PREVIOUS STEP (rs-init) wrote/confirmed —\n' +
            '{{previousOutput}}',
        },
        {
          skill: 'rs-roadmap',
          argsTemplate:
            'Issue #{{input}}\n\n' +
            '— PREVIOUS STEP (rs-prd) wrote/confirmed —\n' +
            '{{previousOutput}}',
          systemNotes:
            'After writing the roadmap, open ONE GitHub tracking issue per slice from the ' +
            'roadmap\'s `## Backlog Handoff` table (`gh issue create`).\n\n' +
            'Each slice issue MUST:\n' +
            '  • Title: `[<Roadmap ID>] <Suggested issue title>` — e.g. `[S-07] Filter ' +
            'draft/private posts from public feed`. The `[S-NN]` / `[F-NN]` tag is the ' +
            'slice\'s stable visual key; downstream PR titles re-use it so a human (and ' +
            'GitHub search) can group an issue with all its PRs.\n' +
            '  • Label `auto-plan` so stage `2. Plan a Slice` auto-fires. Bootstrap the ' +
            'label once if missing: `gh label create auto-plan --color 0E8A16 || true`.\n' +
            '  • Body: `Change ID: <change-id>`, the slice\'s PRD refs + acceptance ' +
            'criteria, and a `## Next step` footer that names BOTH the skill command and ' +
            'the Cezar workflow that runs it, e.g.:\n' +
            '      ## Next step\n' +
            '      Run `rs-plan <change-id>` — in Koda this fires automatically as ' +
            'workflow **2. Plan a Slice** (trigger: label `auto-plan`); no manual run ' +
            'needed when automation is on.',
        },
        {
          skill: 'open-pr',
          argsTemplate:
            'Issue #{{input}} — commit the roadmap + spec files written by the previous steps, ' +
            'push, and open a draft PR so the artifacts land on main.\n\n' +
            'The PR MUST include:\n' +
            '  • Title: `[1/5] roadmap: <one-line scope summary>` — the `[1/5]` tag marks ' +
            'the pipeline stage. (This is the project-level spec PR — no `[S-NN]` slice ' +
            'tag; the per-slice PRs in later stages carry one.)\n' +
            '  • Body: first line `Closes #{{input}}`, then 2–4 line summary, then a list ' +
            'of the slice issues opened by rs-roadmap (extract their `#N` numbers from the ' +
            'previous step output), then the list of files added/changed.\n\n' +
            '— PREVIOUS STEP (rs-roadmap) said —\n' +
            '{{previousOutput}}',
        },
      ],
      triggers: [],
    }),
  },
  {
    id: 'plan-a-slice',
    version: 1,
    label: '2. Plan a Slice',
    description: 'rs-plan dla pojedynczego slice z roadmapy → open PR z planem.',
    build: () => ({
      name: '2. Plan a Slice',
      steps: [
        {
          skill: 'rs-plan',
          argsTemplate:
            'Issue #{{input}} — read the issue body, find the line ' +
            '"Run rs-plan <change-id>" (or similar), and plan that slice end-to-end.\n\n' +
            'READ: context/foundation/roadmap.md (locate the slice block by change-id), ' +
            'context/foundation/tech-stack.md, context/discovery/glossary.md (if exists), ' +
            'context/decisions/ (all ADRs, if any).\n\n' +
            'WRITE: context/changes/<change-id>/plan.md and ' +
            'context/changes/<change-id>/plan-brief.md per references/plan-template.md.\n\n' +
            'End with `Status: ready` on its own line when done, or `Status: blocked` ' +
            'with a one-line reason if the slice or required context is missing.',
          stopChainIfContains: 'Status: blocked',
        },
        {
          skill: 'open-pr',
          argsTemplate:
            'Issue #{{input}} — commit the plan files written by the previous step, push, ' +
            'and open a draft PR.\n\n' +
            'Extract the slice `change-id` from the previous step\'s output (it appears in ' +
            'the file paths `context/changes/<change-id>/plan.md` / `plan-brief.md`). ' +
            'Also read the slice\'s roadmap ID from the issue title — ' +
            '`gh issue view {{input}} --json title` starts with `[S-NN]` (or `[F-NN]`); ' +
            'use that tag as the title prefix (omit it if the title has none).\n' +
            'The PR MUST reference the slice explicitly:\n' +
            '  • Title: `[<S-NN>][2/5] plan: <one-line slice summary>` — slice tag + stage ' +
            'tag (e.g. `[S-07][2/5] plan: filter draft posts from feed`). The `[2/5]` tag ' +
            'is what auto-fires stage 3 on merge.\n' +
            '  • Body: first line `Change: <change-id>`, then `Refs #{{input}}` ' +
            '(NOT `Closes` — merging the plan PR must not auto-close the slice issue; ' +
            'the implementation PR will close it), then a 2–4 line summary of the plan, ' +
            'then list the files added, then a `## Next step` footer: `Merge this PR → ' +
            'Koda auto-fires workflow 3. Implement Slice on #{{input}}.`\n\n' +
            '— PREVIOUS STEP (rs-plan) said —\n' +
            '{{previousOutput}}',
        },
      ],
      // Stage 1 opens slice issues labeled `auto-plan`; that label fires this flow.
      triggers: [{ kind: 'issue.labeled', label: 'auto-plan' }],
    }),
  },
  {
    id: 'implement-slice',
    version: 1,
    label: '3. Implement Slice',
    description: 'rs-implement on a slice issue — reads plan.md from main, implements phase-by-phase (one commit per phase), opens code PR.',
    build: () => ({
      name: '3. Implement Slice',
      steps: [
        {
          skill: 'rs-implement',
          argsTemplate:
            'Issue #{{input}} — implement the slice end-to-end.\n\n' +
            'DISCOVER:\n' +
            '  • Read the issue body for the slice metadata: ' +
            '`gh issue view {{input}} --json body`.\n' +
            '  • Extract `Change ID: <change-id>` from the body.\n' +
            '  • READ the plan in full from main: ' +
            '`context/changes/<change-id>/plan.md`, `plan-brief.md`, `change.md`. ' +
            'These must already be merged to main — if the plan files are missing, end ' +
            'with `Status: blocked` and a one-line reason (plan PR not merged yet).\n' +
            '  • READ context anchors: `context/foundation/tech-stack.md`, ' +
            '`context/foundation/lessons.md` (if exists), all ADRs in ' +
            '`context/decisions/` (if any).\n\n' +
            'IMPLEMENT phase-by-phase per the plan\'s `## Phases` section. The ' +
            '`## Progress` block in `plan.md` is the single source of truth for execution ' +
            'state — read its contract in `.ai/skills/rs-plan/references/progress-format.md` ' +
            'before mutating it. For each phase, in order:\n' +
            '  1. Make the file changes that the phase describes (`src/...` etc., NOT the ' +
            'plan files themselves).\n' +
            '  2. Run any `#### Automated` success checks the plan listed for the phase ' +
            '(via Bash). On failure: stop, log the failure, end with `Status: blocked` and ' +
            'the failing command + last 20 lines of output. Do NOT push through a failed ' +
            'check.\n' +
            '  3. Update the `## Progress` section: mark this phase\'s rows `[x]`.\n' +
            '  4. Commit with message `feat(<change-id>): phase N — <one-line summary>` ' +
            'including both the source changes AND the updated `plan.md`.\n\n' +
            'Then update `change.md`: `status: implemented`, `updated: <today\'s date in ' +
            'YYYY-MM-DD>`. Commit as `chore(<change-id>): mark implemented`.\n\n' +
            'On the success path, end with `Status: ready` plus a one-paragraph summary: ' +
            'how many phases, files touched, automated checks run + pass/fail, any ' +
            'deviations from the plan with justification.\n\n' +
            'On the blocked path, end with `Status: blocked` and one short paragraph: ' +
            'which phase, what failed, what would unblock.\n\n' +
            'Do NOT push or open a PR — the next step handles that. Do NOT refactor ' +
            'unrelated code. Do NOT touch files outside the plan\'s declared file list ' +
            'unless the plan explicitly allows it.',
          stopChainIfContains: 'Status: blocked',
        },
        {
          skill: 'open-pr',
          argsTemplate:
            'Issue #{{input}} — push the implementation commits from the previous step ' +
            'and open a draft PR.\n\n' +
            'Extract the slice `change-id` from the previous step output (it appears in ' +
            'every commit message: `feat(<change-id>): phase N — ...`). Also read the ' +
            'slice\'s roadmap ID from the issue title — `gh issue view {{input}} --json ' +
            'title` starts with `[S-NN]` (or `[F-NN]`); use that tag as the title prefix ' +
            '(omit it if the title has none).\n\n' +
            'The PR MUST include:\n' +
            '  • Title: `[<S-NN>][3/5] feat: <one-line slice goal>` — slice tag + stage ' +
            'tag (e.g. `[S-07][3/5] feat: guard public feed against drafts`). The `[3/5]` ' +
            'tag auto-fires stage 4 (review) on open and stage 5 (archive) on merge.\n' +
            '  • Body: first line `Change: <change-id>`, then `Closes #{{input}}`, then ' +
            'a 2–4 line summary of the implementation, then a bullet list of phases ' +
            '(`Phase N — <summary>`) extracted from the plan, then the list of files ' +
            'touched (excluding plan.md / change.md updates), then a separate line ' +
            '`Automated checks: <N> passed` if any were run, then a `## Next step` ' +
            'footer: `Opening this PR auto-runs workflow 4. Code Review; merging it ' +
            'auto-fires 5. Archive Slice on #{{input}}.`\n\n' +
            '— PREVIOUS STEP (rs-implement) said —\n' +
            '{{previousOutput}}',
        },
      ],
      // Auto-fires when the stage-2 plan PR (`[2/5]`) is merged → implement.
      triggers: [{ kind: 'pr.merged', titlePattern: '[2/5]' }],
    }),
  },
  {
    id: 'code-review',
    version: 1,
    label: '4. Code Review (PR)',
    description: 'rs-impl_review methodology adapted for PR review — 6 dimensions, severity/impact split, verdict. Posts a single structured review comment + sets PR state.',
    build: () => ({
      name: '4. Code Review',
      steps: [
        {
          skill: 'rs-impl_review',
          argsTemplate:
            'Issue #{{input}} — review the open PR that closes this issue. Use the ' +
            'rs-impl_review methodology (six dimensions, severity × impact, three-way ' +
            'file classification, capped findings), adapted to a PR comment instead of a ' +
            'saved triage report. **No interactive triage**, no file edits — analyze and ' +
            'report only.\n\n' +
            '=== Step 1: Discover (read-only) ===\n' +
            '  • `gh pr list --state open --search "closes #{{input}}" --json ' +
            'number,headRefName,baseRefName,title,body,additions,deletions,changedFiles`\n' +
            '  • If zero results, `gh issue view {{input}} --json body` and grep the body ' +
            'for a `#NNN` PR link; verify with `gh pr view <N> --json state` (must be ' +
            'OPEN). If still nothing, emit `NO_PR_FOUND` and stop.\n' +
            '  • `gh pr diff <prNumber>` for the full diff (if >3k lines, sample by ' +
            'dimension and call out the truncation in the report).\n' +
            '  • Read the linked issue body for acceptance criteria + guardrails: ' +
            '`gh issue view {{input}} --json body`.\n' +
            '  • If the diff includes `context/changes/<change-id>/plan.md` or you can ' +
            'extract a `Change: <change-id>` line from PR body, read the plan in full ' +
            'from the PR head ref: `gh api repos/{owner}/{repo}/contents/' +
            'context/changes/<change-id>/plan.md?ref=<headRefName> --jq .content | ' +
            'base64 -d` (also try `plan-brief.md` and `change.md`).\n\n' +
            '=== Step 2: Three-way file classification ===\n' +
            'For every file in the diff, classify against the plan\'s file list:\n' +
            '  • **in plan AND diff** — verify intent matches plan description\n' +
            '  • **in diff NOT plan** — unplanned change; investigate why (scope creep? ' +
            'necessary side-fix? regression risk?)\n' +
            '  • **in plan NOT diff** — possibly missing; flag unless plan-brief marks it ' +
            'as a later phase\n' +
            'If no plan exists (e.g. plan-only PR or no `Change:` line), say so and ' +
            'review purely against the issue acceptance criteria.\n\n' +
            '=== Step 3: Six-dimension review ===\n' +
            'Each finding MUST cite `path:line` with evidence. Findings cap ≈10 — ' +
            'consolidate beyond. Default one fix per finding; two only on a genuine ' +
            'tradeoff (mark one `⭐ Recommended`).\n' +
            '  1. **Plan Adherence** — does the diff implement what the plan/issue said?\n' +
            '  2. **Scope Discipline** — anything in "What we are NOT doing" sneak in? ' +
            'Unrelated refactors?\n' +
            '  3. **Safety & Quality** — security (auth bypass, injection, data leak, ' +
            'secrets), reliability (races, error handling, retries), performance ' +
            '(N+1, unbounded loops), data-safety (destructive ops, irreversible writes).\n' +
            '  4. **Architecture** — fits the project\'s shape; no new layers/' +
            'abstractions without justification.\n' +
            '  5. **Pattern Consistency** — compare against 1–2 neighbor files; report ' +
            'only meaningful mismatches (don\'t nitpick style if the project has no ' +
            'enforced convention).\n' +
            '  6. **Success Criteria** — every acceptance criterion from the issue body ' +
            'has either a verified behavior change or a planned later phase. Flag any ' +
            '"blind signing" (criteria silently dropped).\n' +
            'Catch plan flaws too — if the plan itself proposed something unsafe or ' +
            'incomplete, flag it.\n\n' +
            '=== Step 4: Classify each finding ===\n' +
            '  • **Severity** (how bad if ignored): `CRITICAL` / `WARNING` / `OBSERVATION`\n' +
            '  • **Impact** (orthogonal — decision effort to resolve): `LOW` / `MEDIUM` / ' +
            '`HIGH`\n' +
            '  • **Dimension**: one of the six above\n\n' +
            '=== Step 5: Overall verdict ===\n' +
            '  • `APPROVED` — all six dimensions PASS, or at most 2 minor WARNINGs\n' +
            '  • `NEEDS_ATTENTION` — multiple WARNINGs or one non-critical FAIL\n' +
            '  • `REJECTED` — any CRITICAL FAIL\n\n' +
            '=== Output contract (step 2 will post verbatim) ===\n' +
            '  • One line `PR_URL=<url>`, one line `PR_NUMBER=<n>` so the living comment ' +
            'switches to the PR.\n' +
            '  • Block delimited by `===REVIEW===` … `===END REVIEW===` containing GFM:\n' +
            '    ```\n' +
            '    ## Verdict: APPROVED | NEEDS_ATTENTION | REJECTED\n' +
            '    \n' +
            '    | Dimension | Verdict |\n' +
            '    |---|---|\n' +
            '    | Plan Adherence | PASS \\| WARNING \\| FAIL |\n' +
            '    | Scope Discipline | … |\n' +
            '    | Safety & Quality | … |\n' +
            '    | Architecture | … |\n' +
            '    | Pattern Consistency | … |\n' +
            '    | Success Criteria | … |\n' +
            '    \n' +
            '    ## Findings (sorted CRITICAL → WARNING → OBSERVATION)\n' +
            '    \n' +
            '    ### F1 — <title>\n' +
            '    - **Severity**: CRITICAL | WARNING | OBSERVATION\n' +
            '    - **Impact**: LOW | MEDIUM | HIGH\n' +
            '    - **Dimension**: <one of six>\n' +
            '    - **Location**: <path:line>\n' +
            '    - **Detail**: <what and why, one short paragraph>\n' +
            '    - **Fix**: <one-line recommendation>\n' +
            '    \n' +
            '    (F2, F3, … cap ≈10)\n' +
            '    \n' +
            '    ## What looks good\n' +
            '    - <2–4 brief positives so the comment isn\'t purely negative>\n' +
            '    \n' +
            '    ## Unplanned files (in diff NOT in plan)\n' +
            '    - <list, or "none">\n' +
            '    \n' +
            '    ## Possibly missing (in plan NOT in diff)\n' +
            '    - <list, or "none">\n' +
            '    ```\n' +
            '  • End with `Status: ready` on its own line.\n\n' +
            'Read-only tooling only. Do NOT post a comment yet — step 2 handles posting. ' +
            'Do NOT edit files.',
          stopChainIfContains: 'NO_PR_FOUND',
        },
        {
          skill: 'post-review',
          argsTemplate:
            'Post the review from the previous step to PR #{{previousPullRequestNumber}} ' +
            '({{previousPullRequestUrl}}).\n\n' +
            '— PREVIOUS STEP (code-review) said —\n' +
            '{{previousOutput}}',
          systemNotes:
            'This is the POST step. Extract the markdown block delimited by ' +
            '`===REVIEW===` … `===END REVIEW===` from the previous output and post it as a ' +
            'single comment on PR #{{previousPullRequestNumber}} via ' +
            '`gh pr comment <N> --body-file <tempfile>` (write the block to a temp file ' +
            'first; do NOT inline a long body with quotes). Prepend the comment body with ' +
            'one header line `**[4/5] review · <S-NN>**` so the pipeline stage is obvious ' +
            'on the PR thread — read `<S-NN>` from the issue title (`gh issue view ' +
            '{{input}} --json title`, it starts with `[S-NN]`; drop the `· <S-NN>` part ' +
            'if the title has no such tag).\n\n' +
            'Then read the `## Verdict: <X>` line inside the block and map to the ' +
            '`cezar:pr-link` marker state — emit ONE of these on its own final line:\n' +
            '  PR_STATE=approved           ← `Verdict: APPROVED`\n' +
            '  PR_STATE=review             ← `Verdict: NEEDS_ATTENTION`\n' +
            '  PR_STATE=changes-requested  ← `Verdict: REJECTED`\n\n' +
            'If `{{previousPullRequestNumber}}` is empty or the `===REVIEW===` delimiters ' +
            'are missing, end with `Status: blocked` and a one-line reason. Do NOT invent ' +
            'a PR number. Do NOT edit any files.',
        },
      ],
      // Auto-fires when the stage-3 implementation PR (`[3/5]`) is OPENED → review.
      triggers: [{ kind: 'pr.opened', titlePattern: '[3/5]' }],
    }),
  },
  {
    id: 'archive-slice',
    version: 1,
    label: '5. Archive Slice',
    description: 'rs-archive after the slice is merged — moves the change folder into context/archive/, stamps change.md, closes the roadmap slice, opens a chore PR.',
    build: () => ({
      name: '5. Archive Slice',
      steps: [
        {
          skill: 'rs-archive',
          argsTemplate:
            'Issue #{{input}} — archive this slice (rs-implement → rs-impl_review → ' +
            'rs-archive). Read the issue body to extract `Change ID: <change-id>`.\n\n' +
            'GATE (verify the slice is actually done):\n' +
            '  • `gh issue view {{input}} --json state,closedAt` — must be CLOSED.\n' +
            '  • `gh pr list --search "closes #{{input}}" --state merged --json ' +
            'number,mergedAt,headRefName` — at least one merged PR closing this issue.\n' +
            '  • If either fails, end with `Status: blocked` and a one-line reason ' +
            '(e.g. "issue still open" or "no merged PR closing this issue yet"). Do ' +
            'NOT proceed.\n\n' +
            'EXECUTE per rs-archive contract:\n' +
            '  1. Read `context/changes/<change-id>/change.md` for `created:` field. ' +
            'Compute archive path: `context/archive/<created>-<change-id>/`.\n' +
            '  2. If `context/archive/<created>-<change-id>/` already exists, end with ' +
            '`Status: blocked` and a one-line reason. Do NOT overwrite.\n' +
            '  3. Stamp `context/changes/<change-id>/change.md` IN PLACE before the move:\n' +
            '       status: archived\n' +
            '       archived_at: <ISO-8601 UTC from `date -u +"%Y-%m-%dT%H:%M:%SZ"`>\n' +
            '       updated: <today YYYY-MM-DD>\n' +
            '     Leave `created` and `change_id` unchanged.\n' +
            '  4. `git mv context/changes/<change-id> context/archive/<created>-<change-id>` ' +
            '(preserves history). Fall back to `mkdir -p context/archive && mv` only if ' +
            '`git mv` errors, and log a warning.\n' +
            '  5. Best-effort roadmap closure (do NOT block on failure):\n' +
            '     • Read `context/foundation/roadmap.md`. Find the slice whose `Change ' +
            'ID` equals `<change-id>`.\n' +
            '     • In the `## At a glance` table, set the slice\'s Status cell to `done`.\n' +
            '     • In the slice body, rewrite `- **Status:** …` to `done`.\n' +
            '     • Append one bullet under `## Done` heading (create the heading if ' +
            'absent): `- <change-id> — <slice title> (closed by PR #<N>)`.\n' +
            '     • Bump roadmap frontmatter `updated: <today>`.\n' +
            '  6. Commit: `chore(archive): close <change-id>` (no body, single commit ' +
            'covering the rename + change.md stamp + roadmap update).\n\n' +
            'On success end with `Status: ready` and a one-paragraph summary: archive ' +
            'path, roadmap slice updated yes/no, PR(s) referenced. On blocked end with ' +
            '`Status: blocked` and reason. Do NOT touch files outside ' +
            '`context/changes/<change-id>/`, `context/archive/`, and ' +
            '`context/foundation/roadmap.md`.',
          stopChainIfContains: 'Status: blocked',
        },
        {
          skill: 'open-pr',
          argsTemplate:
            'Issue #{{input}} — push the archive commit from the previous step and open ' +
            'a draft PR.\n\n' +
            'Read the slice\'s roadmap ID from the issue title — `gh issue view {{input}} ' +
            '--json title` starts with `[S-NN]` (or `[F-NN]`); use that tag as the title ' +
            'prefix (omit it if the title has none).\n\n' +
            'The PR MUST include:\n' +
            '  • Title: `[<S-NN>][5/5] archive: <change-id>` — slice tag + stage tag ' +
            '(e.g. `[S-07][5/5] archive: filter-draft-posts`).\n' +
            '  • Body: first line `Change: <change-id>`, then `Refs #{{input}}` (NOT ' +
            '`Closes` — the slice issue is already closed by the implementation PR), ' +
            'then a one-line summary: "Move context/changes/<change-id>/ to ' +
            'context/archive/<created>-<change-id>/, stamp change.md as archived" + ' +
            '"roadmap slice closed" / "roadmap not updated" line.\n\n' +
            '— PREVIOUS STEP (rs-archive) said —\n' +
            '{{previousOutput}}',
        },
      ],
      // Auto-fires when the stage-3 implementation PR (`[3/5]`) is MERGED → archive.
      triggers: [{ kind: 'pr.merged', titlePattern: '[3/5]' }],
    }),
  },
];

/**
 * Resolve the template a flow was created from. Prefers the stored `templateId`;
 * falls back to matching the name the template produces — so flows created
 * before provenance existed still surface a version badge + Sync (the id gets
 * pinned on the first Sync).
 */
// Precomputed once at module load so the name-match fallback below never rebuilds
// every template's step arrays on each call (findTemplateForFlow runs per flow on
// every /workflows render). First definition wins, matching the old `.find` order.
const TEMPLATE_BY_BUILT_NAME: Map<string, FlowTemplate> = (() => {
  const m = new Map<string, FlowTemplate>();
  for (const t of FLOW_TEMPLATES) {
    const name = t.build().name;
    if (!m.has(name)) m.set(name, t);
  }
  return m;
})();

export function findTemplateForFlow(flow: { templateId?: string | null; name: string }): FlowTemplate | undefined {
  if (flow.templateId) {
    const byId = FLOW_TEMPLATES.find((t) => t.id === flow.templateId);
    if (byId) return byId;
  }
  return TEMPLATE_BY_BUILT_NAME.get(flow.name);
}

export interface FlowTemplateStatus {
  template: FlowTemplate;
  /** Current in-code template version. */
  current: number;
  /** Version this flow is synced to (0 when never recorded). */
  installed: number;
  /** True when the template has advanced past the flow's installed version. */
  outdated: boolean;
}

/** Template/version status for a flow, or null when it maps to no template. */
export function flowTemplateStatus(flow: {
  templateId?: string | null;
  templateVersion?: number | null;
  name: string;
}): FlowTemplateStatus | null {
  const template = findTemplateForFlow(flow);
  if (!template) return null;
  const installed = flow.templateVersion ?? 0;
  return { template, current: template.version, installed, outdated: template.version > installed };
}

/**
 * User-facing version range for the badge + Sync confirm. Pre-provenance flows
 * (installed 0) are shown as baseline `v1` — the single place that "null means
 * v1" convention lives, so badge text and the confirm dialog can't drift apart.
 */
export function displayTemplateVersions(status: FlowTemplateStatus): string {
  return `v${status.installed || 1} → v${status.current}`;
}
