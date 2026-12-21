import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { guardedNavigator } from "../src/utils/guarded-navigate";
import { backGate, createPressGate, NAVIGATION_COOLDOWN_MS, navigationGate, SINGLE_PRESS_COOLDOWN_MS, type PressGate } from "../src/utils/press-gate";

const root = fileURLToPath(new URL("../src", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

function fakeClock() {
  let ms = 0;
  return { now: () => ms, advance: (by: number) => (ms += by) };
}

/** ProductsScreen's `open` (useGuardedNavigate) feeding ProductCard's `onPress`, with the card optionally re-locking the gate. */
function productsList(gate: PressGate, cardRelocksGate: boolean) {
  const navigated: string[] = [];
  const open = guardedNavigator((href: string) => navigated.push(href), gate);
  const onPress = (id: string) => () => open(`/(mr)/product/${id}`);
  const tapCard = (id: string) => (cardRelocksGate ? gate.run(onPress(id)) : onPress(id)());
  return { navigated, tapCard };
}

describe("Products cards open their detail screen exactly once", () => {
  it("reproduces the dead tap: a card that re-locks the same gate swallows every navigation", () => {
    const list = productsList(createPressGate({ now: fakeClock().now }), true);
    list.tapCard("pneumafor");
    assert.deepEqual(list.navigated, []);
  });

  it("first tap navigates, an immediate second tap is dropped, a tap after the cooldown navigates", () => {
    const clock = fakeClock();
    const list = productsList(createPressGate({ now: clock.now }), false);
    list.tapCard("pneumafor");
    list.tapCard("pneumafor");
    assert.deepEqual(list.navigated, ["/(mr)/product/pneumafor"]);
    clock.advance(SINGLE_PRESS_COOLDOWN_MS + 1);
    list.tapCard("pneumafor");
    assert.deepEqual(list.navigated, ["/(mr)/product/pneumafor", "/(mr)/product/pneumafor"]);
  });

  it("the real app-wide navigationGate behaves the same way", async () => {
    const list = productsList(navigationGate, false);
    list.tapCard("pneumafor");
    list.tapCard("other-brand");
    assert.deepEqual(list.navigated, ["/(mr)/product/pneumafor"]);
    await new Promise((resolve) => setTimeout(resolve, NAVIGATION_COOLDOWN_MS + 50));
    list.tapCard("other-brand");
    assert.deepEqual(list.navigated, ["/(mr)/product/pneumafor", "/(mr)/product/other-brand"]);
  });

  it("ProductCard passes onPress straight through; ProductsScreen guards it once with useGuardedNavigate", () => {
    const card = read("features/products/product-card.tsx");
    const screen = read("features/products/products-screen.tsx");
    assert.equal(card.includes("utils/press-gate"), false);
    assert.equal(card.includes("useSinglePress("), false);
    assert.match(card, /onPress=\{onPress\}/);
    assert.match(screen, /const open = useGuardedNavigate\(\);/);
    assert.match(screen, /onPress=\{\(\) => open\(`\/\(mr\)\/product\/\$\{item\.id\}` as Href\)\}/);
  });
});

describe("Home hero CTA and notification bell never stack duplicate screens", () => {
  it("Home opens route-preview and live-route through the guarded navigator, never router.push", () => {
    const home = read("app/(mr)/(tabs)/index.tsx");
    assert.equal(home.includes("router.push("), false);
    assert.match(home, /const open = useGuardedNavigate\(\);/);
    assert.match(home, /const openPreview = \(\) => open\("\/\(mr\)\/route-preview"\);/);
    assert.match(home, /open\("\/\(mr\)\/live-route"\);/);
  });

  it("Start Today's Route takes a synchronous in-flight ref lock before any state update or await, and releases it in finally", () => {
    const home = read("app/(mr)/(tabs)/index.tsx");
    assert.match(home, /const heroInFlightRef = useRef<boolean>\(false\);/);
    const body = home.slice(home.indexOf("const onHeroPress"), home.indexOf("return (", home.indexOf("const onHeroPress")));
    const check = body.indexOf("if (heroInFlightRef.current) return;");
    const take = body.indexOf("heroInFlightRef.current = true;");
    assert.ok(check >= 0 && take > check, "in-flight check must precede taking the lock");
    assert.ok(take < body.indexOf("setStarting(true)"), "lock must be taken before setStarting(true)");
    assert.ok(take < body.indexOf("await "), "lock must be taken before the first await");
    const finallyBlock = body.slice(body.indexOf("} finally {"));
    assert.match(finallyBlock, /heroInFlightRef\.current = false;/);
    assert.match(finallyBlock, /setStarting\(false\);/);
  });

  it("the notification bell uses useGuardedNavigate instead of router.push", () => {
    const topBar = read("features/home/home-top-bar.tsx");
    assert.equal(topBar.includes("router.push("), false);
    assert.match(topBar, /const open = useGuardedNavigate\(\);/);
    assert.match(topBar, /onPress=\{\(\) => open\("\/\(mr\)\/notifications"\)\}/);
  });

  it("Resume Active Route navigates to live-route (no-op if on top); route-preview keeps router.replace", () => {
    const start = read("features/tracker/use-start-navigation.ts");
    const preview = read("app/(mr)/route-preview.tsx");
    assert.equal(start.includes('router.push("/(mr)/live-route")'), false);
    assert.match(start, /if \(navigation === "push"\) router\.navigate\("\/\(mr\)\/live-route"\);/);
    assert.match(start, /else router\.replace\("\/\(mr\)\/live-route"\);/);
    assert.equal(start.includes("navigationGate"), false, "useStartNavigation keeps its own gate, never the shared one");
    assert.match(preview, /useStartNavigation\(plan\)/);
  });
});

describe("ASM shell never stacks duplicate screens", () => {
  const asmFiles = (readdirSync(join(root, "app", "(asm)"), { recursive: true }) as string[])
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => ({ file, source: read(join("app", "(asm)", file)) }));
  const asmFeatureFiles = (readdirSync(join(root, "features", "asm"), { recursive: true }) as string[])
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => ({ file: `features/asm/${file}`, source: read(join("features", "asm", file)) }));
  const drawerScreens = ["directory", "territories", "eod-reports", "activity-log", "products", "planner"] as const;

  it("has the Stack-around-tabs layout with every expected screen", () => {
    const files = asmFiles.map(({ file }) => file.replace(/\\/g, "/")).sort();
    assert.deepEqual(files, [
      "(tabs)/_layout.tsx",
      "(tabs)/approvals.tsx",
      "(tabs)/index.tsx",
      "(tabs)/messages.tsx",
      "(tabs)/routes.tsx",
      "(tabs)/team.tsx",
      "_layout.tsx",
      "active-mrs.tsx",
      "activity-log.tsx",
      "add-chemist.tsx",
      "add-doctor.tsx",
      "chemist/[id].tsx",
      "directory.tsx",
      "doctor/[id].tsx",
      "eod-reports.tsx",
      "live-map.tsx",
      "messages/[peerId].tsx",
      "mr/[mrId]/eod.tsx",
      "mr/[mrId]/index.tsx",
      "notifications.tsx",
      "planner.tsx",
      "products.tsx",
      "profile.tsx",
      "territories.tsx",
      "todays-pob.tsx",
      "visits-met.tsx",
    ]);
    const layout = read("app/(asm)/_layout.tsx");
    assert.match(layout, /export const unstable_settings = \{ anchor: "\(tabs\)" \};/);
    for (const screen of drawerScreens) assert.match(layout, new RegExp(`<Stack\\.Screen name="${screen}" />`), screen);
  });

  it("no (asm) screen and no features/asm module calls router.push or useRouter", () => {
    const sources = [...asmFiles, ...asmFeatureFiles];
    assert.deepEqual(sources.filter(({ source }) => source.includes("router.push(")).map(({ file }) => file), []);
    assert.deepEqual(sources.filter(({ source }) => source.includes("useRouter")).map(({ file }) => file), []);
  });

  it("ASM Home, its golden header and the shared header open screens through useGuardedNavigate", () => {
    const home = read("app/(asm)/(tabs)/index.tsx");
    const asmHeader = read("features/asm/asm-home-header.tsx");
    const header = read("components/home-header.tsx");
    for (const source of [home, asmHeader, header]) {
      assert.equal(source.includes("router.push("), false);
      assert.equal(source.includes("useRouter"), false);
      assert.match(source, /const open = useGuardedNavigate\(\);/);
    }
    assert.match(home, /open\("\/\(asm\)\/notifications"\)/);
    assert.match(home, /open\("\/\(asm\)\/eod-reports"\)/);
    assert.match(home, /open\("\/\(asm\)\/planner"\)/);
    assert.match(asmHeader, /open\("\/\(asm\)\/live-map"\)/);
    assert.match(asmHeader, /open\("\/\(asm\)\/notifications"\)/);
    assert.equal(home.includes("components/home-header"), false, "ASM Home uses the golden MR-style header, not the flat white HomeHeader");
    assert.match(home, /<GoldenHeaderBand/);
    assert.match(header, /open\(role === "MR" \? "\/\(mr\)\/notifications" : "\/\(asm\)\/notifications"\)/);
  });

  it("the menu drawer closes, then opens each screen through useGuardedNavigate, and every row lands on a real ASM screen", () => {
    const drawer = read("features/asm/asm-menu-drawer.tsx");
    assert.match(drawer, /const open = useGuardedNavigate\(\);/);
    assert.match(drawer, /onPress=\{\(\) => dismiss\(\(\) => open\(item\.href\)\)\}/);
    const hrefs = [...drawer.matchAll(/href: "\/\(asm\)\/([a-z-]+)"/g)].map((match) => match[1]);
    assert.deepEqual(hrefs, ["profile", "directory", "territories", "eod-reports", "activity-log", "products", "planner"]);
    const files = new Set(asmFiles.map(({ file }) => file.replace(/\\/g, "/")));
    for (const href of hrefs) assert.ok(files.has(`${href}.tsx`), `${href} has a screen`);
    assert.equal(drawer.includes("/(mr)/"), false);
  });

  it("every ASM stack screen has a guarded Back that falls back into the ASM tabs", () => {
    const tabsBack = /showBack\s+backFallback="\/\(asm\)\/\(tabs\)"/;
    assert.match(read("app/(asm)/live-map.tsx"), tabsBack);
    assert.match(read("app/(asm)/profile.tsx"), /<PageScreen title="Profile" showBack backFallback="\/\(asm\)\/\(tabs\)">/);
    assert.match(read("app/(asm)/notifications.tsx"), /<NotificationsView showBack \/>/);
    assert.match(read("app/(asm)/messages/[peerId].tsx"), /backFallback="\/\(asm\)\/\(tabs\)\/messages"/);
    for (const screen of ["activity-log", "products"]) {
      const source = read(`app/(asm)/${screen}.tsx`);
      assert.match(source, /<ComingSoon/, screen);
      assert.match(source, tabsBack, screen);
    }
    assert.match(read("app/(asm)/directory.tsx"), /<AsmDirectoryView \/>/);
    assert.equal(read("app/(asm)/directory.tsx").includes("ComingSoon"), false, "the Directory is no longer a placeholder");
    assert.match(read("features/asm/asm-directory-view.tsx"), /useGuardedBack\("\/\(asm\)\/\(tabs\)"\)/);
    assert.match(read("app/(asm)/territories.tsx"), /<AsmTerritoriesView \/>/);
    assert.equal(read("app/(asm)/territories.tsx").includes("ComingSoon"), false, "Territory & Handovers is no longer a placeholder");
    assert.match(read("features/asm/asm-territories-view.tsx"), tabsBack);
    assert.match(read("app/(asm)/eod-reports.tsx"), /<AsmEodReportsScreen \/>/);
    assert.match(read("app/(asm)/planner.tsx"), /<AsmPlannerScreen \/>/);
    assert.match(read("features/asm/asm-eod-reports-screen.tsx"), tabsBack);
    assert.match(read("features/asm/asm-planner-screen.tsx"), tabsBack);
    assert.match(read("components/coming-soon.tsx"), /useGuardedBack\(backFallback\)/);
    assert.match(read("components/page-screen.tsx"), /useGuardedBack\(backFallback\)/);
    assert.match(read("features/messages/chat-screen.tsx"), /useGuardedBack\(backFallback as Href\)/);
  });

  it("no ASM screen or features/asm module links into the MR shell", () => {
    const offenders = [...asmFiles, ...asmFeatureFiles].filter(({ source }) => source.includes('"/(mr)')).map(({ file }) => file);
    assert.deepEqual(offenders, []);
  });

  it("the ASM profile signs out through the shared ConfirmModal hook", () => {
    const profile = read("app/(asm)/profile.tsx");
    assert.match(profile, /useSignOut\(\)/);
    assert.match(profile, /\{signOutDialog\}/);
  });

  it("the Assigned Areas dropdown is covered by the scans above and never navigates or fetches itself", () => {
    const dropdown = asmFeatureFiles.find(({ file }) => file.replace(/\\/g, "/") === "features/asm/asm-areas-dropdown.tsx");
    assert.ok(dropdown, "asm-areas-dropdown.tsx is in the scanned features/asm set");
    for (const banned of ["router.", "useRouter", "useGuardedNavigate", '"/(mr)', "useQuery", "useTerritory", "endpoints", "/api/"]) {
      assert.equal(dropdown.source.includes(banned), false, banned);
    }
    assert.match(dropdown.source, /<SheetModal/);
    assert.match(dropdown.source, /label="Manage Territories"[\s\S]{0,120}trailingIcon="arrow-forward"[\s\S]{0,160}onPress=\{onManageTerritories\}/);
    const header = read("features/asm/asm-home-header.tsx");
    assert.match(header, /onManageTerritories=\{\(\) => \{\s*setAreasOpen\(false\);\s*open\("\/\(asm\)\/territories"\);\s*\}\}/, "the Home header closes the sheet, then opens Territory & Handovers guarded");
  });

  it("only the shared useTerritory() hook reads territory on ASM Home, Profile and the dropdown", () => {
    const directRead = /["'`]\/api\/my-territories|getMyTerritories\(|loadTerritory\(|fetchSharedTerritory\(/;
    assert.deepEqual([...asmFiles, ...asmFeatureFiles].filter(({ source }) => directRead.test(source)).map(({ file }) => file), []);
    assert.match(read("app/(asm)/profile.tsx"), /useTerritory\(\)/);
    assert.match(read("features/asm/use-asm-home-view.ts"), /useTerritory\(\)/);
  });

  it("ASM Home: tagline under the greeting, zone pill opens the dropdown, MTD sits above the KPI grid", () => {
    const home = read("app/(asm)/(tabs)/index.tsx");
    const header = read("features/asm/asm-home-header.tsx");
    assert.ok(header.indexOf("Focused on Better Health.") > header.indexOf("accessibilityRole=\"header\""), "tagline follows the greeting");
    assert.match(header, /<AsmAreasDropdown/);
    assert.match(header, /onPress=\{\(\) => setAreasOpen\(true\)\}/);
    const order = ["<AsmHomeHeader", "<AsmUrgentStrip", "<AsmMtdStrip", "<AsmKpiGrid", "<AsmTeamToday", "<AsmFieldAlerts", "<AsmUpcoming"].map((tag) => home.indexOf(tag));
    assert.ok(order.every((index) => index >= 0), "every section renders");
    assert.deepEqual(order, [...order].sort((a, b) => a - b), "sections render in order with MTD above the KPI grid");
    assert.match(home, /subtitle=\{home\.zone\?\.pillLabel \?\? null\}/);
  });

  const mrEodHref = /open\(`\/\(asm\)\/mr\/\$\{[\w.]+\}\/eod`\)/;

  it("the Active MRs tile opens the Active MRs stack screen, which reuses the Home snapshot and opens MRs like My Team Today", () => {
    const home = read("app/(asm)/(tabs)/index.tsx");
    const layout = read("app/(asm)/_layout.tsx");
    const screen = read("app/(asm)/active-mrs.tsx");
    const view = read("features/asm/asm-active-mrs-view.tsx");
    const teamToday = read("features/asm/asm-team-today.tsx");
    assert.match(home, /onActiveMrs=\{\(\) => open\("\/\(asm\)\/active-mrs"\)\}/);
    assert.match(layout, /<Stack\.Screen name="active-mrs" \/>/);
    assert.match(screen, /<AsmActiveMrsView \/>/);
    for (const source of [screen, view]) {
      for (const banned of ["router.push(", "useRouter", '"/(mr)', "/(mr)/"]) assert.equal(source.includes(banned), false, banned);
    }
    assert.match(view, /const open = useGuardedNavigate\(\);/);
    assert.match(view, /showBack\s+backFallback="\/\(asm\)\/\(tabs\)"/);
    assert.match(view, /useAsmHomeView\(\)/);
    assert.match(view, /useUserRefresh\(/);
    for (const banned of ["useQuery", "useTerritory", "endpoints", "/api/"]) assert.equal(view.includes(banned), false, banned);
    assert.ok(mrEodHref.test(teamToday) && mrEodHref.test(view), "an MR row opens the same MR EOD Report My Team Today opens");
  });

  it("the Visits Met tile opens the Visits Met stack screen, which reuses the Home snapshot and opens MRs like Active MRs", () => {
    const home = read("app/(asm)/(tabs)/index.tsx");
    const layout = read("app/(asm)/_layout.tsx");
    const screen = read("app/(asm)/visits-met.tsx");
    const view = read("features/asm/asm-visits-met-view.tsx");
    const model = read("features/asm/asm-visits-met.ts");
    const activeMrs = read("features/asm/asm-active-mrs-view.tsx");
    assert.match(home, /onVisits=\{\(\) => open\("\/\(asm\)\/visits-met"\)\}/);
    for (const leftover of ["AsmVisitsSheet", "asm-visits-sheet", "visitsOpen", "Visits Met Today"]) assert.equal(home.includes(leftover), false, leftover);
    assert.equal(asmFeatureFiles.some(({ file }) => file.replace(/\\/g, "/") === "features/asm/asm-visits-sheet.tsx"), false, "the old sheet is gone");
    assert.match(layout, /<Stack\.Screen name="visits-met" \/>/);
    assert.match(screen, /<AsmVisitsMetView \/>/);
    for (const source of [screen, view]) {
      for (const banned of ["router.push(", "useRouter", '"/(mr)', "/(mr)/", "useQuery", "useTerritory", "endpoints", "/api/"]) assert.equal(source.includes(banned), false, banned);
    }
    for (const source of [screen, view, model]) assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source), false, "no hardcoded hex colors");
    for (const banned of ["useQuery", "useTerritory", "endpoints", "fetch("]) assert.equal(model.includes(banned), false, banned);
    assert.match(view, /const open = useGuardedNavigate\(\);/);
    assert.match(view, /showBack\s+backFallback="\/\(asm\)\/\(tabs\)"/);
    assert.match(view, /title="Visits Met"\s+subtitle="Planned targets met today"/);
    assert.match(view, /useAsmHomeView\(\)/);
    assert.match(view, /useUserRefresh\(/);
    assert.ok(mrEodHref.test(activeMrs) && mrEodHref.test(view), "an MR row opens the same MR EOD Report Active MRs opens");
    for (const source of [view, activeMrs]) assert.match(source, /<FilterPills/, "both team lists share one pill bar");
  });

  it("the Today's POB tile replaces Pending Approvals and opens the Today's POB stack screen, which reuses the Home snapshot", () => {
    const home = read("app/(asm)/(tabs)/index.tsx");
    const grid = read("features/asm/asm-kpi-grid.tsx");
    const layout = read("app/(asm)/_layout.tsx");
    const screen = read("app/(asm)/todays-pob.tsx");
    const view = read("features/asm/asm-todays-pob-view.tsx");
    const model = read("features/asm/asm-todays-pob.ts");
    const visitsMet = read("features/asm/asm-visits-met-view.tsx");
    assert.match(home, /onPob=\{\(\) => open\("\/\(asm\)\/todays-pob"\)\}/);
    assert.equal(home.includes("onApprovals="), false, "the KPI grid no longer opens Approvals");
    assert.match(home, /<AsmUrgentStrip [^>]*onOpenApprovals=\{openApprovals\}/, "the urgent strip still opens Approvals");
    assert.match(grid, /label="Today's POB"/);
    assert.equal(grid.includes("Pending Approvals"), false);
    assert.match(layout, /<Stack\.Screen name="todays-pob" \/>/);
    assert.match(screen, /<AsmTodaysPobView \/>/);
    for (const source of [screen, view, model]) {
      for (const banned of ["router.push(", "useRouter", '"/(mr)', "/(mr)/", "useQuery", "useTerritory", "endpoints"]) assert.equal(source.includes(banned), false, banned);
      assert.equal(/(^|[^.\w])fetch\(/.test(source), false, "no direct fetch() (home.refetch() is the shared Home query)");
      assert.equal(/["'`]\/api\//.test(source), false, "no direct /api/ path");
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source), false, "no hardcoded hex colors");
    }
    for (const source of [screen, view]) assert.equal(source.includes("/api/"), false, "no api import in the screen");
    assert.match(model, /import type \{ AsmHomeSource, MyTerritoriesResponse \} from "\.\.\/\.\.\/api\/read-models";/, "type-only read-models import");
    assert.match(view, /const open = useGuardedNavigate\(\);/);
    assert.match(view, /showBack\s+backFallback="\/\(asm\)\/\(tabs\)"/);
    assert.match(view, /title="Today's POB"\s+subtitle="All valid met visits today"/);
    assert.match(view, /useAsmHomeView\(\)/);
    assert.match(view, /useUserRefresh\(/);
    assert.match(view, /<FilterPills/);
    assert.ok(mrEodHref.test(visitsMet) && mrEodHref.test(view), "an MR row opens the same MR EOD Report Visits Met opens");
  });

  it("the Team tab is the searchable My Team roster: cached Home snapshot only, guarded navigation, no pills or vacant Areas", () => {
    const tab = read("app/(asm)/(tabs)/team.tsx");
    const view = read("features/asm/asm-team-roster-view.tsx");
    const model = read("features/asm/asm-team-roster.ts");
    assert.match(tab, /<AsmTeamRosterView \/>/);
    assert.equal(tab.includes("ComingSoon"), false, "the Team tab is no longer a placeholder");
    for (const source of [tab, view, model]) {
      for (const banned of ["router.push(", "useRouter", '"/(mr)', "/(mr)/", "useQuery", "useTerritory", "endpoints", "mr-summary", "/api/my-territories"]) {
        assert.equal(source.includes(banned), false, banned);
      }
      assert.equal(/(^|[^.\w])fetch\(/.test(source), false, "no direct fetch() (home.refetch() is the shared Home query)");
      assert.equal(/["'`]\/api\//.test(source), false, "no direct /api/ path");
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source), false, "no hardcoded hex colors");
    }
    assert.match(view, /const open = useGuardedNavigate\(\);/);
    assert.match(view, /useAsmHomeView\(\)/);
    assert.match(view, /useUserRefresh\(/);
    assert.match(view, /title="My Team"/);
    assert.match(view, /placeholder="Search by name, area code, or ID\.\.\."/);
    assert.match(view, /accessibilityLabel=\{`Message \$\{row\.fullName\}`\}/);
    assert.ok(view.includes("open(`/(asm)/messages/${"), "the Chat button opens the same chat screen Active MRs opens");
    for (const leftover of ["<FilterPills", "Vacant", "needsMr"]) assert.equal(view.includes(leftover), false, leftover);
    assert.match(read("components/page-screen.tsx"), /keyboardShouldPersistTaps="handled"/, "taps land on the first press with the keyboard open");
  });

  it("a Team card opens the MR Profile; its separate Chat button still opens the chat", () => {
    const view = read("features/asm/asm-team-roster-view.tsx");
    assert.match(view, /const openMr = \(mrId: string\) => open\(`\/\(asm\)\/mr\/\$\{mrId\}`\);/);
    assert.match(view, /const messageMr = \(mrId: string\) => open\(`\/\(asm\)\/messages\/\$\{mrId\}`\);/);
    assert.match(view, /onPress=\{\(\) => openMr\(row\.mrId\)\} onMessage=\{\(\) => messageMr\(row\.mrId\)\}/);
    assert.match(view, /accessibilityHint=\{`Opens \$\{row\.fullName\}'s profile`\}/);
    assert.match(view, /accessibilityLabel=\{`Message \$\{row\.fullName\}`\} onPress=\{onMessage\}/);
    assert.equal(view.includes("Step 5.5C"), false, "the placeholder chat tap is gone");
  });

  it("MR Profile: guarded Back and navigation, typed endpoints only, espresso tokens and no hex colors", () => {
    const route = read("app/(asm)/mr/[mrId]/index.tsx");
    const layout = read("app/(asm)/_layout.tsx");
    const view = read("features/asm/asm-mr-profile-view.tsx");
    const card = read("features/asm/asm-mr-month-card.tsx");
    const model = read("features/asm/asm-mr-profile.ts");
    const modal = read("features/asm/asm-pob-target-modal.tsx");
    assert.match(layout, /<Stack\.Screen name="mr\/\[mrId\]\/index" \/>/);
    assert.match(route, /useLocalSearchParams/);
    assert.match(route, /<AsmMrProfileView mrId=\{oneParam\(params\.mrId\)\} \/>/);
    for (const [name, source] of Object.entries({ route, view, card, model, modal })) {
      for (const banned of ["router.push(", "useRouter", '"/(mr)', "/(mr)/"]) assert.equal(source.includes(banned), false, `${name}: ${banned}`);
      assert.equal(/(^|[^.\w])fetch\(/.test(source), false, `${name}: no direct fetch()`);
      assert.equal(/["'`]\/api\//.test(source), false, `${name}: no direct /api/ path`);
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source), false, `${name}: no hardcoded hex colors`);
      assert.equal(/rgba?\(/.test(source), false, `${name}: no inline rgba colors`);
    }
    assert.match(view, /title="MR Profile"/);
    assert.match(view, /showBack\s+backFallback="\/\(asm\)\/\(tabs\)\/team"/);
    assert.match(view, /const open = useGuardedNavigate\(\);/);
    assert.match(view, /open\(`\/\(asm\)\/messages\/\$\{mrId\}`\)/);
    assert.match(view, /label="View Daily EOD Report"[\s\S]{0,160}onPress=\{\(\) => open\(`\/\(asm\)\/mr\/\$\{mrId\}\/eod`\)\}/);
    assert.equal(view.includes("Step 5.5"), false, "the placeholder comment is gone");
    assert.match(view, /useAsmHomeView\(\)/, "today's EOD line comes from the cached Home snapshot");
    assert.match(view, /queryKey: \[MR_PROFILE_QUERY_KEY, mrId, nav\.monthYear\]/);
    assert.match(view, /placeholderData: keepPreviousData/);
    assert.match(view, /endpoints\.getMrProfile\(/);
    assert.match(modal, /endpoints\.upsertMrMonthlyTarget\(/);
    assert.match(modal, /keyboardType="decimal-pad"/);
    assert.match(modal, /<SheetModal/);
    assert.match(model, /export const MR_PROFILE_QUERY_KEY = "asm-mr-profile";/);
    for (const banned of ["react-native", "useQuery", "endpoints", "Date.now(", "new Date()"]) assert.equal(model.includes(banned), false, `pure model: ${banned}`);
    for (const token of ["colors.espresso,", "colors.espressoBorder", "colors.espressoDivider", "colors.espressoGold", "colors.onEspresso,", "colors.onEspressoMuted"]) {
      assert.ok(card.includes(token), token);
    }
    assert.match(card, /adjustsFontSizeToFit/);
    assert.match(card, /disabled=\{!nav\.canGoOlder\}/);
    assert.match(card, /disabled=\{!nav\.canGoNewer\}/);
    assert.match(card, /width: touchTarget\.min,\s+height: touchTarget\.min,/);
  });

  it("MR lifecycle (Add MR, Territory & Handovers, Suspend / Reactivate): typed endpoints, guarded navigation, tokens only", () => {
    const sources = {
      route: read("app/(asm)/territories.tsx"),
      addMrModel: read("features/asm/asm-add-mr.ts"),
      addMrSheet: read("features/asm/asm-add-mr-sheet.tsx"),
      territoriesModel: read("features/asm/asm-territories.ts"),
      territoriesView: read("features/asm/asm-territories-view.tsx"),
      areaSheet: read("features/asm/asm-area-manage-sheet.tsx"),
      statusSheet: read("features/asm/asm-mr-status-sheet.tsx"),
      sheetAction: read("features/asm/asm-sheet-action.tsx"),
    };
    for (const [name, source] of Object.entries(sources)) {
      for (const banned of ["router.push(", "useRouter", '"/(mr)', "/(mr)/", "storage/outbox", "sync/outbox-flusher"]) {
        assert.equal(source.includes(banned), false, `${name}: ${banned}`);
      }
      assert.equal(/(^|[^.\w])fetch\(/.test(source), false, `${name}: no direct fetch()`);
      assert.equal(/["'`]\/api\//.test(source), false, `${name}: no direct /api/ path`);
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source), false, `${name}: no hardcoded hex colors`);
      assert.equal(/rgba?\(/.test(source), false, `${name}: no inline rgba colors`);
    }
    for (const name of ["addMrModel", "territoriesModel"] as const) {
      for (const banned of ["react-native", "useQuery", "useMutation", "endpoints", "Date.now(", "new Date()"]) {
        assert.equal(sources[name].includes(banned), false, `pure model ${name}: ${banned}`);
      }
    }

    const endpointsSource = read("api/endpoints.ts");
    assert.match(endpointsSource, /createMr: \(body: \{ full_name: string; email: string; phone: string \}\)/);
    assert.match(endpointsSource, /CreateUserRequestSchema\.parse\(\{ full_name: body\.full_name, email: body\.email, phone: body\.phone \}\)/);
    assert.match(endpointsSource, /schema: CreateUserResponseSchema/);
    assert.match(endpointsSource, /export const ASM_MR_STATUSES = \["ACTIVE", "SUSPENDED"\] as const;/);
    assert.match(endpointsSource, /updateMrStatus: async \(mrId: string, status: AsmMrStatus\)/);
    assert.match(endpointsSource, /AssignAreaMrRequestSchema\.parse\(\{ mr_id: mrId \}\)/);
    assert.match(endpointsSource, /unassignAreaMr: \(areaId: string\)[\s\S]{0,160}method: "DELETE"/);
    for (const source of [endpointsSource, sources.statusSheet]) {
      assert.equal(/status:\s*["'`]EXITED["'`]/.test(source), false, "the ASM app never sends status EXITED");
      assert.equal(source.includes('"EXITED"'), false, "no EXITED literal on the ASM status write path");
    }

    assert.match(sources.addMrSheet, /endpoints\.createMr\(/);
    assert.match(sources.addMrSheet, /endpoints\.assignAreaMr\(areaId, created\.user\.id\)/);
    assert.match(sources.addMrSheet, /partitionStillVacant\(/, "a stale cache never turns Add MR into a silent swap");
    assert.match(sources.addMrSheet, /Share\.share\(/);
    assert.equal(sources.addMrSheet.includes("expo-clipboard"), false, "no new clipboard package");
    assert.match(sources.addMrSheet, /outcome\.mode === "CREDENTIALS" && password/);
    for (const token of ["colors.espresso,", "colors.espressoBorder", "colors.espressoGold", "colors.onEspresso }", "colors.onEspressoMuted"]) {
      assert.ok(sources.addMrSheet.includes(token), `credentials card: ${token}`);
    }
    assert.match(sources.addMrModel, /area\.needsMr === true && area\.mrId === null/);

    const roster = read("features/asm/asm-team-roster-view.tsx");
    assert.match(roster, /headerRight=\{/);
    assert.match(roster, /accessibilityLabel="Add MR"/);
    assert.match(roster, /minHeight: touchTarget\.min,\s+minWidth: touchTarget\.min,/);
    assert.match(roster, /<AsmAddMrSheet visible=\{addOpen\} onClose=\{\(\) => setAddOpen\(false\)\} onCreated=\{\(\) => home\.refetch\(\)\} \/>/);

    const view = sources.territoriesView;
    assert.match(view, /title="Territory & Handovers"/);
    assert.match(view, /const open = useGuardedNavigate\(\);/);
    assert.match(view, /useAsmHomeView\(\)/);
    assert.match(view, /useUserRefresh\(/);
    assert.match(view, /placeholder="Search area code, name, or MR\.\.\."/);
    assert.match(view, /<FilterPills/);
    assert.match(view, /accessibilityLabel=\{`Manage \$\{code\}`\}/);
    assert.match(view, /manage: \{ width: touchTarget\.min, height: touchTarget\.min/);
    assert.match(view, /onViewProfile=\{\(mrId\) => open\(`\/\(asm\)\/mr\/\$\{mrId\}`\)\}/);
    assert.match(view, /onChanged=\{\(\) => home\.refetch\(\)\}/);
    for (const token of ["colors.espresso,", "colors.espressoBorder", "colors.espressoDivider", "colors.onEspresso }", "colors.onEspressoMuted"]) {
      assert.ok(view.includes(token), `summary strip: ${token}`);
    }

    assert.match(sources.areaSheet, /endpoints\.assignAreaMr\(area\.id, next\.mrId\)/);
    assert.match(sources.areaSheet, /endpoints\.unassignAreaMr\(area\.id\)/);
    assert.match(sources.areaSheet, /swapConfirmMessage\(/);
    assert.match(sources.areaSheet, /unassignConfirmMessage\(/);
    assert.match(sources.areaSheet, /queryKey: \[MR_PROFILE_QUERY_KEY\]/);
    assert.equal(sources.areaSheet.includes("useGuardedNavigate"), false, "the sheet hands navigation back to the screen");

    const profile = read("features/asm/asm-mr-profile-view.tsx");
    assert.match(sources.statusSheet, /endpoints\.updateMrStatus\(mrId, NEXT_STATUS\[next\]\)/);
    assert.match(sources.statusSheet, /queryKey: \[MR_PROFILE_QUERY_KEY, mrId\]/);
    assert.match(sources.statusSheet, /SUSPEND_CONFIRM_POINTS/);
    assert.match(profile, /accessibilityLabel="Manage MR"/);
    assert.match(profile, /const manageable = status !== null && canManageMr\(status\);/);
    assert.match(profile, /status === "SUSPENDED" \? <Banner tone="warning" message=\{SUSPENDED_BANNER\} \/>/);
    assert.match(profile, /open\("\/\(asm\)\/territories"\)/);
    assert.match(profile, /onChanged=\{\(\) => home\.refetch\(\)\}/);
  });

  it("MR EOD Report: nested route, guarded Back, typed endpoint only, no MR outbox, tokens only", () => {
    const layout = read("app/(asm)/_layout.tsx");
    const sources = {
      route: read("app/(asm)/mr/[mrId]/eod.tsx"),
      model: read("features/asm/asm-mr-eod.ts"),
      hook: read("features/asm/use-asm-mr-eod.ts"),
      view: read("features/asm/asm-mr-eod-view.tsx"),
      switcher: read("features/asm/asm-mr-switcher-sheet.tsx"),
      questionnaire: read("features/asm/asm-questionnaire-sheet.tsx"),
    };
    assert.match(layout, /<Stack\.Screen name="mr\/\[mrId\]\/eod" \/>/);
    assert.match(sources.route, /useLocalSearchParams/);
    assert.match(sources.route, /<AsmMrEodView mrId=\{oneParam\(params\.mrId\)\} dateParam=\{oneParam\(params\.date\)\} \/>/);
    for (const [name, source] of Object.entries(sources)) {
      for (const banned of ["router.push(", "useRouter", '"/(mr)', "/(mr)/", "storage/outbox", "sync/outbox-flusher", "use-eod-report", "flushNow", "EodPendingBanner"]) {
        assert.equal(source.includes(banned), false, `${name}: ${banned}`);
      }
      assert.equal(/(^|[^.\w])fetch\(/.test(source), false, `${name}: no direct fetch()`);
      assert.equal(/["'`]\/api\//.test(source), false, `${name}: no direct /api/ path`);
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source), false, `${name}: no hardcoded hex colors`);
      assert.equal(/rgba?\(/.test(source), false, `${name}: no inline rgba colors`);
    }
    assert.match(sources.hook, /queryKey: asmMrEodQueryKey\(mrId, date\)/);
    assert.match(sources.hook, /staleTime: eodSummaryStaleTime\(date, todayIst\)/);
    assert.match(sources.hook, /endpoints\.getMrSummary\(\{ from: date, to: date, mrId \}, signal\)/);
    assert.match(sources.hook, /toEodReportState\(/);
    assert.match(sources.model, /export const ASM_MR_EOD_QUERY_KEY = "asm-mr-eod";/);
    for (const banned of ["react-native", "useQuery", "endpoints", "Date.now(", "new Date()"]) assert.equal(sources.model.includes(banned), false, `pure model: ${banned}`);

    const { view, switcher, questionnaire } = sources;
    assert.match(view, /title="Daily EOD Report"/);
    assert.match(view, /showBack\s+backFallback="\/\(asm\)\/eod-reports"/);
    assert.match(view, /const open = useGuardedNavigate\(\);/);
    assert.match(view, /open\(`\/\(asm\)\/mr\/\$\{activeMrId\}`\)/, "Profile action");
    assert.match(view, /open\(`\/\(asm\)\/messages\/\$\{activeMrId\}`\)/, "Chat action");
    assert.match(view, /useAsmHomeView\(\)/, "the switcher roster comes from the cached Home snapshot");
    assert.match(view, /buildTeamRoster\(/);
    assert.equal(view.includes("useQuery"), false, "the view's only request is the EOD hook");
    assert.match(view, /<EodDateBar/);
    assert.match(view, /<EodDatePickerSheet/);
    assert.match(view, /<EodHeaderCard header=\{view\.header\} noteLabel=\{MR_NOTE_LABEL\} \/>/);
    assert.match(view, /const MR_NOTE_LABEL = "MR's EOD note";/);
    assert.match(view, /onPressQuestionnaire=\{onPressQuestionnaire\}/);
    assert.match(view, /coachingNotes\.length > 0 \? <CoachingNotesCard/);
    const order = ["<EodKpiGrid", "<EodBagCard", "<CoachingNotesCard notes", 'title="Doctors Visited"', 'title="Chemist Audits"', "<EodDivertedList"].map((tag) =>
      view.indexOf(tag),
    );
    assert.ok(order.every((index) => index >= 0), "every EOD section renders");
    assert.deepEqual(order, [...order].sort((a, b) => a - b), "sections render in order");
    for (const token of ["colors.espresso,", "colors.espressoBorder", "colors.espressoGold", "colors.onEspressoMuted"]) {
      assert.ok(view.includes(token), token);
    }
    assert.match(view, /color: colors\.onEspresso \}/);
    assert.match(view, /width: touchTarget\.min, height: touchTarget\.min/);
    assert.match(view, /onRefresh=\{validId \? eod\.refresh : undefined\}/);
    assert.match(sources.hook, /useUserRefresh\(refetch\)/);

    assert.match(switcher, /<SheetModal visible=\{visible\} title="Switch MR"/);
    assert.match(switcher, /filterTeamRoster\(rows, query\)/);
    assert.match(switcher, /accessibilityState=\{\{ selected: active \}\}/);
    for (const banned of ["useQuery", "endpoints", "useGuardedNavigate"]) assert.equal(switcher.includes(banned), false, `switcher: ${banned}`);

    assert.match(questionnaire, /<SheetModal/);
    assert.match(questionnaire, /MR Note/);
    assert.match(questionnaire, /Filled Questionnaire · \$\{answers\.length\}/);
    for (const banned of ["useQuery", "endpoints", "useGuardedNavigate"]) assert.equal(questionnaire.includes(banned), false, `questionnaire: ${banned}`);

    const list = read("features/eod/components/eod-visit-list.tsx");
    assert.match(list, /onPressQuestionnaire && answers > 0/);
    assert.match(list, /minHeight: 40/);
    assert.match(list, /accessibilityRole="button"/);
  });

  it("ASM Directory, Add Doctor / Add Chemist and read-only profiles: guarded navigation, RBM copy, tokens only", () => {
    const layout = read("app/(asm)/_layout.tsx");
    const sources = {
      directoryRoute: read("app/(asm)/directory.tsx"),
      addDoctorRoute: read("app/(asm)/add-doctor.tsx"),
      addChemistRoute: read("app/(asm)/add-chemist.tsx"),
      doctorRoute: read("app/(asm)/doctor/[id].tsx"),
      chemistRoute: read("app/(asm)/chemist/[id].tsx"),
      model: read("features/asm/asm-directory.ts"),
      hooks: read("features/asm/use-asm-directory.ts"),
      view: read("features/asm/asm-directory-view.tsx"),
      addMenu: read("features/asm/asm-add-menu-button.tsx"),
      addView: read("features/asm/asm-add-entity-view.tsx"),
      doctorProfile: read("features/asm/asm-doctor-profile-view.tsx"),
      chemistProfile: read("features/asm/asm-chemist-profile-view.tsx"),
      profileSections: read("features/asm/asm-profile-sections.tsx"),
    };
    for (const screen of ["add-doctor", "add-chemist", "doctor/\\[id\\]", "chemist/\\[id\\]"]) {
      assert.match(layout, new RegExp(`<Stack\\.Screen name="${screen}" />`), screen);
    }
    assert.match(sources.addDoctorRoute, /<AsmAddEntityView mode="doctor" \/>/);
    assert.match(sources.addChemistRoute, /<AsmAddEntityView mode="chemist" \/>/);
    assert.match(sources.doctorRoute, /<AsmDoctorProfileView id=\{id \?\? ""\} \/>/);
    assert.match(sources.chemistRoute, /<AsmChemistProfileView id=\{id \?\? ""\} \/>/);

    const banned = [
      "router.push(",
      "useRouter",
      '"/(mr)',
      "/(mr)/",
      "storage/outbox",
      "sync/outbox-flusher",
      "asm-areas-dropdown",
      "areasFromTerritories",
      "buildOfflineTerritoryTree",
      "createLinkRequest",
      "useLinkFlow",
      "LinkButton",
      "LinkPickerModal",
      "updateDoctor",
      "updateChemist",
      "useProfileEdit",
      "ProfileFieldEditModal",
      "useOpenProfile",
    ];
    for (const [name, source] of Object.entries(sources)) {
      for (const word of banned) assert.equal(source.includes(word), false, `${name}: ${word}`);
      assert.equal(/reviewed by your ASM|ASM approval/i.test(source), false, `${name}: ASM review copy`);
      assert.equal(/(^|[^.\w])fetch\(/.test(source), false, `${name}: no direct fetch()`);
      assert.equal(/["'`]\/api\//.test(source), false, `${name}: no literal /api/ path`);
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source), false, `${name}: no hardcoded hex colors`);
      assert.equal(/rgba?\(/.test(source), false, `${name}: no inline rgba colors`);
    }
    for (const [name, source] of Object.entries(sources)) {
      const fromAsmAreas = source.match(/import \{([^}]*)\} from "\.\/asm-areas";/)?.[1]?.trim() ?? null;
      assert.ok(fromAsmAreas === null || fromAsmAreas === "formatZoneCode", `${name}: Areas come from raw useTerritory() data, only the zone label from asm-areas`);
    }
    for (const word of ["react-native", "react\"", "useQuery", "endpoints"]) assert.equal(sources.model.includes(word), false, `pure model: ${word}`);

    assert.match(sources.hooks, /useTerritory\(\)/);
    assert.match(sources.hooks, /buildAsmAreaOptions\(/);
    assert.match(sources.hooks, /buildAsmTerritoryTree\(/);
    assert.match(sources.hooks, /const open = useGuardedNavigate\(\);/);
    assert.match(sources.hooks, /"\/\(asm\)\/doctor\/\[id\]" : "\/\(asm\)\/chemist\/\[id\]"/);
    assert.match(sources.view, /partitionAsmDirectoryRecords\(/);
    assert.match(sources.view, /<AreaSwitcher/);
    assert.match(sources.view, /<AsmAddMenuButton/);
    assert.match(sources.view, /approvalPendingLabel=\{ASM_DIRECTORY_COPY\.pendingApproval\}/);
    assert.match(sources.addMenu, /const open = useGuardedNavigate\(\);/);
    assert.match(sources.addMenu, /"\/\(asm\)\/add-doctor" \| "\/\(asm\)\/add-chemist"/);
    assert.match(sources.addView, /useGuardedBack\(backFallback\)/);
    assert.match(sources.addView, /showBack backFallback=\{backFallback\}/);
    assert.match(sources.addView, /approvalCopy=\{approvalCopy\}/);
    assert.match(sources.addView, /useAsmTerritoryTree\(\)/);
    assert.match(sources.model, /export const ASM_DIRECTORY_HREF = "\/\(asm\)\/directory" as const;/);
    for (const profile of [sources.doctorProfile, sources.chemistProfile]) {
      assert.match(profile, /backFallback=\{backFallback\}/);
      assert.match(profile, /<AsmApprovalCard meta=\{meta\} \/>/);
      assert.match(profile, /<AsmTerritoryCard /);
      assert.match(profile, /<AsmPinCard /);
      assert.match(profile, /useAsmOpenProfile\(\)/);
      assert.match(profile, /onAction=\{READ_ONLY\}/);
      assert.match(profile, /contactRows\(\w+, false\)/);
    }
  });

  it("every ASM MR entry point opens the MR EOD Report through useGuardedNavigate, with no Step 5.5 leftovers", () => {
    const entryPoints = [
      "features/asm/asm-eod-reports-screen.tsx",
      "features/asm/asm-mr-profile-view.tsx",
      "features/asm/asm-visits-met-view.tsx",
      "features/asm/asm-todays-pob-view.tsx",
      "features/asm/asm-active-mrs-view.tsx",
      "features/asm/asm-team-today.tsx",
    ];
    for (const file of entryPoints) {
      const source = read(file);
      assert.match(source, /const open = useGuardedNavigate\(\);/, file);
      assert.match(source, /open\(`\/\(asm\)\/mr\/\$\{[\w.]+\}\/eod`\)/, file);
      assert.equal(source.includes("Step 5.5"), false, `${file}: no placeholder copy`);
      assert.equal(source.includes("Opens your chat with this MR"), false, `${file}: hint matches the destination`);
    }
    const eodReports = read("features/asm/asm-eod-reports-screen.tsx");
    const teamToday = read("features/asm/asm-team-today.tsx");
    for (const source of [eodReports, teamToday]) {
      assert.match(source, /open\(`\/\(asm\)\/messages\/\$\{row\.mrId\}`\)/, "the separate Message button still opens the chat");
      assert.match(source, /accessibilityLabel=\{`Message \$\{row\.name\}`\} onPress=\{onMessage\}/);
      assert.match(source, /onPress=\{onOpen\}/);
    }
  });

  it("My Team Today reads POB from the cached team rows: no per-MR mr-summary fan-out anywhere on ASM Home", () => {
    assert.equal(asmFeatureFiles.some(({ file }) => file.replace(/\\/g, "/") === "features/asm/team-pob.ts"), false, "team-pob.ts is gone");
    const homeSurface = [
      read("app/(asm)/(tabs)/index.tsx"),
      read("features/asm/asm-team-today.tsx"),
      read("features/asm/use-asm-home-view.ts"),
      read("home/asm-home-state.ts"),
      read("features/asm/asm-todays-pob.ts"),
      read("features/asm/asm-todays-pob-view.tsx"),
    ];
    for (const source of homeSurface) {
      for (const banned of ["team-pob", "mr-summary", "getMrSummary", "useTeamPob", "mapWithConcurrency", "useQuery"]) assert.equal(source.includes(banned), false, banned);
    }
    const teamToday = read("features/asm/asm-team-today.tsx");
    assert.match(teamToday, /rankTeam\(team, metric\)/);
    assert.match(teamToday, /minHeight: 40/);
    assert.match(teamToday, /hitSlop=\{4\}/);
  });

  it("the Month to Date strip is the espresso card with ivory numbers, sand labels and a gold POB", () => {
    const strip = read("features/asm/asm-mtd-strip.tsx");
    const tokens = read("theme/tokens.ts");
    assert.match(tokens, /espresso: "#1F1D1A"/);
    assert.match(tokens, /onEspresso: "#FAF7F0"/);
    assert.match(tokens, /onEspressoMuted: "#B8B0A2"/);
    assert.match(tokens, /espressoGold: "#E5C158"/);
    assert.match(strip, /backgroundColor: colors\.espresso,/);
    assert.match(strip, /borderColor: colors\.espressoBorder/);
    assert.match(strip, /eyebrow: \{ \.\.\.typography\.eyebrow, color: colors\.espressoGold \}/);
    assert.match(strip, /label="MTD POB" sub=\{orders\} valueStyle=\{styles\.pobValue\}/);
    assert.match(strip, /adjustsFontSizeToFit/);
  });

  it("Profile shows one Territory row instead of listing every area", () => {
    const profile = read("app/(asm)/profile.tsx");
    assert.match(profile, />Territory</);
    assert.match(profile, /zone\?\.territoryDisplay/);
    assert.equal(profile.includes("Assigned Areas"), false);
  });

  it("Field Alerts shows full IST date + time on alert and notification rows, never time-only", () => {
    const alerts = read("features/asm/asm-field-alerts.tsx");
    assert.equal(alerts.includes("formatIstTime"), false);
    assert.equal(alerts.match(/formatIstDateTime\(/g)?.length, 2);
  });
});

describe("Back and forward navigation have separate 300 ms gates", () => {
  function screens() {
    const clock = fakeClock();
    const stack: string[] = ["home"];
    const forward = createPressGate({ cooldownMs: NAVIGATION_COOLDOWN_MS, now: clock.now });
    const back = createPressGate({ cooldownMs: NAVIGATION_COOLDOWN_MS, now: clock.now });
    const push = guardedNavigator((href: string) => stack.push(href), forward);
    const pop = () => back.run(() => stack.pop());
    return { clock, stack, push, pop };
  }

  it("navigation cools down for 300 ms, while submit buttons keep the 500 ms default", () => {
    assert.equal(NAVIGATION_COOLDOWN_MS, 300);
    assert.equal(SINGLE_PRESS_COOLDOWN_MS, 500);
  });

  it("a double tap on a row within 300 ms pushes one screen", () => {
    const s = screens();
    assert.equal(s.push("doctor/1"), true);
    s.clock.advance(NAVIGATION_COOLDOWN_MS - 1);
    assert.equal(s.push("doctor/1"), false);
    assert.deepEqual(s.stack, ["home", "doctor/1"]);
  });

  it("a double tap on Back within 300 ms pops one screen", () => {
    const s = screens();
    s.push("doctor/1");
    s.clock.advance(NAVIGATION_COOLDOWN_MS);
    s.push("chemist/2");
    s.clock.advance(NAVIGATION_COOLDOWN_MS);
    assert.equal(s.pop(), true);
    s.clock.advance(NAVIGATION_COOLDOWN_MS - 1);
    assert.equal(s.pop(), false);
    assert.deepEqual(s.stack, ["home", "doctor/1"]);
  });

  it("Push then Back, and Back then Push, within 150 ms both land on the first tap", () => {
    const s = screens();
    assert.equal(s.push("doctor/1"), true);
    s.clock.advance(150);
    assert.equal(s.pop(), true, "Back right after opening a screen");
    s.clock.advance(150);
    assert.equal(s.push("doctor/2"), true, "a row right after returning");
    assert.deepEqual(s.stack, ["home", "doctor/2"]);
  });

  it("the app-wide navigationGate and backGate never lock each other", () => {
    assert.notEqual(navigationGate, backGate);
    navigationGate.run(() => undefined);
    assert.equal(navigationGate.isLocked(), true);
    assert.equal(backGate.isLocked(), false, "a push leaves Back open");
    assert.equal(backGate.run(() => undefined), true);
  });

  it("every back arrow uses backGate, never navigationGate", () => {
    const hooks = read("hooks/use-guarded-navigate.ts");
    assert.match(hooks, /router\.replace\(fallback\)\), backGate\)/);
    for (const file of ["features/directory/components/profile-chrome.tsx", "features/products/product-detail-screen.tsx"]) {
      const source = read(file);
      assert.match(source, /backGate\);/, file);
      assert.equal(source.includes("navigationGate"), false, file);
    }
    const sources = (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => ({ file, source: readFileSync(join(root, file), "utf8") }));
    const backOnForwardGate = /useSinglePress\(\s*\(\)\s*=>[\s\S]{0,200}?router\.back\(\)[\s\S]{0,200}?,\s*navigationGate\)/;
    assert.deepEqual(sources.filter(({ source }) => backOnForwardGate.test(source)).map(({ file }) => file), []);
  });
});

describe("No component nests two locks on navigationGate", () => {
  const files = (readdirSync(root, { recursive: true }) as string[])
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => ({ file, source: readFileSync(join(root, file), "utf8") }));

  it("no component wraps an onX prop in useSinglePress(..., navigationGate)", () => {
    const offenders = files.filter(({ source }) => /useSinglePress\(\s*on[A-Z]\w*\s*,\s*navigationGate\s*\)/.test(source)).map(({ file }) => file);
    assert.deepEqual(offenders, []);
  });

  it("no file using a guarded opener also wraps a handler in navigationGate", () => {
    const openers = /useGuardedNavigate\(\)|useOpenProfile\(\)|useOpenActivityLog\(\)/;
    const offenders = files
      .filter(({ file }) => !file.includes("hooks"))
      .filter(({ source }) => openers.test(source) && /useSinglePress\([\s\S]*?navigationGate\)/.test(source))
      .map(({ file }) => file);
    assert.deepEqual(offenders, []);
  });
});
