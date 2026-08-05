# Client-owned Feed Phase 2–3 implementation plan

> **Execution note:** follow the repository flow: red test for the feed-selection regression, then implementation, focused tests, UI integration, and full verification.

## Goal

Complete the Phase 2 and Phase 3 deliverables in `docs/specs/2026-08-05-client-owned-feed-cups-design.md` without expanding into Phase 4–6 remote search, info inbox, or reset flows.

## Architecture and invariants

- `packages/core` remains the source of truth for cup validation and recipe transitions.
- The mobile feed reads the local reservoir, ranks locally, and never uses engagement, dwell, or reaction signals.
- Local hard filters remain hard. Filtered candidates stay in the reservoir and are skipped by a bounded local scan so the UI does not get stuck on an empty first page.
- ONNX semantic scoring is available when the native runtime is ready; missing, invalid, or failed models produce an explicit fallback diagnostic and never fabricate semantic matches.
- Draft preview never marks posts shown, mutates history, or makes a network request. Apply writes the validated revision before the shake animation.
- Switching active cups reads local candidates only and does not call the candidate endpoint or re-embed posts solely because the cup changed.

## Tasks

### 1. Fix local page selection and add regression coverage

- Add a red test covering a first local batch whose posts are all hard-filtered and a later batch containing eligible posts.
- Add offset-aware reservoir reads and a bounded local scan helper.
- Integrate the helper into `use-feed` so empty pages do not become an infinite loading state and eligible later candidates are surfaced.
- Preserve shown/dismissed history semantics and aggregate fallback diagnostics.

### 2. Harden Phase 2 semantic lifecycle and diagnostics

- Add persistent rule/query embedding cache entries partitioned by profile and model version.
- Keep post embedding cache behavior and model-version invalidation intact; sweep stale vectors on model changes.
- Keep chunked/yielding inference and circuit-breaker fallback behavior, and expose the fallback reason to the feed UI.
- Add focused tests for cache hits, model mismatch/failure, and rule fallback.

### 3. Connect Feed UI to local pipeline state

- Show a truthful model fallback notice when semantic rules are suspended.
- Add local-only refresh/re-rank when the active cup or recipe changes; normal background candidate sync remains governed by the existing policy.
- Keep loading, stale, thin, error, and fallback states distinct and data-driven.

### 4. Add cup state and draft lifecycle helpers

- Add a reactive MMKV cup-state hook around the existing persistence functions.
- Add draft persistence, validation, malformed-draft discard, unsaved-change detection, and recovery helpers.
- Reuse core transitions for rename, order, add, delete, topping strength, sweetness, ice, and replace.

### 5. Build the Phase 3 Cups tab/editor

- Add the Cups bottom tab and editor UI for up to two cups.
- Implement compact cup switcher, sweetness/ice controls, topping balls, add/remove/strength controls, fifth-topping limit, and replace flow for the sixth topping.
- Add real local reservoir previews without placeholder posts.
- Implement apply, draft recovery, leave confirmation, reduced-motion shake/crossfade, and accessible alternatives for reorder/delete.

### 6. Update Home/navigation and account-local behavior

- Remove the Home All/Topics pager and topic directory from the main feed.
- Add the compact active-cup switcher to Home and ensure switching stays local.
- Remove Sources from the bottom tabs and expose source management from Settings while preserving existing guarded routes.
- Preserve guest/account profile isolation and make the existing explicit guest-to-account merge path visible at sign-in where the current flow supports it.

### 7. Verify and review

- Run focused feed, algorithm, ML, cups, and UI type checks while iterating.
- Run `bun run check-types && bun run test`, inspect the diff for unrelated changes, and perform a standards/spec review before handoff.
