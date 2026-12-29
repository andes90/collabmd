# Architecture Boundaries

CollabMD is organized as a modular layered monolith. The goal is to keep
feature code small and easy to move without changing public behavior.

## Layers

- `presentation`: DOM/UI controllers and view-only behavior.
- `application`: workflows, orchestration, state transitions, and use cases.
- `domain`: pure rules, parsing, transformations, and shared value helpers.
- `infrastructure`: browser APIs, HTTP, WebSocket, filesystem, git, and remote services.

## Dependency Direction

Allowed imports should flow inward:

- `presentation` -> `domain` (application behavior is injected)
- `application` -> `domain`
- Server `infrastructure` -> `application`, `domain`
- Client `infrastructure` -> `domain` (application/presentation imports are forbidden)
- `domain` -> `domain`

Current repo structure is still mid-refactor, so the boundary test enforces the
rules that are already durable today:

- `src/domain/**` must not import `src/client/**` or `src/server/**`.
- `src/client/presentation/**` must not import `src/client/application/**` or
  `src/client/infrastructure/**`.
- `src/client/infrastructure/**` must not import `src/client/application/**` or
  `src/client/presentation/**`.
- `src/client/application/**` should not import client `presentation` or
  `infrastructure`.
- `src/server/application/**` should not import server `infrastructure`, `auth`,
  `config`, or client code.
- `src/server/domain/**` must not import `src/server/infrastructure/**`.
- `src/server/auth/**` should not import `src/server/infrastructure/**`.

Bootstrap entrypoints may compose across layers, but should stay thin:

- `src/client/app/main-entry.js`
- `src/client/bootstrap/**`

## Naming Rules

- Do not place transport or I/O adapters under `domain`.
- Direct remote transport such as `fetch`, WebSocket creation, or server
  endpoint orchestration belongs in `infrastructure` or in thin clients created
  there and injected into `application` / `presentation`.
- Server `application` modules express workflows over injected collaborators.
  They should not construct filesystem, git, HTTP, WebSocket, auth, or config
  adapters directly. If an application workflow needs an auth or config concept,
  move the concept inward or inject it as configuration instead of importing the
  adapter module. Server `application` modules may import pure rules and value
  helpers from `src/server/domain/**` and `src/domain/**`.
- DOM reads/writes are expected in `presentation`, and some `application`
  modules may coordinate DOM-oriented preview workflows, but those modules
  should still receive transport collaborators instead of reaching for network
  APIs directly.
- Keep shared pure helpers under `src/domain/`.
- Prefer feature-specific collaborators over expanding a single shell class.

## Visual Markdown editing

Each Markdown session owns one Tiptap editor for Visual and Split. The
`EditorViewAdapter` mounts it when the preview renders and destroys it when the
session closes. Its read-only `previewDisplay` NodeView holds the renderer's DOM.
This keeps diagram hydration, folding, and other renderer mutations out of the
editing history.

On activation, `PreviewEditor` maps the selection into a rich document in the
same editor view. Prose, lists, and table cells share this document. Each table
cell maps to an independent source range so alignment markers, pipes, and padding
survive edits. Protected NodeViews keep specialized blocks intact. Code fences
and diagram sources use a scoped CodeMirror editor for literal text.

`PreviewMarkdownBridge` applies text changes to the collaborative Markdown
session. Yjs owns undo and collaboration. Switching projections must never
write content. A source change that cannot be mapped safely ends the current
edit and lets the renderer refresh from Markdown.
