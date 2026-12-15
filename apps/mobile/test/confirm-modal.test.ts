import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { deleteReminderConfirm } from "../src/features/planner/screen-model";
import { signOutConfirmCopy } from "../src/session/sign-out-copy";

const src = fileURLToPath(new URL("../src", import.meta.url));

describe("Dravya confirmation modal", () => {
  it("shows the reminder title and the exact sign-out warning", () => {
    assert.deepEqual(deleteReminderConfirm("  Call Dr. Rao  "), {
      title: "Delete reminder",
      message: "Call Dr. Rao",
      confirmLabel: "Delete",
    });
    assert.equal(deleteReminderConfirm("   ").message, "This reminder");

    const pending = signOutConfirmCopy(1);
    assert.equal(pending.title, "Sign out of Dravya?");
    assert.equal(pending.confirmLabel, "Sign Out");
    assert.equal(
      pending.message,
      "1 record has not synced yet. Dravya will try to send them first; anything still unsent will be permanently deleted from this phone.",
    );
    assert.equal(
      signOutConfirmCopy(2).message,
      "2 records have not synced yet. Dravya will try to send them first; anything still unsent will be permanently deleted from this phone.",
    );
    assert.equal(signOutConfirmCopy(0).message, "All Dravya data on this phone will be removed.");
  });

  it("uses the themed modal for delete reminder and sign out", () => {
    const modal = readFileSync(join(src, "components", "confirm-modal.tsx"), "utf8");
    const planner = readFileSync(join(src, "features", "planner", "planner-screen.tsx"), "utf8");
    const signOut = readFileSync(join(src, "session", "use-sign-out.tsx"), "utf8");
    const profile = readFileSync(join(src, "app", "(mr)", "(tabs)", "profile.tsx"), "utf8");
    const header = readFileSync(join(src, "components", "home-header.tsx"), "utf8");

    assert.match(modal, /borderRadius: 20/);
    assert.match(modal, /colors\.scrim/);
    assert.match(modal, /colors\.surface/);
    assert.match(modal, /colors\.medallionCrimson/);
    assert.match(modal, /cancelLabel = "Cancel"/);
    assert.doesNotMatch(modal, /Alert\.alert/);

    assert.match(planner, /ConfirmModal/);
    assert.match(planner, /deleteReminderConfirm/);
    assert.match(planner, /icon="trash-outline"/);
    assert.doesNotMatch(planner, /Alert\.alert/);

    assert.match(signOut, /ConfirmModal/);
    assert.match(signOut, /signOutConfirmCopy/);
    assert.match(signOut, /icon="log-out-outline"/);
    assert.match(signOut, /actions\.logout/);
    assert.doesNotMatch(signOut, /Alert\.alert/);
    assert.match(profile, /signOutDialog/);
    assert.match(header, /signOutDialog/);
  });
});
