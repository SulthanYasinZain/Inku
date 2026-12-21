# Inku design system

Inku is a writing workspace. Keep it quiet, legible, and light-only; let the writing carry the expression.

## Palette

| Role | Token | Value |
| --- | --- | --- |
| Page canvas and text on ink | `--color-canvas` | `#FAF9F7` |
| Solid surface | `--color-surface` | `#FFFFFF` |
| Quiet hover and inactive surface | `--color-raised` | `#F5F4F1` |
| Primary text, action, and focus | `--color-ink` | `#1C1917` |
| Supporting text | `--color-secondary-ink` | `#57534E` |
| Metadata and quiet controls | `--color-muted` | `#78716C` |
| Dividers | `--color-hairline` | `#E7E5E4` |
| Primary action hover | `--color-ink-hover` | `#292524` |

**Rule:** no accent colors in the UI chrome; color is reserved for state (error/success). Story covers are content and have their own palette below. No gradients, tinted badges, or decorative shadows in the UI chrome. If a dialog is needed, allow one soft elevation.

## Type

- `--font-sans`: ui-sans-serif, -apple-system, Segoe UI, Roboto, Helvetica, Arial, then sans-serif for UI.
- `--font-serif`: Iowan Old Style, Palatino Linotype, Palatino, Sourceserif 4, Georgia, then serif for the wordmark, editor, and literary copy. Use installed fonts only; no network fonts.
- UI: 16px base, 14px small, 12px tiny, all at 1.4 line-height. Use uppercase and 0.02em tracking for tiny labels, not sentence copy.
- Headings: 32px at 1.2 with −0.02em tracking. The library wordmark is 24px. Prose uses a 1.6 line-height.

## Space and components

- Use a 4px rhythm: 8–12px within a group, 24–32px between groups, and at least 20px page gutters. Center the login column and cap it at 380px.
- **Button:** 44px minimum target in both directions; ink fill, off-white text, ink-hover on hover. Make pending or disabled actions explicit in copy rather than relying on color.
- **Input:** Use a white surface, ink text, and a visible neutral boundary with 3:1 contrast. Keep labels visible and place help or errors next to the field.
- **Hairline:** Use a single 1px neutral divider between regions, not to outline decorative cards or as the sole boundary of a control.
- **Focus:** Show a 2px ink outline with a 2px offset on keyboard focus. Keep body text at AA contrast and keep focus outlines clear of clipping.
- **Motion:** The signed-in workspace has no ambient or entrance motion. Shelf books may lift briefly on interaction as described below. On the public landing page, a quiet ink-dot field may breathe behind the hero; fade the dots away from the copy rather than tinting the canvas. Stop the field when the hero is out of view or the tab is hidden, offer a pause control, and render a static field for `prefers-reduced-motion`.

## Library shelf and covers

- Lay out the five story slots on neutral hairline shelves, three across on desktop and two at smaller widths (one on the narrowest screens). A plank under each row and a soft contact shadow ground the books; no imitation wood or background texture. Unused slots are quiet outlined buttons that create a story. At capacity, the New story control remains disabled with a visible explanation.
- A hardcover has a front, a 32px spine and a visible top page edge. Use CSS perspective, cloth-grain gradients on the binding and paper lines on the page edge. Faces are decorative; the book's real link and actions button are in one semantic list item. Use the local serif for the story title, clamped to three lines on the front, and a small Inku imprint. Preserve full titles in accessible names.
- On hover or keyboard focus, lift the book slightly and deepen the contact shadow. Reduced motion uses one near-front-facing, still-dimensional resting pose with no transform or shadow animation. Reveal story actions on hover or focus, and always show them for touch.
- Covers default to Stone and can be changed along with the story title. The same eight named options appear in both languages. Stamping is cream `#F5F1E8`; darken the Ochre binding face with 7% black and keep its swatch at the base value so the small lettering meets AA contrast. Grain only darkens the binding.

| Cover | Base color |
| --- | --- |
| Stone | `#57534E` |
| Oxblood | `#7F1D1D` |
| Forest | `#1F3D2B` |
| Navy | `#1E3A5F` |
| Ochre | `#8A6A2F` |
| Plum | `#4A2E4A` |
| Teal | `#1F4E4E` |
| Charcoal | `#1C1917` |

## Landing preview

Keep the 16:10 preview frame in `src/Landing.tsx` and show a real editor screenshot in the current UI language. Capture at 1600 × 1000 using only synthetic stories, with no personal or account information. Use `public/landing-preview.webp` (`/landing-preview.webp`) for Indonesian and `public/landing-preview-en.webp` (`/landing-preview-en.webp`) for English. Keep the reserved layout space and localize the image's alternative text.

## Voice

Write plainly and with care in Indonesian and English. Name the action directly, explain unavailable features honestly, and never use exclamation marks. A literary touch is welcome in prose, not in control labels or errors.
