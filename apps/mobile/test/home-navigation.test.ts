import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createInitialState } from "expo-router/build/react-navigation/core/createInitialState";
import { StackRouter } from "expo-router/build/react-navigation/routers/StackRouter";
import { guardedNavigator } from "../src/utils/guarded-navigate";
import { createPressGate, SINGLE_PRESS_COOLDOWN_MS } from "../src/utils/press-gate";

const root = fileURLToPath(new URL("../src", import.meta.url));

/** The MR stack: the tab bar plus the screens Home's cards open. */
const ROUTE_NAMES = ["(tabs)", "activity-logs", "planner", "performance", "eod-reports", "schedule"];
const HOME_TARGETS = ["/(mr)/activity-logs", "/(mr)/planner", "/(mr)/performance", "/(mr)/eod-reports", "/(mr)/schedule"] as const;

type StackState = ReturnType<typeof initialStack>;

function initialStack() {
  return { ...createInitialState({ routeNames: ROUTE_NAMES, initialRouteName: "(tabs)", parentChain: "" }), type: "stack" as const, stale: false as const, preloadedRoutes: [] };
}

/** Expo Router 58's own StackRouter reducer, so these tests break if the library's PUSH / NAVIGATE semantics change. */
function createStack() {
  const router = StackRouter({});
  const config = { routeNames: ROUTE_NAMES, routeParamList: {}, routeGetIdList: {} };
  let state: StackState = initialStack();
  const dispatch = (action: { type: string; payload?: { name: string } }) => {
    const result = router.getStateForAction(state as never, action as never, config as never);
    assert.ok(typeof result === "object" && result !== null && "state" in result, `${action.type} was not handled`);
    state = result.state as unknown as StackState;
  };
  const nameOf = (href: string) => href.replace("/(mr)/", "");
  return {
    push: (href: string) => dispatch({ type: "PUSH", payload: { name: nameOf(href) } }),
    navigate: (href: string) => dispatch({ type: "NAVIGATE", payload: { name: nameOf(href) } }),
    back: () => dispatch({ type: "GO_BACK" }),
    names: () => state.routes.map((route) => route.name),
  };
}

function fakeClock() {
  let ms = 0;
  return { now: () => ms, advance: (by: number) => (ms += by) };
}

describe("Home cards push their screen exactly once", () => {
  it("reproduces the device bug: two press events through router.push stack two copies", () => {
    const stack = createStack();
    stack.push("/(mr)/performance");
    stack.push("/(mr)/performance");
    assert.deepEqual(stack.names(), ["(tabs)", "performance", "performance"]);
  });

  for (const href of HOME_TARGETS) {
    it(`a double tap on ${href} opens one copy, and one back returns to Home`, () => {
      const stack = createStack();
      const clock = fakeClock();
      const open = guardedNavigator(stack.navigate, createPressGate({ now: clock.now }));

      assert.equal(open(href), true);
      assert.equal(open(href), false);
      assert.deepEqual(stack.names(), ["(tabs)", href.replace("/(mr)/", "")]);

      stack.back();
      assert.deepEqual(stack.names(), ["(tabs)"]);
    });
  }

  it("a late second press (after the cooldown) still cannot add a duplicate, because NAVIGATE to the top screen is a no-op", () => {
    const stack = createStack();
    const clock = fakeClock();
    const open = guardedNavigator(stack.navigate, createPressGate({ now: clock.now }));

    open("/(mr)/planner");
    clock.advance(SINGLE_PRESS_COOLDOWN_MS + 1);
    assert.equal(open("/(mr)/planner"), true);
    assert.deepEqual(stack.names(), ["(tabs)", "planner"]);
  });

  it("two different cards tapped in the same instant open only the first", () => {
    const stack = createStack();
    const open = guardedNavigator(stack.navigate, createPressGate({ now: fakeClock().now }));
    open("/(mr)/performance");
    open("/(mr)/planner");
    assert.deepEqual(stack.names(), ["(tabs)", "performance"]);
  });

  it("Home and Profile route every card through the guarded navigator, never a bare router.push", () => {
    const home = readFileSync(`${root}/app/(mr)/(tabs)/index.tsx`, "utf8");
    const profile = readFileSync(`${root}/app/(mr)/(tabs)/profile.tsx`, "utf8");
    for (const href of HOME_TARGETS) {
      assert.equal(home.includes(`router.push("${href}")`), false, href);
      assert.equal(home.includes(`open("${href}")`), true, href);
    }
    for (const href of ["/(mr)/planner", "/(mr)/performance"]) {
      assert.equal(profile.includes(`router.push("${href}")`), false, href);
      assert.equal(profile.includes(`open("${href}")`), true, href);
    }
  });

  it("the MR stack slides opaque screens instead of Android's default cross-fade", () => {
    const layout = readFileSync(`${root}/app/(mr)/_layout.tsx`, "utf8");
    assert.match(layout, /animation: "slide_from_right"/);
    assert.match(layout, /contentStyle: \{ backgroundColor: colors\.background \}/);
  });
});
