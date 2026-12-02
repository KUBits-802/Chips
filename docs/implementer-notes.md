# Implementer notes

How to use the Khips design system (`#17`). The theme itself is `DESIGN.md` at the repo root — read it before building UI.

## Using the UI kit

Import everything from one module (`apps/web/src/lib/ui/index.ts`):

```svelte
<script lang="ts">
  import { Amount, Avatar, Button, EmptyState, Field, Input, toast } from "#lib/ui/index.ts";
</script>
```

The kit is bits-ui primitives (Button, Dialog, Sheet, Dropdown, Tabs) styled the shadcn-svelte way, plus plain Svelte components. Do not add another UI kit.

## Tokens

Every DESIGN.md color, radius and font token is defined once in `apps/web/src/app.css` (`@theme`) and exposed as a Tailwind v4 utility. Use the classes; never hardcode a hex.

| Token | Utility | For |
|---|---|---|
| `bg` | `bg-bg`, `text-bg` | Page background |
| `surface` | `bg-surface` | Cards, sheets, tab bar |
| `surface-2` | `bg-surface-2` | Inputs, popovers, hover |
| `border` | `border-border` | Dividers and outlines |
| `felt` | `bg-felt`, `border-felt` | Primary actions, active tab, focus ring |
| `gold` | `text-gold`, `border-gold` | Gains, rewards, celebrations |
| `red` | `text-red`, `bg-red`, `border-red` | Losses, overdue, destructive, errors |
| `text` | `text-text` | Body text |
| `muted` | `text-muted` | Secondary text, timestamps, placeholders |
| radius | `rounded-card` (12px), `rounded-control` (8px), `rounded-full` | Cards/sheets, buttons/inputs, chips/avatars |
| fonts | `font-display`, `font-sans` (default), `tabular` | Bebas Neue display, Inter UI, JetBrains Mono amounts |

`tabular` is a custom utility: mono font + tabular digits. Wrap every chip amount in it.

## Shared components

- **`Amount`** (`<Amount value={1250} signed size="lg" />`): chip icon + thousands separators. `signed` gives gold `+` for gains and red `−` for losses; leave it off for a neutral balance. `animate` counts up/down. Use it for every chip amount, everywhere.
- **`Avatar`** (`<Avatar name={username} size={32} />`): colored initials, color derived from the username.
- **`toast("Title", { description, tone })`**: plain toasts for normal events. `tone: "gold"` only for celebrations (daily reward, challenge win, tip received, loan repaid); `"error"` for failures.
- **`EmptyState`**: one short sentence + the next action.
- **`ErrorText`** (or `Field error=`): inline red text next to the field. Pass the server's domain message ("Not enough chips"), never a generic one.
- **`LoadingState`** / **`Skeleton`**: skeleton placeholders shaped like the content. No full-page spinners.
- **`AccountStatus`**: the full-screen frozen/pending state with the admin's Reason. `(app)/+layout.svelte` already gates on it.
- **`Wordmark`**, **`ChipIcon`**, **`cn`**, **`formatChips`**: brand mark, chip glyph, class merge, exact amount formatting.

## Shell

`AppShell` (top bar with wordmark + bell, bottom tabs on phones, sidebar from `md` up) is mounted once in `apps/web/src/routes/(app)/+layout.svelte`. Pages render inside it with no chrome of their own. Tabs come from `apps/web/src/lib/shell/nav.ts`; admins get Admin instead of Send.

## Motion

`reducedMotion` is a reactive `prefers-reduced-motion` query; `motionMs(350)` returns `0` under it. Use `motionMs` for any JS-driven motion (Tween, transitions) so it collapses to instant. CSS animations already neutralize in `app.css`. Keep every animation under 400ms.

## Rules for a new component

From `DESIGN.md`:

- **Gold means gains, prizes, celebrations** — never decoration. Four accents, one meaning each: felt = primary/active, gold = gain, red = loss/error, muted = secondary.
- **Exact amounts, never abbreviated** — no `1.2k`; render with `Amount`/`formatChips` in the `tabular` style.
- **Thai-capable inputs** — anything a player types free text into (game tags, notes, tips, loan terms, challenge text) is an `Input`/`textarea`; the font stack includes IBM Plex Sans Thai. Set `lang="th"` on Thai textareas.
- Dark only, mobile-first at 375px, 4px spacing grid, ≥44×44px touch targets, Lucide icons at 20px (24px in the tab bar).
