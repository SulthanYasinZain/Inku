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

**Rule:** no accent colors; color is reserved for state (error/success) only. No gradients, tinted badges, or decorative shadows. If a dialog is needed, allow one soft elevation.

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
- **Motion:** The signed-in workspace does not animate. On the public landing page, a quiet ink-dot field may breathe behind the hero; fade the dots away from the copy rather than tinting the canvas. Stop the field when the hero is out of view or the tab is hidden, offer a pause control, and render a static field for `prefers-reduced-motion`.

## Landing preview

Keep the 16:10 preview frame in `src/Landing.tsx` as an explicit placeholder until a real editor screenshot exists. To fill it, add `public/landing-preview.webp` (preferably 1600 × 1000) and set `PREVIEW_IMAGE` to `'/landing-preview.webp'`. The frame reserves the same space before and after the swap.

## Voice

Write plainly and with care in Indonesian and English. Name the action directly, explain unavailable features honestly, and never use exclamation marks. A literary touch is welcome in prose, not in control labels or errors.
