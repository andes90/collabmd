# Development

Contributor setup and verification for CollabMD. Start with the
[product overview](../../README.md), [terminology](../../CONTEXT.md), and
[architecture boundaries](architecture.md). Runtime/configuration behavior belongs
in [configuration](../configuration.md), not this guide.

## Setup

Use Node.js 26.15.1 or newer, npm, and ripgrep (`rg`, required by search tests).
With mise activated in your shell, run `mise install` from the repository root
to install the Node.js version pinned in [mise.toml](../../mise.toml).
From a clean checkout:

```bash
npm ci
npx playwright install chromium
vault=$(mktemp -d)
cp -R test-vault/. "$vault"
npm start -- "$vault" --no-tunnel
```

On Linux (x86-64 or ARM64) and Macs with Apple silicon, `nix develop` provides
Node.js, npm, ripgrep, and git. On Linux it also provides the Playwright
browsers, so skip `npx playwright install`. Re-enter
the shell after `npm ci` so it can link those browsers for the installed
Playwright version. If the shell warns about a revision mismatch, tests use
the Nix browser build, which may be incompatible with the installed Playwright.

Open `http://localhost:1234`. `npm start` builds first. Keep the explicit
disposable directory so edits and sidecars stay out of the checkout. For split
development, run `npm run dev:server -- "$vault"` in the same shell after
stopping the server and `npm run dev:client` in a second terminal. The
Vite URL printed by the latter proxies API/WebSocket traffic to the backend.
See [configuration](../configuration.md) for optional local diagram renderers.

## Completing a change

One owner carries the change from the requested outcome through integration and
verification. A short task/PR description is enough; no separate plan is needed
for a small change.

1. State what a collaborator should be able to do and the observable result.
   Trace only the necessary path through UI, application, API/WebSocket,
   persistence, background workers/timers, and external services. Mark unused
   boundaries as not applicable.
2. Inspect existing implementations, callers, tests, and suitable existing
   services before adding infrastructure. Fix the shared cause; keep unrelated
   cleanup separate. Identify [performance risks](#performance-regressions)
   and record a baseline for the affected action before changing it.
3. Load an available skill only when its stated purpose matches the task (for
   example diagnosis for a hard failure, UI design for a redesign, or commit
   preparation when asked to commit). Read its instructions then; do not copy
   personal skill catalogs into this repo. There are currently no repository
   skills. Product [AI agent access](../ai-agents.md) describes Vault access over
   MCP/WebMCP, not how coding agents contribute to this repository.
4. When delegation is authorized, use it only for bounded, independent work. Name
   the owned files/output, avoid recursive delegation, and retain one integration
   owner. Review again only when a change or new evidence warrants it.
5. Run the checks below for the affected boundaries. On repeated failure, inspect
   logs/traces and investigate the cause before retrying or changing direction.
   Separate blocking defects from optional improvements. Preserve regression
   coverage unless evidence shows it obsolete, redundant, or ineffective.
6. Finish with the outcome, changed scope, commands and results, boundaries
   exercised/unverified, and any blocker. A passing unit test alone does not prove
   a browser flow or external integration. Measure before/after any performance
   claim. Stop once the scoped outcome is verified; release actions require
   authorization.

## Verification

For a full local run, use `npm run check:all`. It runs `npm run check` and
`npm run test:e2e` concurrently, waits for both, and fails if either fails.
The output is interleaved. Use `npm run check && npm run test:e2e` to reduce
peak resource use or stop before Playwright when a check fails.

`package.json` defines the commands. Use the narrowest check while iterating:

| Changed boundary | Focused command |
| --- | --- |
| Pure/domain rules | `node --test tests/node/<name>.test.js` |
| HTTP, filesystem, git, startup, WebSocket | `npm run build && node --test tests/node/integration/<name>.test.js` |
| Browser component/DOM | `npm run test:browser -- tests/browser/<name>.browser.test.js` |
| Architecture, configuration, contributor docs, CSS conventions | `npm run test:guardrails` |
| Workspace startup assets | `npm run build && node --test tests/node/client-build.test.js` |
| Opening and switching Markdown notes | `npm run bench:note-open` |
| Full user flow | `npm run test:e2e -- tests/e2e/<name>.spec.js` |

For completion:

- Documentation only: check the diff, links, and any changed command examples.
- Source changes: focused tests plus `npm run lint` and `npm run build`.
- Changes spanning layers or UI behavior: `npm run check`, plus relevant E2E
  flows. `check` already includes lint and build; do not run them again unchanged.
- Broad changes: `npm run lint && npm test` runs lint and every test suite.

`check` runs lint, guardrails, unit (which builds), integration, and browser tests.
`npm test` runs guardrails, unit (which builds), integration, browser, and E2E;
it does **not** include lint. `test:integration:prebuilt` assumes a current build
and is useful after `check`, not as standalone clean-checkout verification.
`test:e2e:prebuilt` remains a compatibility alias for `test:e2e`; every Playwright
run builds its own temporary client bundle before starting workers.

Each Playwright worker starts an isolated server with its own temporary copy of
`test-vault/`. Workers and in-process test servers share the run's private client
bundle as read-only assets. Concurrent development builds can replace `dist/client/`
without affecting tests. Playwright removes the bundle after the run.

Local Playwright runs save screenshots on failure. To also retain failure traces
and video, run `COLLABMD_E2E_RECORD=1 npm run test:e2e`. CI enables both by default.
Inspect the available artifacts in `test-results/` before retrying.
If Chromium fails before launch with an OS/sandbox permission error, resolve the
execution permission rather than modifying tests or disabling coverage.

For Safari rendering regressions, install Playwright WebKit with
`npx playwright install webkit`, then run the focused browser test:

```bash
COLLABMD_TEST_BROWSER=webkit npm run test:browser -- tests/browser/mermaid-sequence.browser.test.js
```

`COLLABMD_TEST_BROWSER` selects the browser instance; the default is Chromium.

The [Docker workflow](../../.github/workflows/docker-publish.yml) validates PRs
with `npm run check` and selected Playwright flows for Comment Overview, auth,
security and Excalidraw synchronization. The [npm release workflow](../../.github/workflows/npm-publish.yml)
runs `check`. Run relevant Playwright flows locally even when CI is green.

## Performance regressions

For every feature, consider startup and the cost of the action as the Vault,
document or collaborator count grows. Pick the affected row below. For a
change with no runtime impact, a short reason is sufficient.

| Risk | Evidence to collect before and after |
| --- | --- |
| Startup or a new import | Compare the JS and CSS bytes in [client-build.test.js](../../tests/node/client-build.test.js). It counts unique built assets referenced by the workspace HTML, before compression. Check the browser network log for requests started later by JS. |
| Opening or switching notes | Run `npm run bench:note-open` on the same machine without concurrent builds or tests. Compare median and p90 separately for each starting view. |
| Typing, scrolling, preview or navigation | Exercise a large document or tree. Count renders, DOM replacements or requests for one action. See [file explorer tests](../../tests/browser/file-explorer-view.browser.test.js) and [preview navigation](../../tests/e2e/preview-navigation.spec.js). |
| Save, sync, search, indexing or git | Count writes, broadcasts, scans or subprocesses per edit. Check that unrelated files and peers add no avoidable work. See [room tests](../../tests/node/collaboration-room.test.js) and [git tests](../../tests/node/integration/git-service.test.js). |

The [note benchmark](../../scripts/benchmark-note-open.mjs) builds the client
and uses headless Chromium against a disposable 12,078-note Vault. It times a
tree click until editable text appears after three warmups and reports 30 opens
per view. This measures warm navigation. For a larger input, repeat both runs
with `npm run bench:note-open -- CONTEXT.md`. Use local fixtures
without private data or remote embeds. After a build, the original headed
Obsidian comparison remains available via `node scripts/benchmark-note-open.mjs test-vault/README.md`.

Report the scenario, input, before/after values and any unmeasured risk.
Repeat a slowdown to rule out noise, then investigate and add a focused test
for the extra work. Keep timing comparisons local. CI enforces deterministic
counts and startup size through `npm run check`. Explain any intentional budget
increase with measurements and the user benefit.

## First feature pilot: Comment Overview

Outcome: a collaborator posts a comment on an Excalidraw element, leaves the
file, then uses Comments to reopen the persisted discussion at that element.
See the [feature notes](comment-overview.md#implementation-and-verification)
for the traced path and coverage limits. Run the same pilot selection as PR CI:

```bash
npm run check
npm run test:e2e:prebuilt -- tests/e2e/collaboration.spec.js --grep overview
```

This pilot exposed stale feature support notes, incorrect command descriptions,
and a CI gap: browser component tests did not exercise the full overview flow.
Leaving the file in the pilot also exposed a lost comment-open request during
iframe remounting; the host now resets readiness before mounting.
The existing feature tests and validation job cover the gap without a new test
runner or workflow. Use failures or missing evidence from the next real change
to choose further improvements; do not expand the process speculatively.

## Release notes

GitHub releases use the tag as the title and this body format:

```markdown
## Summary

- Added:
  - <headline feature>: <one-line detail>
- Changed:
  - <behavior or performance change>
- Fixed:
  - <bug fix>
- Internal:
  - <deps, tests, and the version bump>

**Full Changelog**: https://github.com/andes90/collabmd/compare/<prev>...<new>
```

Group commits by theme instead of listing them one by one, lead each
category with its biggest item, and keep one line per nested item.

