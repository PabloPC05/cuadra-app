This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md

---

# Cuadra mobile — project conventions (read before touching anything)

Cuadra is an expense-splitting app (groups, shared expenses, balances, "who owes whom"), in the
style of Settle Up / Tricount but with its own name and identity. UI language: **Spanish**.
This Expo app (SDK 58, React Native 0.88, Expo Router) targets **iPhone and Android** (web works too).
Product spec: `../SPEC.md` (written for the web client, the behaviour is the same). REST contract:
`../shared/api.ts`. A finished web client exists in `../web/src` — reuse its ideas and texts.

## Architecture (already built — use it, don't rebuild it)
- `src/lib/domain.ts` re-exports the shared pure domain (`../shared/types.ts`, `../shared/domain.ts`,
  `../shared/api.ts` types): `formatMoney`, `parseMoney`, `splitAmount`, `computeBalances`,
  `simplifyDebts`, `transactionEffects`, `validateTransaction`, `groupStats`, `todayISO`, `currencyInfo`,
  `CATEGORIES`, `CURRENCIES`, `MEMBER_COLORS`, all types. **Money is integer cents; never do float maths on money.**
- `src/lib/store.tsx`: `useStore()` (group list, me per group, server URL, createGroup, joinGroup,
  forgetGroup, refreshAll) and `useGroup(gid)` (group, transactions, balances, debts, meId, meMember,
  offline/notFound/canEdit flags, and every mutation: addTransaction, updateTransaction,
  deleteTransaction, updateGroup, addMember, updateMember, deleteMember, deleteGroup, setMe).
  `useGroup` refreshes live while its screen is focused; pass `{ live: false }` in sheets/modals that
  sit on top of a screen that already uses it.
- `src/lib/api.ts`: `ApiError` (message in Spanish, `details: string[]`, `network: boolean`).
- `src/lib/config.ts`: `shareLink`, `appLink`, `parseGroupLink`, `defaultServerUrl`.
- `src/lib/dates.ts`: `dayLabel` ("Hoy", "Ayer", "3 dic"), `monthLabel`, `longDate`, `isoFromDate`, `dateFromIso`.
- `src/lib/haptics.ts`: `haptics.selection() / success() / error() / warning()`.
- `src/theme/index.ts`: `useTheme()` → `{ dark, colors }` (iOS system colours, tint #0B7F70 / #2BD4BD),
  `typography` (Dynamic Type styles), `spacing`, `radius`, `MIN_TOUCH` (44), `SCREEN_MARGIN` (16).
- `src/components/ui/index.tsx`: `AppText`, `Icon` (SF Symbol on iOS + Material Symbol name on
  Android/web, both required, e.g. `<Icon ios="plus" android="add" />`), `ScrollScreen`, `Section`
  (inset grouped card), `Row`, `Button`, `HeaderButton`, `TextField`, `Avatar`, `MoneyText`,
  `EmptyState`, `Banner`, `Chip`. Use these. Screen-specific components go in `src/components/<area>/`.
- Routes and their presentation are declared in `src/app/_layout.tsx` (do not edit it; set titles and
  header buttons from your screen with `<Stack.Screen options={{ ... }} />` from `expo-router`).
- Installed native modules you may use: expo-router, expo-symbols, expo-haptics, expo-clipboard,
  expo-sharing, expo-file-system, @react-native-segmented-control/segmented-control,
  @react-native-community/datetimepicker, react-native-safe-area-context, react-native-screens,
  @react-native-async-storage/async-storage. React Native core `Share`, `Alert`, `ActionSheetIOS`,
  `RefreshControl`, `SectionList`, `KeyboardAvoidingView`. **Do not install anything else.**

## Apple Human Interface Guidelines (and Android parity) — required
- Native navigation: large titles on top-level screens, standard back buttons, header buttons in the
  navigation bar (text "Cancelar" left / bold "Guardar" right on modal forms, `HeaderButton`).
- Modality: creating/editing = modal sheet with Cancel/Save; confirmations of destructive actions with
  `Alert.alert` using `style: 'destructive'`; choices with ActionSheetIOS on iOS / Alert on Android.
- Inset grouped lists (`Section` + `Row`), 44 pt minimum touch targets, SF Symbols, system font,
  Dynamic Type (never disable font scaling on text), light/dark mode via `useTheme()` colours only
  (no hard-coded colours except member colours).
- Accessibility: every Pressable has `accessibilityRole` + `accessibilityLabel`; amounts read well
  ("te deben 12,00 €"); colour is never the only signal (also use text/sign).
- Feedback: `haptics.success()` after saving, `haptics.error()` on validation errors; pull-to-refresh
  on lists; `ActivityIndicator` while loading; keyboard never covers inputs (KeyboardAvoidingView or
  `ScrollScreen`, which sets `keyboardDismissMode`).
- Android: the same components look right with Material conventions (ripple is built in `Row`); use
  `Platform.select` where iOS-only APIs (ActionSheetIOS) are involved. Respect safe areas.

## Rules for agents
- Only edit the files your task assigns to you. Shared files (`src/lib/*`, `src/theme/*`,
  `src/components/ui/*`, `src/app/_layout.tsx`, `app.json`, `package.json`, `../shared/*`) are
  read-only for you; if you need a change there, say so in your final report.
- No git commands. No package installs.
- Checks before finishing (from `mobile/`): `npx tsc --noEmit` must be clean for your files, and
  `npx expo export --platform web --output-dir /tmp/<unique-name>` must bundle. Optionally
  `npx expo export --platform ios --output-dir /tmp/<unique-name>` (Hermes bundle).
- If `node` crashes at startup because of LD_LIBRARY_PATH, prefix commands with `env -u LD_LIBRARY_PATH`.

---

# v2 — Settle Up parity (free + premium features). Read this too.

New shared types (`../shared/types.ts`): Member `weight` (default share), `paymentInfo`, `photo`;
Group `simplifyDebts`, `reminders`, `archived`, `fixedRates`, `customCategories`, `readToken`;
Transaction `receipts`, `recurrence`, `recurringFrom`, `itemization`, `createdBy`, `updatedBy`;
`Activity`, `Attachment`, `RatesTable`, `Access`. New domain helpers (`../shared/domain.ts`, bottom):
`rateBetween`, `suggestedRate`, `isScheduled`, `activeTransactions`, `occurrenceDate`,
`occurrencesBetween`, `recurrenceLabel`, `pairwiseDebts`, `settlementPlan`, `whoPaysNext`,
`defaultSplit`, `categoriesFor`, `categoryInfo`, `guessCategory`, `splitFromItems`,
`parsePaymentInfo`, `reminderText`, `filteredStats`. New API routes: `../shared/api.ts` header.

`useGroup(gid)` now also returns: `active` (transactions that count today), `scheduled`
(future-dated, "Programados"), `access` / `readOnly` (read-only link), `archived`, `debts`
(= settlementPlan, respects the simplify setting), `nextPayer` ("Le toca pagar a…"), `categories`
(built-in + custom), `pending` (offline queue), and actions `loadActivity`, `uploadAttachment(uri,
type)`, `attachmentUrl(aid)`, `nudge`, `getRates`. `canEdit` is false when offline, read-only or archived.
`useStore()` adds `getRates`, `outbox`, `notifications`. The api client sends `X-Cuadra-Author` automatically.

New routes (declared in `_layout.tsx`): `scan` (QR scanner), `g/[gid]/t/[tid]` (transaction detail),
`g/[gid]/activity`, `g/[gid]/sharing` (permissions & sharing), `g/[gid]/members/[mid]` (member
settings), `g/[gid]/categories`, `g/[gid]/rates`, `g/[gid]/receipt/[aid]` (full-screen receipt).
New native modules installed: expo-image-picker, expo-camera, expo-notifications, expo-device,
expo-image, react-native-svg, react-native-qrcode-svg. Still: **do not install anything else.**

Every new TransactionInput must include `receipts`, `recurrence`, `itemization` (use `[]`, `null`, `null`).

Shared helpers added after the v1 review: `presentActions({ title, message, actions })` from
`@/components/ui/ActionSheet` (native ActionSheetIOS on iOS; a bottom sheet on Android/web with no
3-button limit) — use it for every choice menu instead of Alert/ActionSheetIOS, and delete local
copies (`components/home/choice.ts`, `components/group-settings/actions.ts`). `GROUP_EMOJIS` from
`@/lib/emojis` is the single icon list. `ScrollScreen` now adjusts for the keyboard automatically.
Closing a modal/sheet: `router.canGoBack() ? router.back() : router.replace(fallback)`.

### Store update (lib agent, done)
- `canEdit` is now TRUE while merely offline (transaction create/edit/delete are queued and sent
  later). Use **`canEditOnline`** for anything that needs the server right now: group/member
  settings, sharing links, archive/restore, uploads, nudges, exports, categories, rates.
- `useGroup` adds `pendingIds: Set<string>` (optimistic, queued transactions) and `canEditOnline`.
- `useStore` adds `lastRefreshAt`, `outboxRevision`, `lastOutboxError` + `clearOutboxError()`,
  `notificationsEnabled`, `notificationsReason`.
- `src/lib/payments.ts`: `epcQrPayload`, `lightningUri`, `paypalUrl`, `isValidIban`, `normaliseIban`.
