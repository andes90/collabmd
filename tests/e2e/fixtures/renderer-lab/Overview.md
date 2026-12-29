---
title: "Renderer lab"
status: review
owner: Docs team
tags: [markdown, diagrams, QA]
revision: 3
published: false
---
# Renderer lab

A field guide to testing CollabMD. Open **Split**, edit this sentence, then undo. The same words should appear in both panes. Switch themes and check that the code colors change with the page.

[Text](#text-and-links) · [Tables](#tables-and-math) · [Code](#code-gallery) · [Diagrams](#diagram-gallery) · [Files](#vault-views) · [Media](#media) · [Checks](#final-checks)

## Text and links

**Bold**, _italic_, ***both***, ~~removed~~, `inline code`, :rocket: and :white_check_mark: belong on one line. Try "smart quotes", ellipses... and arrows -> <- <-> => <=>. Compare `->` and `:rocket:`.

A hard break follows this line.\
A second break follows here.<br>These words start on the third line.

Open [[README]], [[projects/collabmd|the project note]], [[#Diagram gallery|this gallery]] or [a relative note](../README.md). The link [[renderer-lab/Unwritten|Unwritten]] is intentionally missing. Leave it unopened to keep the fixture unchanged.

Compare a bare URL https://example.org, an [external link](https://example.org "Example"), a [reference link][reference] and <qa@example.org>.

[reference]: https://example.org/reference

### Reading order

1. Start in Source.
2. Move to Visual.
   - Keep the cursor in this paragraph.
   - Select **across** a few words.
3. Return to Split.

- [x] The checked item starts complete.
- [ ] Toggle this item and undo.
  - [ ] This task is nested.

> A short quote should have a visible rule.

> This paragraph contains a [link](#code-gallery).
>
> > This quote is nested one level deeper.

#### Disclosure test

<details open>
<summary>Open by default</summary>

This paragraph contains **formatted text** and [[README]].

<details>
<summary>Reveal a second level</summary>

The word **lantern** should appear when expanded.

</details>
</details>

##### Small heading

Compare the spacing above and below this line.

###### Smallest heading

This is body text. The divider below separates the next section.

---

## Tables and math

Drag a column boundary. Move between cells with Tab. The pipe in the last row is literal.

| Stage | Signal | Count |
| :--- | :---: | ---: |
| **Draft** | :pencil: | 12 |
| [Review](#final-checks) | `pending` | 4 |
| Accepted \| published | :white_check_mark:<br>ready | 8 |

Inline math gives $p = \frac{8}{12} = \frac{2}{3}$. Prices like $5 and $10 should remain readable.

$$
\begin{aligned}
S_n &= \sum_{i=1}^{n} i \\
    &= \frac{n(n+1)}{2}
\end{aligned}
$$

## Code gallery

Compare the keyword, identifier, string, number and comment in each pane. Click a block, type a character, and undo. The literal markup in the last samples must stay inert.

```js
const label = "<draft>";
console.log(label, 42); // preview only
```

```typescript
type Review = { name: string; ready: boolean };
const review: Review = { name: "Map", ready: true };
```

```python
def summarize(count: int) -> str:
    return f"{count} notes"
```

~~~Go example
func summary() { println("notes", 12) } // total
~~~

```rust
fn main() {
    let ready = true;
    println!("ready = {ready}");
}
```

```kt
val approved = listOf("Map", "Route").size
```

```postgres
SELECT stage, count(*) FROM reviews GROUP BY stage;
```

```bash
printf '%s\n' '[[README]]' '![[sample-mermaid.mmd]]'
```

```json
{ "stage": "draft", "reviews": 4, "active": true }
```

```diff
- draft
+ accepted
```

```text
**literal** <br> :rocket: $x$ -> [[README]]
```

```unknown-language
<example>Unrecognized language</example>
```

    An indented code block with a literal /embed command.

## Diagram gallery

Each diagram should load when it comes into view. Try zoom, fit, maximize, Escape and copy. After editing a nearby sentence, check that each diagram still has one toolbar.

### Mermaid flowchart

```mermaid
flowchart LR
  A[Draft] --> B{Reviewed?}
  B -->|Yes| C[Publish]
  B -->|No| D[Revise]
  D --> B
```

### Sequence

```mermaid
sequenceDiagram
  actor Author
  participant Editor
  participant Vault
  Author->>Editor: Edit a line
  Editor->>Vault: Save Markdown
  Vault-->>Editor: Saved
  Editor-->>Author: Show preview
```

### States

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Review
  Review --> Draft: Revise
  Review --> Published: Accept
  Published --> [*]
```

### Classes

```mermaid
classDiagram
  class Note {
    +String title
    +render()
  }
  class Review {
    +Boolean approved
  }
  Note "1" --> "*" Review
```

### Relationships

```mermaid
erDiagram
  NOTE ||--o{ REVIEW : receives
  NOTE {
    int id PK
    string title
  }
  REVIEW {
    int id PK
    int note_id FK
  }
```

### Timeline

```mermaid
gantt
  title Review week
  dateFormat YYYY-MM-DD
  section Docs
  Draft :done, d, 2026-06-01, 2d
  Review :active, r, after d, 2d
  Publish :milestone, after r, 0d
```

### Distribution

```mermaid
pie showData
  title Review status
  "Published" : 8
  "Pending" : 4
```

### Linked Mermaid files

The first chart uses a short file extension. The second is a mind map.

![[sample-mermaid.mmd|Approval path]]

![[renderer-lab/topics.mermaid|Review topics]]

### PlantUML sequence

```plantuml
@startuml
actor Author
participant Editor
database Vault
Author -> Editor : Publish
Editor -> Vault : Save
Vault --> Editor : OK
@enduml
```

### PlantUML activity

```puml
@startuml
start
:Review draft;
if (Ready?) then (yes)
  :Publish;
else (no)
  :Return to author;
endif
stop
@enduml
```

### Linked PlantUML files

![[showcase-sequence.puml|Handoff]]

![[renderer-lab/services.plantuml|Components]]

### Excalidraw

![[showcase.excalidraw|Workspace map]]

### draw.io

![[renderer-lab/pipeline.drawio|Publishing pipeline]]

### Standalone views

Open [[renderer-lab/review.dsl|Structurizr C4]] or [[renderer-lab/board.canvas|Canvas]] in its own view. Return here with the browser Back button. Both links should remain ordinary links.

## Vault views

The inline table lists only lab files. The next view selects the named **Inventory** view from a separate Base file.

```base
filters: file.inFolder("renderer-lab")
views:
  - type: table
    name: Lab files
    order:
      - file.name
      - file.ext
    limit: 10
```

![[renderer-lab/inventory.base#Inventory|Inventory]]

## Media

The same three checkpoints appear twice. First as a relative Markdown image, then as a vault embed with a custom label.

![Draft, review and publish](./checkpoints.svg)

![[renderer-lab/checkpoints.svg|Three checkpoints]]

### External players

These two players need network access. Playback is optional. The first is a YouTube frame and the second is a direct MP4 with browser controls.

![Zoo clip](https://www.youtube.com/watch?v=jNQXAC9IVRw)

![Flowers](https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4)

## Final checks

- [ ] Fold a heading and expand it. No diagram should overlap the next heading.
- [ ] Use `/embed` on a blank line. Choose a file, check the preview and undo.
- [ ] Resize the panes. Verify the images, tables and diagrams still fit.
- [ ] Try a second browser tab. Compare selections, then undo any test edits.
- [ ] Export this note. Compare the first heading and this last checklist.

[Return to the top](#renderer-lab)
