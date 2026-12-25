# DESIGN.md — Local Personal AI CS Tutor

## 1. Design Philosophy

* **Calm, distraction-free study studio:** The whiteboard is the hero (\~75–80% of the viewport). Chrome, controls, and telemetry stay quiet so focus remains on understanding CS concepts.
* **High-contrast legibility for long sessions:** Dark-mode first (reduces eye strain during multi-hour study) with an optional Light Mode toggle. Code, equations, and diagram arrows must remain sharp at a glance.
* **Instant state clarity:** At any second, the student can tell:
  1. Which **Objective** they are on.
  2. Whether they are on the **Main Canvas**, a **Branch Canvas**, or a **Quiz Canvas**.
  3. Whether the tutor is **Speaking**, **Listening (VAD)**, **Thinking**, or **Paused**.
* **Bilingual-ready (English + Egyptian Arabic):** UI chrome stays clean in English (or mirrored cleanly), while Arabic spoken transcripts, branch notes, and optional Arabic cues render with proper `dir="rtl"` and Arabic-friendly sans-serif typography, keeping CS code/identifiers strictly `dir="ltr"`.

---

## 2. Color Palette & Semantic Tokens

Use CSS custom properties in `frontend/src/styles/tokens.css` so Excalidraw and React chrome stay visually unified.

### Dark Mode (Default)

| Token | Hex | Usage |
| --- | --- | --- |
| `--bg-app` | `#0F1117` | Main app shell & sidebar background |
| `--bg-surface` | `#161B22` | Cards, panels, modals, code blocks |
| `--bg-elevated` | `#1F2631` | Hover states, active pills, input fields |
| `--bg-canvas` | `#12151C` | Excalidraw canvas background |
| `--border-subtle` | `#2A313D` | Dividers, panel borders |
| `--text-primary` | `#E6EDF3` | Headings, primary labels, tutor text |
| `--text-secondary` | `#9BA3B0` | Timestamps, secondary metadata, hints |
| `--accent-main` | `#4F8CFF` | Main lesson track, active objective, primary buttons |
| `--accent-branch` | `#F59E0B` | Branch canvas banner, branch indicator, side-topic nodes |
| `--accent-quiz` | `#A855F7` | Quiz mode banner, submit button, quiz rubric card |
| `--state-listening` | `#22C55E` | Active mic / VAD listening pulse, passed quiz |
| `--state-speaking` | `#38BDF8` | Tutor speaking waveform / active beat highlight |
| `--state-warn` | `#EF4444` | Interrupt/stop, wrong quiz highlight, VRAM/server error |

### Whiteboard DSL Semantic Colors (Excalidraw Shapes)

| DSL `kind` / `style` | Stroke | Fill (Low Opacity) |
| --- | --- | --- |
| `box` / `ellipse` / `diamond` | `#93C5FD` | `#1E293B` |
| `code` | `#64748B` | `#0B0F17` |
| `equation` | `#C084FC` | `#1E1B2E` |
| `note` | `#FBBF24` | `#292112` |
| `highlight: focus` | `#38BDF8` | `#0C2D48` |
| `highlight: warn` | `#F87171` | `#3B1518` |
| `highlight: success` | `#4ADE80` | `#123120` |

---

## 3. Typography

* **UI Sans (English):** `'Inter', system-ui, -apple-system, sans-serif`
* **Arabic Support:** `'Cairo', 'IBM Plex Sans Arabic', 'Segoe UI', sans-serif` (applied via `:lang(ar)` or `.rtl-text`)
* **Code / Memory Addresses / Equations:** `'JetBrains Mono', 'Cascadia Code', monospace`
* **Scale:**
  * Page / Lecture Title: `18px` (`600`)
  * Section / Objective Header: `14px` (`600`)
  * Body / Transcript / Hints: `13.5px` (`400`, line-height `1.5`)
  * Badges / Breadcrumbs / Shortcuts: `11.5px` (`500`, uppercase tracking where appropriate)

---

## 4. Layout Anatomy

### 4.1 Live Tutoring Workspace (`TutorView`)

Fixed full-viewport (`100vh`, `overflow: hidden`) split into three zones:

```text
+-------------------------------------------------------------------------+
| TOP BAR (48px)                                                          |
| [← Lectures]  [Obj 1 ✓] [Obj 2 ●] [Obj 3]   |  [EN / ar-EG] [⚙] [End]   |
+---------------------------------------------------+---------------------+
| MODE BANNER (32px, shown only in Branch or Quiz)  | RIGHT SIDEBAR       |
| Branch: Main > External Frag. [Return to Main]    | (300px–340px)       |
+---------------------------------------------------+                     |
|                                                   | 1. Status & Voice   |
|                                                   |    [Mic: Auto-VAD]  |
|             EXCALIDRAW WHITEBOARD                 |    [Hold Space PTT] |
|                 (Flex 1, ~78%)                    |    [Pause] [1.0x]   |
|                                                   |    [Replay][Simpler]|
|   - Tutor draws via deterministic layout engine   |                     |
|   - Student hovers/clicks to point                | 2. Lesson Track     |
|   - Freehand/shape tools unlocked in Quiz mode    |    (Main + Branches |
|                                                   |     + live caption) |
|                                                   |                     |
|   [Bottom-left pill: Pointing at "Page Table"]    | 3. Text Fallback    |
|                                                   |    [Ask in text...] |
+---------------------------------------------------+---------------------+
```

* **Top Bar (48px):**
  * Left: Back to Lectures + horizontal Objective pill stepper (`✓` completed, `●` active, lock/dot upcoming).
  * Right: Active language badge (`EN` or `ar-EG`), `Switch Lang & Resume` icon button, `Settings` gear, `End Session` button.
* **Mode Banner (32px, conditional):**
  * Hidden during normal Main Canvas teaching.
  * **Amber (`--accent-branch`)** when inside a side-question branch: `Main: <Objective>  ›  Branch: <Title>` + prominent `[Return to Main]` button.
  * **Purple (`--accent-quiz`)** when inside an Objective Quiz: `Quiz: <Objective Task>` + `[Ask Hint]` + `[Submit Drawing]` button.
* **Right Sidebar (320px, collapsible to 48px icon rail):**
  * **Voice & Playback Card:** Live status dot (`Speaking`, `Listening`, `Thinking`, `Idle`), Auto-VAD toggle, `Hold Space` Push-to-Talk indicator, `Pause/Resume`, `Speed (0.75x–1.75x)`, `Replay Last Beat`, and `Redraw Simpler`.
  * **Lesson Track & Live Caption:** Compact scrollable feed showing the current spoken beat caption and a mini tree of Main → Branches. Never turns into a noisy chat app—keep it scannable.
  * **Text Fallback Input:** Single-line input pinned at the bottom for silent study or typing exact code/equations.

### 4.2 Lecture Prep Screen (`PrepView`)

Centered single-column layout (`max-width: 880px`) with two states:

1. **Upload & Configure:** Drag-and-drop zone (PDF, PPTX, DOCX, MD, PNG), OCR toggle (`Standard` vs. `Scanned / Arabic`), Vision toggle (`Offline Local mmproj` vs. `$0 Vision API`), and a live 4-step progress bar (`Extracting PDF` → `Describing Diagrams` → `Building Objectives` → `Ready`).
2. **Sanity Preview:** Expandable Objective cards showing extracted equations, code snippets, diagram descriptions, and the generated quiz prompt. Each card has an inline `Edit` button and a top-right `Start Lesson (English)` / `Start Lesson (Egyptian Arabic)` CTA.

### 4.3 Post-Session Reflection Modal (`ReflectionModal`)

Shown cleanly when clicking **End Session**:

* **Header:** Session duration, objectives completed, and Obsidian save confirmation (`Saved to AI-Tutor/sessions/...`).
* **Quiet Update Indicator:** Short 2–3 bullet summary of what the tutor noticed and updated in `learning-profile.md` (collapsible).
* **Optional Heavy Questions (0–2 max):** Only rendered if the reflector flagged an ambiguous preference; each has quick-pick chips + a `Skip & Close` button so ending a session is never a chore.

### 4.4 Settings Drawer (`SettingsDrawer`)

Slide-over right drawer (`420px`) grouped into 4 compact sections:

1. **Obsidian Vault:** Path input + green/red validation badge.
2. **Local LLM (`llama-server`):** Base URL, health pill, VRAM/context note (`-c 6144`), and optional Start/Stop controls.
3. **Providers (\$0 Offline-First):** Clean segmented toggles for **LLM**, **Vision**, **STT** (`small.en` Ready; `ar-EG` status + copyable download command), and **TTS** (`Piper Local` vs. `$0 Edge TTS`).
4. **Audio & VAD:** Mic device selector, VAD sensitivity slider, Push-to-Talk key (`Space`).

---

## 5. Whiteboard Visual & Layout Rules

* **Zone Grid:** The deterministic layout engine divides the active canvas into predictable zones (`header`, `left`, `center`, `right`, `bottom`) with a minimum **32px** gap between elements so shapes never collide.
* **Readable Sizing:**
  * Standard concept boxes: `min-width: 180px`, `padding: 14px`, font size `16px`.
  * Tables: aligned cell grid with distinct header row fill and `14px` monospace/sans text.
  * Code blocks: dark fill (`#0B0F17`), `14px` monospace, left-aligned.
* **Pointer Feedback:** When the student hovers or clicks a semantic element, show a subtle bottom-left HUD pill on the canvas (`Pointing at: "Page Table Row 2"`) so they know the tutor sees what they're referencing.
* **Canvas Transitions:**
  * Entering a **Branch** freezes the Main Canvas and opens a clean canvas with a subtle amber top border.
  * Entering a **Quiz** pins the task prompt as a non-intrusive card at the top-left and activates Excalidraw's drawing toolbar (pen, rectangle, arrow, text, eraser).

---

## 6. Interaction & Motion Guidelines

* **Barge-in responsiveness:** Interrupting via voice or `Space` must visually switch the status indicator to `Listening` and halt playback within **<200 ms**.
* **Smooth viewport framing:** After each beat's DSL actions are applied, gently pan/zoom (`scrollToContent`) only if new elements fall outside the current viewport—never jarringly reset the student's manual zoom.
* **Zero modal spam:** Never show popups, toast storms, or feedback prompts during live teaching. Errors (e.g., `llama-server` unreachable or `mmproj` not loaded) appear as a single non-blocking inline banner with a clear action.