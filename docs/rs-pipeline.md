# rs-skills pipeline in Koda

End-to-end recipe for building a feature in a target repo using the
[rs-skills](https://github.com/spokospace/rs-skills) catalog as Koda workflow
steps. Five named workflows chain a tracking issue → specs → roadmap → slice
issues → planned slices → implemented slices → reviewed code → archived slices.

> **Status of this guide.** The pipeline works today end-to-end with a mix of
> manual steps and label-driven auto-triggers. Section
> [Future automation](#future-automation) tracks what's needed to make the
> remaining `pull_request.merged` transitions auto-fire without a GitHub Action.

## Table of contents

1. [Hero diagram](#hero-diagram)
2. [Mapping rs-skills → Koda workflows](#mapping-rs-skills--koda-workflows)
3. [Stage-by-stage details](#stage-by-stage-details)
4. [Per-slice lifecycle](#per-slice-lifecycle)
5. [Human gates](#human-gates)
6. [Issue-closing convention](#issue-closing-convention)
7. [Why not split phases into separate issues](#why-not-split-phases-into-separate-issues)
8. [What does **not** work inside Koda](#what-does-not-work-inside-koda)
9. [Backend selection (claude-cli vs anthropic-api)](#backend-selection-claude-cli-vs-anthropic-api)
10. [Tokens / budget](#tokens--budget)
11. [Auto-trigger chaining (today)](#auto-trigger-chaining-today)
12. [GitHub App + webhook setup](#github-app--webhook-setup)
13. [GitHub Action: stage-bump on PR merge](#github-action-stage-bump-on-pr-merge)
14. [Future automation](#future-automation)
15. [Troubleshooting](#troubleshooting)
16. [File locations](#file-locations)

---

## Hero diagram

```
                          ┌─────────────────────────────────────────────────────────────┐
                          │                       rs-skills chain                        │
                          │  rs-init → rs-prd → rs-roadmap → rs-plan → rs-implement →    │
                          │                     rs-impl_review → rs-archive               │
                          └─────────────────────────────────────────────────────────────┘
                                                       ▼  wrapped in Koda workflows + open-pr

           [tracking issue]                                    👤 = human gate (review + merge)
                 │
                 ▼
   ┌──────────────────────────┐
   │ 1. Spec → RoadMap        │   reads:    issue body
   │ (rs-init + rs-prd +      │   writes:   context/foundation/{tech-stack,prd,roadmap}.md
   │  rs-roadmap + open-pr)   │   creates:  PR with the artifacts
   └──────────┬───────────────┘   creates:  N slice issues (#41, #42, …)
              │
              ▼  👤 merge spec PR ─────────────────► main now has roadmap.md
              │
              ▼  (per slice issue, e.g. #41)
   ┌──────────────────────────┐
   │ 2. Plan a Slice          │   reads:    issue body, roadmap.md, tech-stack.md, ADRs
   │ (rs-plan + open-pr)      │   writes:   context/changes/<change-id>/{plan,plan-brief,change}.md
   └──────────┬───────────────┘   creates:  PR `plan(<change-id>): …` (Refs #41)
              │
              ▼  👤 merge plan PR ─────────────────► main now has plan.md
              │
              ▼
   ┌──────────────────────────┐
   │ 3. Implement Slice       │   reads:    plan.md, change.md, tech-stack.md, lessons.md
   │ (rs-implement + open-pr) │   writes:   src/… (per-phase commits) + Progress in plan.md
   └──────────┬───────────────┘   creates:  PR `feat(<change-id>): …` (Closes #41)
              │
              ▼  (no merge yet)
              │
   ┌──────────────────────────┐
   │ 4. Code Review (PR)      │   reads:    code PR diff + merged plan.md + issue body
   │ (rs-impl_review +        │   writes:   comment on code PR with 6-dim review
   │  post-review)            │   updates:  cezar:pr-link marker on issue → PR_STATE
   └──────────┬───────────────┘
              │
              ▼  👤 merge code PR ─────────────────► #41 auto-closes via "Closes #41"
              │
   ┌──────────────────────────┐
   │ 5. Archive Slice         │   reads:    closed slice issue, change.md
   │ (rs-archive + open-pr)   │   writes:   git mv changes/<id> → archive/<created>-<id>
   └──────────┬───────────────┘   updates:  roadmap.md (slice → done)
              │                   creates:  PR `chore(archive): close <change-id>` (Refs #41)
              ▼  👤 merge archive PR ──────────────► slice fully closed
```

---

## Mapping rs-skills → Koda workflows

| #  | Template label          | rs-skills used                              | Input (issue)                                   | Output                                                                                                            |
| -- | ----------------------- | ------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1  | **1. Spec → RoadMap**   | rs-init + rs-prd + rs-roadmap + open-pr     | the project's tracking issue                    | PR with `tech-stack.md`, `prd.md`, `roadmap.md`, READMEs **and** N slice issues opened on GitHub                   |
| 2  | **2. Plan a Slice**     | rs-plan + open-pr                           | one slice issue (e.g. `#41`)                    | PR with `context/changes/<change-id>/{plan,plan-brief,change}.md`                                                  |
| 3  | **3. Implement Slice**  | rs-implement + open-pr                      | same slice issue (after plan PR merged)         | PR with the actual code — one commit per plan phase                                                               |
| 4  | **4. Code Review (PR)** | rs-impl_review + post-review                | same slice issue (after implementation PR opened) | Structured review comment on the implementation PR + `PR_STATE` marker on the issue                              |
| 5  | **5. Archive Slice**    | rs-archive + open-pr                        | same slice issue (after implementation PR merged) | PR with `git mv context/changes/<id> context/archive/<created>-<id>`, `change.md` stamped `archived`, roadmap slice closed (best-effort) |

---

## Stage-by-stage details

Each subsection answers: **What do I do? What does the workflow do? What lands?**

### 1. Spec → RoadMap

**You do:**
1. Open a tracking issue in the target repo describing the project / sub-project.
   Title should name the high-level goal (e.g. *"Build a community sauna booking
   system"*). Body is your free-form description of the problem and constraints.
2. In Koda: `/workflows → + Flow ▾ → 1. Spec → RoadMap` (only on first use, to
   instantiate the flow from the template).
3. Open the flow's detail page, click **Run on issue**, enter the tracking
   issue number.

**Workflow does:**
- **Step 1 — rs-init**: detect the stack from the repo (`tech-stack.md`),
  scaffolds `context/` directory tree, opens stack questions (degraded — agent
  picks defaults since `AskUserQuestion` is unavailable in Koda).
- **Step 2 — rs-prd**: drafts a PRD from the tracking issue body
  (`context/prd/prd.md`).
- **Step 3 — rs-roadmap**: derives N atomic vertical slices and writes
  `context/foundation/roadmap.md`. **Also** opens one GitHub issue per slice
  (the agent calls `gh issue create` for each slice).
- **Step 4 — open-pr**: commits all generated files and opens one draft PR
  titled `roadmap: <scope summary>`. Body lists the slice issues opened in
  step 3.

**Lands on merge:**
- `context/foundation/tech-stack.md`
- `context/prd/prd.md`
- `context/foundation/roadmap.md`
- `context/discovery/`, `context/prd/`, `context/foundation/`, `context/changes/` READMEs

**On GitHub after run:** N new slice issues like *"[Security] Filter
draft/private posts…"* — each with `Change ID: <slug>`, PRD refs, acceptance
criteria, "Next step: Run rs-plan…" footer.

### 2. Plan a Slice

**You do:**
1. **First merge** the spec→roadmap PR so `roadmap.md` lives on `main`.
   (Without this, rs-plan blocks with `Status: blocked` — missing context.)
2. Open a slice issue (e.g. `#41`) — it already has all the slice metadata.
3. In Koda: `/workflows → + Flow ▾ → 2. Plan a Slice` once, then **Run on
   issue** with the slice issue number.

**Workflow does:**
- **Step 1 — rs-plan**: reads `roadmap.md` (locates the slice block by Change
  ID), `tech-stack.md`, `glossary.md`, ADRs in `context/decisions/`. Writes
  `context/changes/<change-id>/plan.md` (phases, decisions, scope, "What we are
  NOT doing"), `plan-brief.md`, `change.md` (with `status: planned`). Ends with
  `Status: ready` or `Status: blocked` if something needed is missing.
- **Step 2 — open-pr**: commits + pushes + opens draft PR
  `plan(<change-id>): <summary>`. Body has `Change: <change-id>`, **`Refs #N`**
  (not `Closes` — leaves the slice issue OPEN for the next stage), short
  summary, file list.

**Lands on merge:**
- `context/changes/<change-id>/plan.md`
- `context/changes/<change-id>/plan-brief.md`
- `context/changes/<change-id>/change.md`

### 3. Implement Slice

**You do:**
1. **Merge** the plan PR from stage 2 so `plan.md` is on `main`.
2. Same slice issue (e.g. `#41`), in Koda: **Run** `3. Implement Slice`.

**Workflow does:**
- **Step 1 — rs-implement**: reads merged `plan.md` (in full), `change.md`,
  `tech-stack.md`, `lessons.md` (if exists), ADRs. Implements phase-by-phase:
  for each phase — make the file edits, run `#### Automated` checks the plan
  listed (via Bash), update the `## Progress` block in `plan.md`, commit
  `feat(<change-id>): phase N — <summary>` including code + Progress update.
  On a failed automated check → `Status: blocked`, do not push through.
  Final step: stamp `change.md` with `status: implemented`, commit
  `chore(<change-id>): mark implemented`.
- **Step 2 — open-pr**: pushes, opens draft PR
  `feat(<change-id>): <slice goal>`. Body has `Change: <change-id>`,
  **`Closes #N`** (this PR is the one that closes the slice on merge), phase
  list, file list, `Automated checks: N passed`.

**Lands on merge:**
- All `src/…` changes implementing the slice
- Updated `plan.md` (with `## Progress` fully `[x]`)
- Updated `change.md` (`status: implemented`)

### 4. Code Review (PR)

**You do:**
1. Code PR from stage 3 is OPEN (do NOT merge yet — review runs against the
   open PR).
2. Same slice issue (e.g. `#41`), in Koda: **Run** `4. Code Review (PR)`.

**Workflow does:**
- **Step 1 — rs-impl_review** (read-only): finds the open PR via
  `gh pr list --search "closes #41"`. Fetches `gh pr diff`, the merged
  `plan.md`, the issue body. Three-way classifies every changed file
  (*in-plan-AND-diff* / *in-diff-NOT-plan* / *in-plan-NOT-diff*). Reviews
  across the rs-impl_review six dimensions — *Plan Adherence*,
  *Scope Discipline*, *Safety & Quality*, *Architecture*, *Pattern
  Consistency*, *Success Criteria*. Each finding cites `path:line` and gets a
  Severity (CRITICAL / WARNING / OBSERVATION) × Impact (LOW / MEDIUM / HIGH)
  classification. Emits a `===REVIEW===…===END REVIEW===` block with overall
  verdict `APPROVED | NEEDS_ATTENTION | REJECTED` and findings capped at ~10.
- **Step 2 — post-review**: extracts the block, posts it as one comment on the
  code PR via `gh pr comment --body-file`. Maps verdict to `PR_STATE` marker
  on the slice issue (`approved` / `review` / `changes-requested`).

**Lands on the code PR:** one structured review comment.
**Lands on the slice issue:** updated `cezar:pr-link` marker with PR state.

### 5. Archive Slice

**You do:**
1. **Merge** the implementation PR from stage 3. GitHub auto-closes the slice
   issue (via `Closes #N`).
2. Same slice issue (now CLOSED), in Koda: **Run** `5. Archive Slice`.

**Workflow does:**
- **Step 1 — rs-archive**: gates — issue must be CLOSED and have at least one
  MERGED PR closing it; else `Status: blocked`. Reads `change.md` for the
  `created:` date, computes archive path
  `context/archive/<created>-<change-id>/`. Stamps `change.md` with
  `status: archived`, `archived_at`, `updated`. Runs
  `git mv context/changes/<change-id> context/archive/<created>-<change-id>`.
  Best-effort: in `roadmap.md`, flips the slice status to `done` and appends an
  entry under `## Done`. One commit: `chore(archive): close <change-id>`.
- **Step 2 — open-pr**: opens PR `chore(archive): close <change-id>`. Body
  has `Refs #N` (issue already closed), summary of moved files, roadmap update
  status.

**Lands on merge:** archived slice folder + closed roadmap row.

---

## Per-slice lifecycle

Concrete timeline for ONE slice (e.g. `#18 — fix-translation-draft-leak`):

| Step | Who   | Action                                          | Resulting artifact      |
| ---- | ----- | ----------------------------------------------- | ----------------------- |
| 1    | 🤖    | Plan a Slice on #18                             | Plan PR #24             |
| 2    | 👤    | Merge plan PR #24                               | `plan.md` on `main`     |
| 3    | 🤖    | Implement Slice on #18                          | Code PR #25             |
| 4    | 🤖    | Code Review (PR) on #18                         | Comment on PR #25       |
| 5    | 👤    | Read review comment, push fixes if needed       | (optional re-review)    |
| 6    | 👤    | Merge code PR #25                               | Code on `main`, #18 closed |
| 7    | 🤖    | Archive Slice on #18                            | Archive PR              |
| 8    | 👤    | Merge archive PR                                | Slice fully archived    |

---

## Human gates

The pipeline is **gated by humans at every transition that requires merging a
PR**. Each gate is a deliberate review point — not a Koda limitation but the
design: a human confirms the artifact is good before the next agent acts on it.

| # | Gate                                | Why it's a gate                                                                                                                  |
| - | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 0 | **Pick a tracking issue**           | Decide which problem/feature to start. Open an issue or label an existing one to trigger spec-to-roadmap (manual or auto-label). |
| 1 | **Merge spec-to-roadmap PR**        | Review the generated `roadmap.md` + `tech-stack.md` + `prd.md` before slicing into N issues drives downstream work for weeks.    |
| 2 | **Merge plan-a-slice PR**           | Review the slice's `plan.md` (phases, decisions, scope, "What we are NOT doing") before the agent commits to code.               |
| 3 | **Merge implement-slice PR**        | Code review the actual implementation diff. Optionally use the `code-review` workflow to draft the review for you.               |
| 4 | **Decide when to archive**          | Run Archive Slice on the closed slice issue once you're sure the implementation is settled. Some teams batch this monthly.       |
| 5 | **Merge archive-slice PR**          | Confirm the `git mv` to `context/archive/` + roadmap closure update. Lightweight gate, often a fast approve.                     |

Why these can't be auto-merged:

- A bad `roadmap.md` propagates to every slice. The first merge is the most
  consequential.
- A bad `plan.md` wastes the implementation budget. Reviewing the plan catches
  problems before they cost code.
- Code review is the standard quality gate; it's where you verify the diff
  actually matches the plan and the issue's acceptance criteria.

---

## Issue-closing convention

Only ONE PR per slice should close the slice issue: the **implementation PR**
(opened by `3. Implement Slice`). Earlier-stage PRs reference the issue but
must not close it:

- `2. Plan a Slice` PR body uses `Refs #N`, not `Closes #N`. Merging the plan
  PR must leave the slice issue OPEN so `implement-slice` and `code-review` can
  still run against it.
- `3. Implement Slice` PR body uses `Closes #N`. When that PR is merged, GitHub
  auto-closes the slice issue and the slice is done.
- `5. Archive Slice` PR body uses `Refs #N` (issue already closed; archive PR
  doesn't reopen-and-close it).

If you see a slice issue close one second after merging a plan PR, the template
regressed — check `templates.ts` for a stray `Closes #` in the plan-a-slice
`open-pr` argsTemplate.

---

## Why not split phases into separate issues

rs-plan groups work into **phases** (Phase 1, Phase 2, …) inside `plan.md`. In
the rs-skills model these are **internal commits** within a single
implementation PR, not separate GitHub issues. The atomic unit of GitHub work
is the slice issue. Phases become commits during `rs-implement`.

Rule of thumb:

- `complexity: LOW` (1–3 phases) → one PR with all phases as commits. The
  default and most common case.
- `complexity: MEDIUM` → still one PR; rs-implement just takes longer.
- `complexity: HIGH` (5+ phases) → usually a sign the slice was too big and
  should be re-sliced in `rs-roadmap`, not split per-phase. If unavoidable, run
  `Implement Slice` once per phase by adjusting the rs-implement args
  (`<change-id> phase N`).

---

## What does **not** work inside Koda

The rs-skills are designed for an interactive Claude Code session. They use
tools that Koda does NOT expose to agents — `AskUserQuestion`, `Agent`
(parallel subagent split), `TaskCreate` / `TaskUpdate` / `TaskList` /
`TaskGet`. The skills generally degrade gracefully (the agent picks sensible
defaults instead of asking), but some specific features won't fire:

- **rs-plan**: no clarifying questions; the agent commits to the most plausible
  reading of the issue.
- **rs-implement**: no manual-test gates between phases; the agent commits each
  phase and moves on. The `## Progress` section in `plan.md` is still updated.
- **rs-impl_review**: no parallel subagent split (plan-drift agent +
  safety-quality agent become one sequential pass); no interactive triage of
  findings (the review comment IS the report).

If a degraded path produces a bad result, override behavior via the step's
`systemNotes` in the template — see existing templates for examples.

---

## Backend selection (claude-cli vs anthropic-api)

Koda has two execution paths for agent steps:

- **`anthropic-api`** — handled by the in-process cron dispatcher in the GUI
  process. Uses `ANTHROPIC_API_KEY` and bills per token. Default backend.
- **`claude-cli`** — handled by a self-hosted `@cezar/runner` daemon that
  shells out to your local `claude` CLI (logged into a Claude Pro / Max
  subscription). Subscription path; no per-token billing.

Without a backend hint on the job, the in-process dispatcher and any
self-hosted runner **race** for the claim (because `required_backend` defaults
to `null`, and both claim queries accept null). The dispatcher tends to win
when the runner is busy with other workspaces' sync jobs.

To pin all flow jobs in a workspace to `claude-cli`, set the workspace config:

```sql
update workspaces
   set config = jsonb_set(coalesce(config, '{}'::jsonb),
                          '{workflow,defaultBackend}', '"claude-cli"', true)
 where id = '<workspace-id>';
```

(Or PATCH `workspaces.config.workflow.defaultBackend = 'claude-cli'` via
Supabase REST.) `runFlowOnIssue` reads this and stamps `required_backend` on
the inserted job — the dispatcher then refuses it and only the runner can
claim it.

For a self-hosted runner, register it at `/settings/runners` and run:

```bash
CEZAR_RUNNER_URL=http://localhost:3000 \
CEZAR_RUNNER_TOKEN=<token-shown-at-registration> \
node packages/runner/dist/cli.js start --backends claude-cli --concurrency 3
```

Watch its log for `[runner] starting — kind=self-hosted backends=claude-cli`.

---

## Tokens / budget

Each step gets its own `autofix.tokenBudgetPerAttempt` (workspace setting,
default 250k). Multi-step pipelines accumulate — e.g. `1. Spec → RoadMap` is
four steps so roughly 4 × 250k = up to 1M tokens across the chain.

Raise the per-step ceiling at `/settings → Autofix → Token budget per
attempt`. Practical recommendations:

| Workflow              | Recommended per-step budget                    |
| --------------------- | ---------------------------------------------- |
| 1. Spec → RoadMap     | 500k–1M (rs-prd + rs-roadmap are heavy)        |
| 2. Plan a Slice       | 250k–500k                                      |
| 3. Implement Slice    | 500k–1M (reads plan + writes code + runs tests)|
| 4. Code Review (PR)   | 250k–500k                                      |
| 5. Archive Slice      | 100k–250k (mostly mechanical)                  |

When a step throws `token budget exceeded`, raise the ceiling and re-run.

---

## Auto-trigger chaining (today)

Koda's webhook receiver (`POST /api/github/webhook`) supports **two** trigger
kinds today (see `webhook/route.ts:301-306`):

- `issue.opened` — fires when an issue is created.
- `issue.labeled` — fires when a specific label is added.

Chain workflows by having each one's `open-pr` step (or a dedicated final
step) add the label that triggers the next workflow.

```
[tracking issue + label "auto-roadmap"]
            │
            ▼
1. Spec → RoadMap     trigger: issue.labeled "auto-roadmap"
                      → creates slice issues with label "auto-plan"
            │
            ▼  (auto)
2. Plan a Slice       trigger: issue.labeled "auto-plan"
                      → opens plan PR; removes "auto-plan"
            │
            ▼  ← HUMAN: merge plan PR + add label "auto-implement"
3. Implement Slice    trigger: issue.labeled "auto-implement"
                      → opens code PR; adds label "auto-review"
            │
            ▼  (auto)
4. Code Review (PR)   trigger: issue.labeled "auto-review"
                      → posts review comment; removes "auto-review"
            │
            ▼  ← HUMAN: merge code PR + add label "auto-archive"
5. Archive Slice      trigger: issue.labeled "auto-archive"
                      → opens archive PR
            │
            ▼  ← HUMAN: merge archive PR
        [slice fully archived]
```

The `pull_request.merged` event is NOT in the supported trigger set today
(see [Future automation](#future-automation)). The "merge → next label" hop
is currently either manual or runs from a GitHub Action you add to the target
repo — see [GitHub Action: stage-bump on PR merge](#github-action-stage-bump-on-pr-merge).

To get auto-triggers working you need:

1. `GITHUB_APP_WEBHOOK_SECRET` set in Koda env so `/api/github/webhook`
   accepts events (otherwise it returns 503).
2. A public HTTPS URL reachable from GitHub. Locally: tunnel via ngrok or
   cloudflared. Hosted: just the deployed URL.
3. The labels (`auto-roadmap`, `auto-plan`, `auto-implement`, `auto-review`,
   `auto-archive`) created in the target repo:
   ```bash
   for lbl in auto-roadmap auto-plan auto-implement auto-review auto-archive; do
     gh label create "$lbl" --repo OWNER/REPO --color "0E8A16" || true
   done
   ```
4. Each workflow's `triggers` field set in `templates.ts` (already done for
   the standalone `triage-and-label` and `on-label-fix` templates — copy the
   pattern for the rs-pipeline templates as needed).

---

## GitHub App + webhook setup

The webhook receiver is the entry point for all auto-triggers. It accepts
`issues.*` and (in the future) `pull_request.*` events from a GitHub App.

### One-time GitHub App registration

1. https://github.com/settings/apps → **New GitHub App**
2. Fill in:
   - **GitHub App name:** `Koda` (or your branding)
   - **Homepage URL:** your hosted URL or `http://localhost:3000` for dev
   - **Callback URL:** `<your-host>/auth/callback`
   - **Webhook URL:** `<your-host>/api/github/webhook`
   - **Webhook secret:** generate one — `openssl rand -hex 32` or PowerShell
     `-join ((48..57+97..102) | Get-Random -Count 64 | %{[char]$_})`. Paste
     the SAME value below into Koda's env.
   - **Permissions:** Issues (read/write), Pull requests (read/write),
     Contents (read/write), Metadata (read), Checks (read).
   - **Subscribe to events:** Issues, Pull request, Check run, Installation,
     Installation repositories.
3. Generate a private key (`.pem`) and copy it.
4. Install the App on the target org/repo.

### Koda env vars

In `packages/gui/.env.local` (dev) or your hosted env:

```env
GITHUB_APP_ID=<numeric app id>
GITHUB_APP_PRIVATE_KEY=<contents of the .pem; literal \n is fine>
GITHUB_APP_WEBHOOK_SECRET=<the same secret you pasted into the App settings>
```

Restart the Next.js process so the env reloads. Verify with:

```bash
curl -s -o /dev/null -w "%{http_code}\n" \
  -X POST http://localhost:3000/api/github/webhook \
  -H "x-github-event: ping" \
  -H "x-hub-signature-256: sha256=fake"
# 401 = secret set but bad signature (expected for fake request)
# 503 = secret NOT set (fix your env)
```

### Tunneling for local dev

GitHub can't reach `http://localhost:3000`. Use ngrok or cloudflared:

```bash
# ngrok (free tier: random URL per session)
ngrok http 3000

# cloudflared (no account needed)
cloudflared tunnel --url http://localhost:3000
```

Copy the printed `https://...` URL, update the GitHub App's **Webhook URL**
field to `<that-url>/api/github/webhook`. On free tiers the URL changes every
restart — re-paste it each time. Hosted deployments don't have this problem.

---

## GitHub Action: stage-bump on PR merge

Until Koda supports `pull_request.merged` triggers natively
([Future automation](#future-automation)), use a GitHub Action in the target
repo to bump the slice issue's stage label automatically on PR merge.

Drop this at `.github/workflows/koda-stage-bump.yml` in the target repo:

```yaml
name: Koda — bump slice stage on PR merge

on:
  pull_request:
    types: [closed]

permissions:
  issues: write
  pull-requests: read

jobs:
  bump:
    if: github.event.pull_request.merged == true
    runs-on: ubuntu-latest
    steps:
      - name: Resolve linked slice issue
        id: resolve
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          BODY: ${{ github.event.pull_request.body }}
          TITLE: ${{ github.event.pull_request.title }}
        run: |
          # PR body must contain "Refs #N" or "Closes #N"
          issue=$(printf "%s" "$BODY" | grep -oE '(Refs|Closes) #[0-9]+' | head -1 | grep -oE '[0-9]+' || true)
          if [ -z "$issue" ]; then
            echo "no linked slice issue in PR body — skipping"
            exit 0
          fi
          echo "issue=$issue" >> "$GITHUB_OUTPUT"
          # Decide next-stage label by PR title prefix
          case "$TITLE" in
            roadmap*)            echo "label=auto-plan"     >> "$GITHUB_OUTPUT" ;;
            plan*)               echo "label=auto-implement">> "$GITHUB_OUTPUT" ;;
            feat*)               echo "label=auto-archive"  >> "$GITHUB_OUTPUT" ;;
            chore\(archive\)*)   echo "label="              >> "$GITHUB_OUTPUT" ;;  # archive merged → nothing to do
            *)                   echo "label="              >> "$GITHUB_OUTPUT" ;;
          esac
      - name: Apply next-stage label
        if: steps.resolve.outputs.label != ''
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPO: ${{ github.repository }}
        run: |
          gh issue edit ${{ steps.resolve.outputs.issue }} --repo "$REPO" \
            --add-label "${{ steps.resolve.outputs.label }}"
```

How it works:

- Action fires on every PR `closed` event but only if `merged === true`.
- Reads PR body for the linked issue (`Refs #N` or `Closes #N`).
- Maps PR title prefix → next-stage label:
  - `roadmap: …`        → `auto-plan` (slice issues are already labeled by
    spec-to-roadmap; this is the fallback for retroactive label drops)
  - `plan(<id>): …`     → `auto-implement`
  - `feat(<id>): …`     → `auto-archive`
  - `chore(archive)…`   → nothing (end of chain)
- Applies the label on the linked issue. Koda's webhook receives
  `issues.labeled`, matches the trigger, enqueues the next flow.

Combined with Koda's `auto-roadmap` and the in-workflow label cleanup steps,
this closes the loop end-to-end — only human merges are left.

---

## Future automation

What the pipeline can reach without changes to Koda core, and what's blocked.

### Achievable today (no Koda changes)

- ✅ **Auto-fire `2. Plan a Slice`** when spec-to-roadmap creates slice issues
  with `auto-plan` label (already works via `issue.labeled` trigger).
- ✅ **Auto-fire `4. Code Review (PR)`** when implement-slice's last step
  adds `auto-review` label.
- ✅ **Stage-bump on PR merge** via the GitHub Action above. After it's
  installed, `2→3` and `3→5` transitions also auto-fire.

### Blocked on Koda core changes

These would simplify the pipeline by removing the need for the target-repo
GitHub Action.

#### 1. `pull_request.closed` webhook trigger

Koda's webhook handler today only enqueues flow jobs on `issues.opened` and
`issues.labeled` (`webhook/route.ts:299-306`). PR events are received but
only used for the `pull_requests` table upsert (`route.ts:507-553`).

**To add:** extend `enqueueFlowsForIssueEvent` (or a sibling
`enqueueFlowsForPrEvent`) to match a new trigger kind `pull_request.merged`.
Look up the PR's linked slice issue (from `Refs #N` / `Closes #N` in body),
match flows whose `triggers` include `{ kind: 'pull_request.merged', titlePattern: 'plan(*' }`,
enqueue.

After this, the GitHub Action becomes optional — the stage bump lives in
Koda's own templates as additional triggers.

**Files to touch:**
- `packages/gui/src/app/api/github/webhook/route.ts` (handler)
- `packages/gui/src/app/workflows/templates.ts` (new trigger usage)
- `packages/gui/src/app/workflows/[id]/workflow-editor.tsx` (trigger picker UI)
- `packages/gui/src/lib/supabase/types.ts` (FlowTrigger type)

#### 2. `check_run.completed` failing trigger for auto-fix re-runs

`check_run.completed` events already enqueue `ci-followup` jobs for autofix
PRs (existing `route.ts` handler), but not for arbitrary flows. Useful if you
want a slice's failing CI to auto-trigger a follow-up fix workflow.

#### 3. Cross-workspace runner isolation

The runner currently claims jobs from any workspace whose backend matches
(`claim_next_job_for_runner` doesn't filter by `workspace_id`). This causes
cross-workspace failures the operator sees as `403 forbidden` on
PATCH writes. Fix: add `workspace_id` filter to the RPC, or scope job
selection by runner's workspace.

**Files to touch:**
- `packages/gui/supabase/migrations/<new>.sql` (new RPC signature)
- `packages/gui/src/app/api/runner/jobs/route.ts` (pass runner workspace)

#### 4. UI surface for workflow_bindings and `defaultBackend`

Setting `workspaces.config.workflow.defaultBackend = 'claude-cli'` (see
[Backend selection](#backend-selection-claude-cli-vs-anthropic-api)) requires
raw SQL today. A `/settings → Workflow → Default backend` dropdown would make
it self-serve.

### Open design questions

- **Should plan PRs auto-merge after N minutes if no human review?** Probably
  no — the whole point of the plan gate is human judgment. But some teams may
  want it for trivial slices.
- **Should `4. Code Review (PR)` fire automatically on `pull_request.opened`
  for non-Koda PRs too?** Would turn Koda into a generic code-review bot.
  Need rate-limiting and clear PR-author opt-in.
- **Should `5. Archive Slice` fire automatically N days after merge?** Yes,
  probably — but that needs a scheduled trigger kind (cron-style), not just
  webhook events. Could piggyback on the existing `triage-sweep` cron.

---

## Troubleshooting

### `Status: blocked: plan PR has not been merged yet`

You ran `3. Implement Slice` before the plan PR was merged. Run
`2. Plan a Slice` first, merge the resulting PR, then re-run.

### `NO_PR_FOUND` from `4. Code Review (PR)`

The discover step couldn't find an open PR closing the slice issue. Either:
(a) `3. Implement Slice` hasn't run yet, or (b) the implementation PR was
already merged. Code review only works on OPEN PRs.

### Workflow never starts after labeling an issue

Check `GITHUB_APP_WEBHOOK_SECRET` in env (must be non-empty), webhook URL in
the GitHub App settings (must match your tunnel/host), and the App
installation includes the target repo. Test by curling
`/api/github/webhook` — `503` means no secret, `401` means secret set but
signature didn't match (expected for a manual curl).

### `GitHub access expired` on sync

The OAuth token Koda holds for an admin user of the workspace lacks
access to the target repo. Either: (a) the admin user isn't a collaborator
on the repo, (b) the org enforces SAML SSO and the OAuth app hasn't been
SSO-authorized, or (c) the Supabase OAuth App used (Client ID) is owned by
a different account than expected. See the OAuth troubleshooting flow in
the earlier debugging notes.

### Code Review job fails in 6 seconds with `Claude Code process exited with code 1`

The job got claimed by the in-process dispatcher and routed to
`anthropic-api`, but your API key has hit its usage limit. Pin flow jobs to
`claude-cli` by setting
`workspaces.config.workflow.defaultBackend = 'claude-cli'` (see
[Backend selection](#backend-selection-claude-cli-vs-anthropic-api)) and
ensure your self-hosted runner is online.

### Issue auto-closes immediately after plan PR merge

Regression in the `2. Plan a Slice` template — the open-pr step's
argsTemplate has `Closes #` instead of `Refs #`. Fix in `templates.ts` and
manually reopen the issue.

### Runner busy with cross-workspace jobs

The runner claims sync/triage jobs from ALL workspaces (not just its own)
because `claim_next_job_for_runner` doesn't filter by `workspace_id`. As a
workaround, raise `--concurrency 3` so the noise doesn't block legit work.
Real fix is tracked under [Future automation #3](#future-automation).

---

## File locations

- Workflow templates: `packages/gui/src/app/workflows/templates.ts`
- Flow runtime: `packages/core/src/workflows/flow-runner.ts`
- Step config resolution: `packages/core/src/workflows/binding.ts`
- Webhook receiver: `packages/gui/src/app/api/github/webhook/route.ts`
- Workspace config loader: `packages/gui/src/lib/load-workspace-config.ts`
- Built-in skills (used as fallback when target repo has none):
  `packages/core/skills/*.md`
- Per-repo skills (override built-ins): `<targetRepo>/.ai/skills/**/*.md`
- Runner daemon: `packages/runner/dist/cli.js`
