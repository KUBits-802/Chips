# Khips design

The visual design for Khips. Every UI ticket follows this file. Domain terms come from `CONTEXT.md`.

## Direction

The layout and speed are PokerNow-clean, and casino touches are used only on the moments that matter. People use the app on phones in the middle of a physical card game, so readability and speed come first. Decoration goes on the balance, wins and celebrations, and nowhere else.

- **Dark only.** No light theme in v1.
- **Mobile-first.** Design for a 375px-wide phone first, then scale up to desktop.

## Color

Four accents, each with exactly one meaning. Never use an accent for decoration only.

| Token | Hex | Use |
|---|---|---|
| `bg` | `#0B0F0D` | Page background |
| `surface` | `#141A17` | Cards, sheets, tab bar |
| `surface-2` | `#1C2420` | Raised layers: inputs, popovers, hover |
| `border` | `#26302B` | Dividers and outlines |
| `felt` | `#1F7A4D` | Primary actions, active tab, focus ring |
| `gold` | `#D4AF37` | Gains, rewards, prizes, first place, celebrations |
| `red` | `#D64545` | Losses, overdue, destructive actions, errors |
| `text` | `#ECEFEA` | Body text |
| `muted` | `#8A968F` | Secondary text, timestamps, placeholders |

Rules:
- Body text meets WCAG AA contrast against `bg` and `surface`.
- Gold text never sits on a `felt` background.
- The felt texture (a subtle noise over `felt`) appears only on the home balance card.
- Chip denomination colors (white 1, red 5, green 25, black 100, purple 500, orange 1,000) exist only inside the Blender chip-stack render. They are never UI colors.

## Type

| Role | Font | Where |
|---|---|---|
| Display | Bebas Neue | Wordmark, page headings, the big home balance, celebration screens |
| UI | Inter, with IBM Plex Sans Thai as the fallback | Everything else |
| Numbers | JetBrains Mono, tabular digits | Every chip amount, everywhere |

Thai must render correctly anywhere a player can type free text: game tags, notes, tip messages, loan terms and challenge text.

## Amounts

- Show plain numbers with thousands separators and a small chip icon, for example `1,250`.
- Gains are gold with a `+` sign, and losses are red with a `−` sign. A neutral balance uses `text`.
- Never abbreviate an amount (no `1.2k`). Exact amounts matter in a ledger.

## Layout and navigation

- **Phone:** a top bar (wordmark, notification bell) and a bottom tab bar.
- **Desktop:** the same tabs move to a left sidebar.
- **Player tabs:** Home · Send · Loans · Challenges · More
  - Home: balance, daily reward claim, incoming payment requests, recent activity
  - Send: transfer, tip, payment request
  - Loans: my loan contracts as lender and borrower, offers
  - Challenges: open, running and past challenges
  - More: leaderboard, audit log, seasons, profile
- **Admin tabs:** Admin replaces Send, because admins hold no chips.

## Shape and spacing

- Corner radius: 12px on cards and sheets, 8px on buttons and inputs, fully round on chips and avatars.
- Spacing: a 4px grid.
- Touch targets: at least 44 × 44px.
- Icons: Lucide, 20px in the UI and 24px in the tab bar.

## Brand

- Name: **Khips**.
- Wordmark: "KHIPS" in Bebas Neue next to a chip icon. Use it until the Blender logo arrives.

## Assets

- Source files: `assets/blender/` (Git LFS). See `assets/README.md`.
- **Rendered images** (WebP, with PNG where transparency needs it) cover the home chip-stack illustration, icons and backgrounds.
- **Live 3D** (Threlte) appears in exactly two places: the daily reward chip flip and the challenge win chip burst. Load it lazily, and fall back to the static render when reduce-motion is on or WebGL is unavailable.
- **Avatars:** colored initials in v1, with the color derived from the player's username. Blender avatar choices come in a later ticket.

## Motion and sound

- Chip movements animate briefly: the balance counts up or down, and a chip "flies" on a transfer. Keep each under 400ms.
- **Celebrations** (gold treatment): daily reward claim, challenge win, tip received, loan contract fully repaid.
- Every other event gets a plain toast.
- Follow `prefers-reduced-motion`: no flying chips and no count-ups, and amounts change instantly.
- Sound is off by default. A toggle in profile settings enables chip clinks and the win sound.

## States

- **Loading:** skeleton placeholders shaped like the content. No full-page spinners.
- **Empty:** one short sentence and the next action, for example "No loans yet." with an "Offer a loan" button.
- **Errors:** red inline text next to the field or action, using the server's domain error message. Never a generic "Something went wrong" when the reason is known (for example "Not enough chips").
- **Frozen or pending account:** a full-screen state explaining why, with the admin's **Reason**.

## Tooling

- Tailwind CSS v4. The tokens above are defined once as CSS variables and exposed as Tailwind theme values.
- Components: bits-ui primitives styled the shadcn-svelte way (dialog, sheet, dropdown, toast, tabs, input, button).
- No other UI kit.
