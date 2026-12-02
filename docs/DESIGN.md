# Studio design

Since 2.0.1 the studio uses a **Soft Industrial** look: a monochrome, technical interface whose depth comes from soft layered shadows instead of borders. There is light from above and a short shadow lip below. The only accent is the logo's middle green (`#02FF49`), reserved for status and key actions. Light and dark themes are designed separately (System / Light / Dark switch in the top bar, remembered locally, no flash of the wrong theme on start).

- **Surfaces:**
  - level 0: window background
  - level 1: work panels
  - level 2: raised cards and controls
  - level 3: menus, popovers and dialogs
  - inset: fields, segmented tracks and switch tracks
- **Layout:**
  - the sidebar is a dark floating rail in both themes; the active item has a sliding indicator, and the collapsed rail shows free disk space as a small capsule
  - the top bar holds search, server status, the theme switch and the language menu
- **Controls:**
  - one custom listbox replaces native `<select>` everywhere and is keyboard accessible
  - switches are squared rockers; sliders have a hairline track with an accent fill and a narrow fader thumb
  - disclosures use a rotating chevron
  - keyboard focus is an inset ring that never spills outside the element
- **Type:** Golos Text is bundled locally with Cyrillic glyphs. Digits are tabular. Monospace is used only for timecodes and Latin technical labels.
- **Motion:**
  - one easing curve, `cubic-bezier(.16,1,.3,1)`
  - short press feedback; sliding selection indicators
  - staggered page entrance on the first view only
  - counters glide between real values
  - charts reveal dots, bars or lines in place
  - everything respects reduced-motion preferences

Tokens and component styles live in `frontend/src/theme.css`, loaded after the layout stylesheet `style.css`.

Each screen answers a practical question: Dashboard shows what is ready and what to start; Sources identifies the material to process; Analysis explains which moment to choose; Clip Studio previews the intended file; Library shows downloadable outputs; Queue identifies stages needing attention; Settings explains processing location and resource use.

Do not invent customers, results, data or metrics. E2E fixtures are explicitly labeled as authored QA material and use synthetic macOS speech. Responsive layouts are checked at 1440, 1366, 768 and 390 pixels: the sidebar collapses, forms reflow and queue tables become rows. The same interface is served on macOS (native window) and on Windows and Linux (default browser).
