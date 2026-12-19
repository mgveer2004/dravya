import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { guardedNavigator } from "../src/utils/guarded-navigate";
import { createPressGate, navigationGate, SINGLE_PRESS_COOLDOWN_MS, type PressGate } from "../src/utils/press-gate";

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
    await new Promise((resolve) => setTimeout(resolve, SINGLE_PRESS_COOLDOWN_MS + 50));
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
    assert.match(topBar, /onPress=\{\(\) => open\("\/\(mr\)\/\(tabs\)\/notifications"\)\}/);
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
