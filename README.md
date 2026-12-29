<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="landing/assets/brand/collabmd-logo-dark.svg">
    <img src="landing/assets/brand/collabmd-logo-light.svg" alt="CollabMD" width="281" height="64">
  </picture>
</h1>

[CollabMD](https://collabmd.app/) turns a local Markdown folder, Obsidian-style vault, or Git repository into a shared workspace. Edit notes and diagrams together in the browser while your files stay on disk.

<p align="center">
  <picture>
    <source media="(max-width: 700px) and (prefers-color-scheme: dark)" srcset="landing/assets/collabmd-hero-dark-640.webp">
    <source media="(max-width: 700px)" srcset="landing/assets/collabmd-hero-640.webp">
    <source media="(prefers-color-scheme: dark)" srcset="landing/assets/collabmd-hero-dark.webp">
    <img src="landing/assets/collabmd-hero.webp" alt="Two collaborators working on the Atlas sign-in flow in CollabMD, with a Mermaid diagram and launch checklist in the preview." width="100%">
  </picture>
</p>

Throughout this guide, **vault** simply means a regular folder on your computer that contains Markdown, diagram, and attachment files.

- No migration: your files stay on disk
- Your filesystem stays the source of truth: CollabMD does not move, rename, or delete files unless you explicitly do that in the app
- Realtime editing with Yjs
- External filesystem edits sync back into the app and connected browsers
- Mermaid, PlantUML, Structurizr DSL, Excalidraw, and draw.io support
- Source-anchored comments, chat, and presence
- Works with plain folders, Obsidian-style vaults, and git-backed docs

Requirements for the fastest first run:

- Node.js 26.15.1 or newer for `npx` and source installs
- ripgrep for global text search (`rg`; included in the Docker image)
- Homebrew only if you want the `brew install` path

## Quick start

```bash
# Run locally first, no Cloudflare tunnel required
npx collabmd@latest ~/my-vault --no-tunnel
```

Open `http://localhost:1234`.

Expected startup output:

```text
CollabMD v0.x.y
Vault:  /path/to/your-vault
Local:  http://localhost:1234
Tunnel: disabled
Ready for collaboration. Press Ctrl+C to stop.
```

Prefer Homebrew or source install? Jump to [Installation options](docs/installation.md).

## See it in action

[Watch the 30-second demo](https://collabmd.app/#demo) to see Mira and Alex update a Mermaid diagram together, sketch the sign-in flow in Excalidraw, and follow a wiki-link to the architecture notes.

[![Watch the demo of Alex editing Markdown while Mira views the live preview](landing/assets/collabmd-demo-poster.webp)](https://collabmd.app/#demo)

## Features

- **No migration** — point CollabMD at an existing markdown folder, diagram workspace, Obsidian-style vault, or git-backed docs repo
- **Local-files-first** — your filesystem remains the source of truth
- **Realtime collaboration** — multiple people can edit the same file at the same time via Yjs
- **External edit sync** — changes made from tools like Obsidian or direct file writes are reflected back into open documents and the file explorer
- **Git review** — review an open file's changes, include them in the next commit, and commit with a message from the browser
- **Experimental WebMCP workspace access** — supported browser agents can use the same Vault search, read, exact-edit, document-creation, syntax, and Excalidraw tools as remote MCP while acting as the logged-in collaborator
- **Remote AI agent access** — connect any Streamable HTTP MCP client to search, cite, edit, and create supported Vault Content; protected workspaces use scoped, revocable Agent Connections
- **File upload** — import multiple supported Markdown, HTML, Base, diagram, image, and PDF files into the vault from the file explorer
- **Markdown with context** — switch between Source, Split, and Visual views with live preview, emoji shortcodes, wiki-links, backlinks, quick switcher, and scroll sync
- **Outline and Comments** — pin and resize either panel without losing your reading position. Filter headings or collapse nested sections in the outline.
- **Quick search** — press Cmd/Ctrl+K to search filenames, Markdown headings, and file text with up to eight distinct keywords in any order. Longer queries use phrase search. Use Tab to switch to filenames or exact text. Toggle **Aa** (Alt+C) to match case across all three modes. With an empty query, revisit recent files, successful searches with their mode and case settings from this page session, and linked documents.
- **Source-anchored comments** — comment on lines or selected text with inline markers and preview bubbles, or pin threads to Excalidraw elements
- **Collaboration built in** — collaborator presence, follow mode, and team chat
- **Diagram-friendly** — Mermaid fences and standalone `.mmd` / `.mermaid`, PlantUML `.puml` / `.plantuml`, Structurizr `.dsl` C4 workspaces, `.excalidraw`, `.drawio`, readonly PDF previews, and public video embeds in Markdown
- **Easy browser access** — optional Cloudflare Tunnel support makes a running session easy to share

## Best fit for

- Collaborating on an existing Obsidian-style vault without migrating files
- Reviewing RFCs, product docs, architecture notes, and runbooks in real time
- Reviewing drafts and diagrams with anchored comment threads instead of side-channel feedback
- Sharing markdown-heavy knowledge bases with remote teammates
- Editing notes and diagrams together while keeping everything as plain files on disk
- Giving browser access to collaborators who do not use your local markdown setup

## Share with a collaborator

If you want to share the workspace over the internet, start with password auth:

```bash
collabmd ~/my-vault --auth password
```

Then share the printed URL and password with your collaborator. If `cloudflared` is installed, CollabMD will start a quick tunnel automatically unless you pass `--no-tunnel`.

## Safety first

- Treat the URL as write access to the vault unless you enable auth
- `--auth password` protects `/api/*` and `/ws/*` with a host password and signed session cookie
- `--auth oidc` signs users in with Google and uses the verified Google name/email as the in-app identity and git commit author
- Hosted workspace mode requires Google OIDC plus active team membership; Google sign-in alone does not grant hosted workspace access
- Set `AUTH_SESSION_MAX_AGE_MS` if you want auth sessions to stay valid longer and survive browser restarts until that expiry
- If `cloudflared` is installed, CollabMD may expose the app through a Cloudflare Quick Tunnel unless you pass `--no-tunnel`
- `--auth oidc` requires a stable `PUBLIC_BASE_URL`; Quick Tunnel URLs are not supported for OIDC

## Current limitations

- Single-instance deployment only: collaboration room state is kept in-process and is not shared across replicas
- `oidc` currently supports Google only
- Hosted workspace mode now includes a basic Team Settings UI (collaborators, pending invitations, roles, and access history) plus claim, setup, and invitation-acceptance screens; invitation email delivery, GitHub callback redirect polish, and GitHub App checkout/publish wiring are still pending
- Text-anchored comments support markdown, Mermaid, PlantUML, and Structurizr DSL files. Excalidraw supports element-anchored threads; draw.io comments are not supported
- WebMCP requires experimental browser support and an active CollabMD tab; for local Chrome testing, enable `chrome://flags/#enable-webmcp-testing`. It uses the browser session rather than an Agent Connection and does not provide remote access, per-agent scopes, delete, rename, attachments, Git, commit, or publish tools
- Windows use is supported via WSL2 rather than native Windows execution

## How it works

```bash
collabmd ~/my-vault --no-tunnel
```

CollabMD starts a local server, scans the vault, and opens a browser-based editor with:

- **File explorer sidebar** — upload, browse, create, rename, and delete `.md`, `.markdown`, `.mdx`, `.html`, `.htm`, `.base`, `.mmd`, `.mermaid`, `.puml`, `.plantuml`, `.dsl`, `.excalidraw`, `.drawio`, `.pdf`, and supported image files plus folders
- **Live preview** — rendered as you type, with sandboxed static HTML, syntax-highlighted code blocks, collapsible `<details>` / `<summary>` sections, public video embeds, KaTeX math (`$...$` and `$$...$$`), plus Mermaid, PlantUML, and Structurizr diagrams
- **Anchored comments and diagram links** — add comments from the editor or selected Excalidraw elements, reopen threads in context, and link Excalidraw elements to other vault diagrams with focused navigation
- **`[[wiki-links]]` + backlinks** — jump between notes and inspect linked mentions
- **Room chat** — discuss changes without leaving the workspace
- **Presence + follow mode** — see who is online and follow another collaborator's active cursor. In Split, collaborators’ cursors and selections appear in the pane you’re using, even if they’re working in the other pane. Visual shows them in the rendered document. Turn off **Cursor names** to hide labels locally.
- **Quick switcher, global text search, and outline** — move around large vaults and long documents faster
- **Document export** — download individual Markdown notes as self-contained HTML or DOCX, print/save notes or whole folders as PDF, export folders as one offline HTML document, or download their source files and assets as ZIP
- **Standalone diagram files** — open `.mmd` / `.mermaid`, `.puml` / `.plantuml`, or `.dsl` files in side-by-side editor + preview; Structurizr workspaces provide context → container → component navigation; `.excalidraw` files support frame-based presentations with arrow-key navigation and `Escape` to exit, `.drawio` files use an embedded diagrams.net editor/viewer, and `.pdf` files use a readonly browser preview

**Source** shows the plain text, **Visual** shows the rendered document, and **Split** puts them side by side. New visitors start in Visual. CollabMD remembers your desktop choice. On phones, switch between Source and Visual. Use the lock in the Visual header to read without accidentally editing text or toggling tasks. It applies to the rendered pane in your tab only and leaves source editing and other collaborators unaffected.

In **Visual** or **Split**, click a paragraph, heading, or list item to edit it in place with Tiptap. You can also focus the preview and press Enter. Move between blocks with the arrow keys, or drag across adjacent list items to format them together. Enter continues a list, and Enter on an empty item exits it. Tab and Shift+Tab indent and outdent list items. Changes sync to the Markdown source as you type. Press Escape or click away to finish. Visual shows inline formatting buttons while you edit.

- Click a code fence to edit literal code. Tab indents, and the fence grows if pasted code contains a matching closing delimiter.
- Click a table cell to edit and format its text. Tab moves to the next cell and Enter moves down. Hold Shift to reverse direction. Use the pencil button to edit the table Markdown, including rows, columns and alignment.
- Use the pencil button to edit a Mermaid or PlantUML fence or standalone diagram file alongside its last rendered diagram. Choose **Done**, press Cmd/Ctrl+Enter or Escape, or click away to refresh. Edits sync immediately, including before you choose Done. Use Cmd/Ctrl+Z to undo.
- Click a task label to edit it. Click the checkbox or press Cmd/Ctrl+Enter in the label to toggle completion. Enter creates an unchecked task. Type `/task` on an empty line to start a task list.
- Choose `/quote` to start a quote, or click a single-paragraph quote to edit it in place. Shift+Enter adds a line inside the quote. Enter at the end returns to regular text.
- Properties, nested or multi-paragraph quotes, math and other complex blocks use the in-preview Markdown editor. For a linked embed, edit its reference here or open the linked file to change its contents. Use the source pane for syntax without a rendered block, such as reference definitions.

In the Markdown pane or editable preview prose, select text and use Cmd/Ctrl+B for bold, Cmd/Ctrl+I for italic, Cmd/Ctrl+E for inline code, Cmd/Ctrl+Shift+S for strikethrough, or Cmd/Ctrl+Shift+K for a link.

Type `[[` in Source or Visual and start typing a note name or folder. Choose a suggestion to insert the full wiki-link, including the closing brackets. In Visual, you can also use `/wiki` on an empty line. Press Escape to dismiss suggestions and keep typing a new note name.

In Source or Visual, type `/embed` on an empty line and choose **Embed file**, or type `![[` directly. Search for a Mermaid, PlantUML, Excalidraw, draw.io, Base, or image file. In Visual, choose a file or finish typing the closing brackets to see the embed immediately. Press Enter to keep writing below it.

Type `/` on an empty line in Source or Visual to open **Insert block**. Each command explains what it adds. Try `/h2` for a section, `/todo` for a checklist, or `/diagram` to compare Mermaid and PlantUML. Click or tap a command, or use ↑ and ↓ to choose one and Enter or Tab to insert it. Escape closes the menu and leaves your text in place.

Text comment threads are source-anchored for markdown, Mermaid, PlantUML, and Structurizr DSL files. You can comment on a whole line or a text selection, then reopen the thread from either the editor marker or preview bubble. Excalidraw threads attach to selected canvas elements and also appear in the workspace overview. Draw.io comments are not supported.

Draw.io files use the diagrams.net embed/runtime. Opening a `.drawio` file directly mounts an interactive editor in the preview pane. Markdown embeds such as `![[architecture.drawio]]` use the diagrams.net viewer for a lighter inline preview and include an `Open` action to jump into the full file view.

Draw.io collaboration is intentionally conservative in this release: one connected client holds the edit lease for a `.drawio` file, while other viewers open it read-only and refresh after saves land. This avoids silent overwrite races without claiming true realtime canvas co-editing.

HTML files open in preview mode by default, with split view still available from the view toggle and a preview-header action for maximizing the iframe. Scripts are disabled until each viewer explicitly runs the current version; any content change resets that consent. Enabled scripts run inside an opaque-origin sandbox without same-origin access, while a restrictive CSP blocks API connections, forms, workers, nested frames, external subresources, popups, and top-level navigation. Inline CSS, fragment links, and self-contained `data:`/`blob:` images, fonts, and media remain supported.

Markdown video embeds are opt-in and use standard image syntax such as `![Video](https://www.youtube.com/watch?v=...)` or `![Video](https://cdn.example.com/demo.webm)`. The preview currently supports public YouTube URLs plus direct public `https` video files ending in `.mp4`, `.webm`, or `.ogg`. The editor toolbar also includes a `Video` action that inserts the same Markdown syntax for you.

Your filesystem is the source of truth. CollabMD reads files from disk, uses Yjs for realtime collaboration, and continuously writes plain text back to disk as you type. External changes from tools like Obsidian, direct file writes, or git-driven file updates are watched and reconciled back into live rooms and the explorer. The file explorer can import multiple supported vault files at once; uploads preserve their names and bytes, reject duplicates, and include PDF files for readonly preview.


## Docs

- [Installation](docs/installation.md) — requirements, npx, Homebrew, and source installs
- [Configuration](docs/configuration.md) — CLI usage and environment variables
- [Auth and access](docs/auth-and-access.md) — password, Google OIDC, and hosted workspaces
- [Deployment](docs/deployment.md) — Docker, Coolify, Helm, and private git
- [AI agents](docs/ai-agents.md) — MCP and WebMCP access
- [Development](docs/dev/development.md) — architecture, dev commands, and tests
- [Troubleshooting](docs/troubleshooting.md)

## License

MIT
