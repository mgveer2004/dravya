# Dravya Healthcare — Mobile UI Design System

You are building **Dravya Healthcare** (`DRAVYA HEALTHCARE`, motto: *"Rooted in Knowledge."*), an enterprise pharmaceutical field-force mobile application (React Native + Expo, Android & iOS) with a **warm-cool modern executive** visual identity.

The interface must feel calm, luminous, light-first, and precision-crafted—anchored in crisp white surfaces, a subtle champagne-gold ambient glow, satin metallic gold highlights matching the circular Dravya medallion logo, and refined cool-slate neutrality. Never generate generic SaaS dark-navy walls, bright orange washes, or muddy beige backgrounds.

---

## 1. Brand Assets & Identity

- **Brand Name:** `DRAVYA HEALTHCARE` (MR Home header wordmark, Login card heading, Terms modal eyebrow, privacy curtain)
- **Tagline / Motto:** `Rooted in Knowledge.`
- **Logo Asset:** `apps/mobile/assets/images/logo.png`
- **Logo Treatment:** Always render clipped into a perfect circle (`borderRadius: 9999`, `overflow: 'hidden'`) so the square black corners are completely invisible. Wrap in a thin `1.5px` soft gold halo ring (`#E8C868`) with a faint warm glow shadow on Login, and a crisp `1px` ring (`#E5CFA0`) in the Home header.
- **Iconography:** Single-weight rounded outline icons (20–24px, `1.75px` stroke, e.g., Lucide / Ionicons outline) — never mix filled chunky cartoons with thin outlines, and never use raw emojis as UI icons.

---

## 2. Color Palette (Strict — No Off-Palette Hex Codes)

### Canvas & Surfaces (Light-First Hierarchy)
- **Background (Main Canvas):** `#F8F9FB` — Crisp cool off-white (never yellow, cream, or beige) so pure `#FFFFFF` cards (`1px solid #E8EBF0` + soft shadow) pop with strong depth
- **Ambient Header Glow (Login / Terms / secondary screens):** `#FFF5D6` (at 75% opacity) → `#FFF9E8` (at 35% opacity) → `#F8F9FB` (0%) — Soft champagne-gold warmth behind the top of the screen only; never a hard-edged banner box and never orange
- **MR Home Golden Header Band (two-zone header):** Base `#FFF0BD` with a luminous glossy highlight built from `#FDE38D` (golden bloom) and `#FFF6D6` (pale crown) — warm rich gold, never harsh orange, never flat beige. It sits edge-to-edge (status bar included) behind the top brand bar, greeting, `Rooted in Knowledge.` and Area Code pill, and ends with a smooth feathered, `28px`-rounded lower edge directly **behind the top ~35% of the Hero Route Card**, so the card straddles the seam between the golden zone above and the `#F8F9FB` canvas below. Header badges and the unread dot sit on this band.
- **Surface (Primary Cards, Modals, Bottom Bar):** `#FFFFFF` — Pure crisp white
- **Surface Elevated / Tinted (Soft Highlights, Selected Chips):** `#FBF7EA` — Barely-there champagne tint
- **Surface Muted (Input Fills, Disabled States, Skeletons):** `#F3F4F6` — Cool-neutral mist (creates warm + cool balance)
- **Backdrop Scrim (Popup Modals):** `rgba(24, 26, 32, 0.48)` — Smooth dimmed overlay

### Brand Gold & Primary Actions
- **Primary Gold (Satin Hero Gradient Start):** `#EBC351` — Luminous champagne-gold top highlight
- **Primary Gold (Satin Hero Gradient End):** `#D4A426` — Rich metallic gold base (strictly gold, zero orange shift)
- **Primary Gold Pressed:** `#C2931B` — Subtle tactile press state
- **On-Gold Ink (Text & Icons on Satin Gold):** `#1C1914` — Deep warm espresso-charcoal (WCAG AAA contrast on gold)
- **Gold Text / Accent on White (Burnished Gold):** `#9A7008` — High-contrast gold for eyebrows, links, active icons, and focus borders on light surfaces
- **Gold Border / Halo:** `#E8D08B` — Delicate metallic trim for logo rings, hero edge highlights, and Joint Visit banners
- **Neutral Action Anchor (Sparing Submit Buttons — `Sign In`, `I Agree`):** `#23262F` — Soft charcoal graphite (never pure `#000000`, never heavy dark navy, never used for large cards or headers)
- **On-Neutral-Anchor Text:** `#FFFFFF`

### Text Hierarchy (Cool-Warm Ink Balance)
- **Text Primary (Headings, Titles, Key Values):** `#1C1E26` — Refined charcoal ink
- **Text Secondary (Body Copy, Subtitles, Labels):** `#5E6573` — Balanced cool slate
- **Text Muted (Placeholders, Captions, Inactive Icons):** `#8D95A5` — Soft slate (never use for critical labels)

### Borders & Dividers
- **Border Subtle (Cards, Bottom Bar, Dividers):** `#E8EBF0` — Hairline cool-neutral edge (`1px`)
- **Border Input Default:** `#DCE0E7`
- **Border Input Focus:** `#C9971A` (Burnished gold focus ring)

### Semantic Status Colors (Soft Tinted Pills — Never Loud Solid Blocks)
- **Success (Synced, Met, Active, Approved):** Text/Icon `#157A42` · Background `#ECFDF3` · Border `#C6F0D8`
- **Warning (Offline Queue, Pending, Unapproved Deviation):** Text/Icon `#9A6300` · Background `#FEF8E7` · Border `#F6DF9F`
- **Error / Alert (Off-Duty, Rejected, Red Alert, Destructive — matches logo crimson):** Text/Icon `#C83E32` · Background `#FEF2F1` · Border `#F8CECA`
- **Info (Area Code Pills, Coverage Badges, Secondary Cool Accent):** Text/Icon `#3655B3` · Background `#F0F4FF` · Border `#D6E0FA`

---

## 3. Typography & Responsive Text Safety

- **Primary Font Family:** `Plus Jakarta Sans` (loaded via `@expo-google-fonts/plus-jakarta-sans` with clean system fallback `System` / `Roboto` / `SF Pro Text`).
- **Numeric Precision:** Apply `fontVariant: ['tabular-nums']` to all KPI counts (`0 / 3`, `42`), stop badges, timers, and timestamps so numbers align cleanly and never jitter.
- **Scale & Weights:**
  - `Display / Greeting` — `24px` · Line height `30px` · Weight `700` · Letter spacing `-0.4px`
  - `Screen Title` — `20px` · Line height `26px` · Weight `700` · Letter spacing `-0.3px`
  - `Section Heading` — `16px` · Line height `22px` · Weight `600` · Letter spacing `-0.15px`
  - `Card Title / Button` — `15px` · Line height `20px` · Weight `600` · Letter spacing `0px`
  - `Body` — `14px` · Line height `20px` · Weight `400`
  - `Label / Chip` — `12px` · Line height `16px` · Weight `600`
  - `Eyebrow / Micro` — `11px` · Line height `14px` · Weight `700` · Uppercase · Letter spacing `0.8px`
  - `KPI Metric Value` — `22px` · Line height `26px` · Weight `700` · `tabular-nums`
- **Overflow & Small-Screen Protection (Mandatory):**
  - Never allow button labels, status pills, or tab labels to break mid-word (e.g., `Refres / h`). Always pair compact buttons/pills with `numberOfLines={1}` and adequate horizontal padding.
  - Set `maxFontSizeMultiplier={1.25}` on headers, pills, KPI values, and buttons so large Android system font settings never shatter alignment.
  - Every flexible text element inside a horizontal `flexDirection: 'row'` must have `flexShrink: 1` (or `flex: 1`) so long names or area codes truncate cleanly with an ellipsis instead of pushing icons off-screen.

---

## 4. Spacing Scale & Cross-Device Layout Grid

Use a strict **4px base unit**: `4, 8, 12, 16, 20, 24, 32, 40, 48px`. Zero arbitrary values (no `13px`, `17px`, `22px`).

- **Screen Horizontal Padding:** `20px` on standard devices (`≥ 375dp`), `16px` on compact devices (`< 375dp`).
- **Vertical Section Rhythm:** `20px` between major sections; `12px` between cards inside a group; `16px` internal card padding (`20px` on hero and modal cards).
- **Safe Areas:** Always respect top status bar and bottom gesture-bar insets via `react-native-safe-area-context`. Add extra bottom scroll padding (`bottomInset + 88px`) on every `ScrollView` / `FlashList` so the last card clears the bottom tab bar comfortably.
- **Touch Targets:** Minimum `44 × 44px` hit area (`minHeight: 44` or `hitSlop={8}`) for every tappable icon, pill, checkbox, and button.
- **Responsive Grids:** Use percentage/flex widths (`flex: 1` with `gap: 12`) for the 3-column KPI strip and 2×2 Quick Actions grid—never hardcode pixel widths that overflow on `360dp` Android phones.

---

## 5. Border Radius

- **Small (`10px`):** Inputs, small icon badges, compact inner tiles
- **Medium (`14px`):** Standard buttons, secondary outlined action rows
- **Large (`18px`):** Standard content cards, KPI cards, quick-action cards
- **XLarge (`22px`):** Hero `Start Today's Route` card, Login floating card, Popup Modals
- **Full (`9999px`):** Logo medallion, avatars, status pills, area code chips, active bottom-tab indicator

---

## 6. Elevation & Glossy Depth (iOS + Android Parity)

Avoid harsh black drop shadows. Use soft warm-neutral elevation combined with a `1px` crisp border so cards look identical on Vivo, Samsung, Pixel, and iPhone.

- **Subtle Card (KPI, Quick Actions, List Cards):**
  - Border: `1px solid #E8EBF0`
  - iOS: `shadowColor: '#1C1E26'`, `shadowOffset: { width: 0, height: 2 }`, `shadowOpacity: 0.04`, `shadowRadius: 8`
  - Android: `elevation: 1`
- **Elevated Surface (Login Card, Hero Route Card, Bottom Nav):**
  - Border: `1px solid #E8D08B` (on Hero Gold card) or `1px solid #E6E9EF` (on white cards)
  - iOS: `shadowColor: '#8A6B1E'`, `shadowOffset: { width: 0, height: 6 }`, `shadowOpacity: 0.10`, `shadowRadius: 16`
  - Android: `elevation: 3`
- **Popup Modal:**
  - Border: `1px solid #EAECEF`
  - iOS: `shadowColor: '#1C1E26'`, `shadowOffset: { width: 0, height: 12 }`, `shadowOpacity: 0.14`, `shadowRadius: 24`
  - Android: `elevation: 6`
- **Subtle Glossy Sheen (Hero Card & Top Glow Only):** Achieve a refined satin finish with a subtle top-edge inner highlight (`borderTopColor: 'rgba(255,255,255,0.65)'`) and soft 2-stop gold gradient (`#EBC351` → `#D4A426`)—never plastic glassmorphism or heavy neon glare.

---

## 7. Component Patterns

### Buttons
- **Hero Route Action (`Start Today's Route →`):** Full-width, `minHeight: 76px`, `borderRadius: 22px`, satin gold gradient (`#EBC351` → `#D4A426`), `#1C1914` bold title + subtle stop-count subtitle, soft circular white/gold arrow pill on the right. Disabled state (No Visits / Off-Duty / Benched) drops to `#F3F4F6` fill with `#5E6573` text and `#E2E5EB` border.
- **Primary Form Button (`Sign In →`, `I Agree`, `Continue`):** Full-width, `height: 50px`, `borderRadius: 14px`, `#23262F` fill, `#FFFFFF` `15px` semi-bold text. Disabled opacity `0.45`.
- **Secondary Outlined Button (`View Upcoming Planned Doctors`, `Decline`):** `height: 48px`, `borderRadius: 14px`, `#FFFFFF` fill, `1px solid #DCE0E7`, `#1C1E26` `14px` semi-bold text, optional `#9A7008` leading icon.
- **Tactile Feedback:** Smooth animated scale to `0.98` + `0.9` opacity on press (`Pressable` with `100ms` timing).

### Inputs
- `height: 50px`, `borderRadius: 12px`, `paddingHorizontal: 14px`, `#FFFFFF` fill (or `#F8F9FB` resting), `1px solid #DCE0E7` border.
- Focused state: `1.5px solid #C9971A` border with `#FFFFFF` fill.
- Labels sit above the input (`12px` semi-bold `#5E6573`, `marginBottom: 6px`), never cramped inside.

### Cards (KPI, Quick Actions, Stops)
- Pure `#FFFFFF`, `18px` radius, `16px` padding, subtle card shadow + `1px solid #E8EBF0`.
- **KPI Cards (3-column row):** Equal flex width (`gap: 10`), centered or left-aligned crisp `22px` tabular number, `11px` muted label underneath, subtle top-left tinted icon dot (never heavy colored card fills).
- **Quick Action Cards (2×2 grid):** Equal flex width (`gap: 12`), soft tinted circular icon container (`36px`, `#FBF7EA` fill + `#9A7008` icon), bold `14px` title, 1-line dynamic subtitle (e.g., My Planner shows tiny amber dot + today's first task or `Nothing scheduled today`).

### Floating Popup Modals (Terms & Consent, End Route Day Note)
- Centered or bottom-anchored crisp white card (`borderRadius: 22px`, `padding: 20px`, max width `92%` / `420px`) over `rgba(24, 26, 32, 0.48)` scrim.
- **Terms & Consent Modal:** Displays **only** the compact Acknowledgment & Consent summary (4 concise bullets, 1 checkbox, `Read full Terms & Conditions →` expandable link, and side-by-side `Decline` + `I Agree` buttons). Full 15-section Terms open inside a smooth scrollable view only when tapped.

### Status Pills & Area Code Chips
- `height: 28px`, `paddingHorizontal: 10px`, `borderRadius: 9999px`, `11px` semi-bold single-line text (`numberOfLines={1}`).
- Sync pill in top bar uses a `6px` colored status dot + concise label (`Synced` or `Offline · 2`).

### Bottom Navigation Bar (5 Icon-Only Modern Tabs)
- Tabs: **Home · Directory · Inbox · Products · Profile**
- Clean elevated bar (`backgroundColor: '#FFFFFF'`, `borderTopWidth: 1`, `borderTopColor: '#ECEEF2'`, `paddingBottom: Math.max(insets.bottom, 10)`, `height: 62 + insets.bottom`).
- **Icon-only** (no crowded text labels underneath), generously and evenly spaced across 5 equal `48 × 44px` touch targets.
- Active icon sits inside a soft luminous pill (`width: 48px`, `height: 36px`, `borderRadius: 9999px`, `#FBF3D5` fill) with `#9A7008` stroke (`2.1px`); inactive icons use `#8D95A5` stroke (`1.75px`). Add `accessibilityLabel` on every tab icon for accessibility and test stability.

### Loading & Empty States (Zero Visual Flash)
- Never flash an error or *"Route Not Downloaded"* card while local SQLite or initial API hydration is still running. Show a calm neutral shimmer/skeleton placeholder (`#EFECE4`) for that section until data resolves.
- **Online with no route:** when the device is online and the route request succeeds (or answers `404`) with no published route for today, show the calm empty state `No visits planned today. Please contact your ASM.`
- Reserve `Today's route isn't downloaded yet. Connect to the internet to download it.` strictly for a genuinely offline / unreachable-server state with no local route cached. Any other online failure shows `Couldn't load today's route. Pull down to try again.`

---

## 8. Motion & Smoothness Rules

- Run animations on the native thread (`useNativeDriver: true` or `react-native-reanimated`) at 60fps.
- Keep transitions crisp and restrained: `120ms` press feedback, `220ms` modal fade/scale, `250ms` tab pill transition. Never add bouncy cartoon springs or distracting parallax.
- Use `KeyboardAvoidingView` + `ScrollView` (`keyboardShouldPersistTaps="handled"`) on every form screen (Login, Change Password, Modals) so inputs never get hidden behind Android/iOS keyboards.

---

## 9. Non-Negotiable AI / Cursor Rules

1. **Zero Off-Palette Colors:** Import every color, spacing value, radius, and typography style from `apps/mobile/src/theme/tokens.ts`—never hardcode ad-hoc hex values inside screen files.
2. **Respect Light-First Luxury:** Never wrap entire screens, headers, or KPI cards in dark navy, heavy green, or bright orange blocks.
3. **Preserve All Logic & Tests:** UI redesign passes must keep all existing API contracts, SQLCipher persistence, `FLAG_SECURE` / DLP guards, and unit tests passing without altering business rules.
4. **Prevent Text & Layout Clipping:** Test mentally at `360px` width—every row needs `flexShrink: 1`, every pill needs `numberOfLines={1}`, and every scrollable view needs bottom safe-area clearance.
5. **When in Doubt, Add Whitespace:** Remove redundant borders, duplicate subtitles, and extra boxes before shrinking font sizes.