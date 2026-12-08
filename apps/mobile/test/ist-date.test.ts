import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatIstDateLabel, formatIstDateTime, formatIstTime, getCurrentIstDateString, getIstGreeting, getIstMonthStartString } from "../src/utils/ist-date";

describe("getCurrentIstDateString (Asia/Kolkata, UTC+05:30)", () => {
  it("rolls the IST day over at 18:30 UTC", () => {
    assert.equal(getCurrentIstDateString(new Date("2026-12-06T18:29:59.999Z")), "2026-12-06");
    assert.equal(getCurrentIstDateString(new Date("2026-12-06T18:30:00.000Z")), "2026-12-07");
  });

  it("is already the next IST day just after UTC midnight and still the same IST day just before it", () => {
    assert.equal(getCurrentIstDateString(new Date("2026-12-07T00:00:00.000Z")), "2026-12-07");
    assert.equal(getCurrentIstDateString(new Date("2026-12-06T23:59:59.000Z")), "2026-12-07");
  });

  it("handles month, year and leap-day boundaries", () => {
    assert.equal(getCurrentIstDateString(new Date("2026-12-31T18:30:00.000Z")), "2027-01-01");
    assert.equal(getCurrentIstDateString(new Date("2028-02-28T18:30:00.000Z")), "2028-02-29");
    assert.equal(getCurrentIstDateString(new Date("2028-02-29T18:30:00.000Z")), "2028-03-01");
  });

  it("does not depend on the process time zone", () => {
    const original = process.env.TZ;
    try {
      for (const tz of ["UTC", "America/Los_Angeles", "Pacific/Auckland"]) {
        process.env.TZ = tz;
        assert.equal(getCurrentIstDateString(new Date("2026-12-06T20:00:00.000Z")), "2026-12-07");
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  it("returns the first day of the IST month", () => {
    assert.equal(getIstMonthStartString(new Date("2026-12-07T05:00:00.000Z")), "2026-12-01");
    // 18:30 UTC on 30 Nov is already 1 Dec in IST.
    assert.equal(getIstMonthStartString(new Date("2026-11-30T18:30:00.000Z")), "2026-12-01");
    assert.equal(getIstMonthStartString(new Date("2026-11-30T18:29:00.000Z")), "2026-11-01");
  });
});

describe("IST formatting", () => {
  it("formats a 12-hour time", () => {
    assert.equal(formatIstTime("2026-12-07T02:44:00.000Z"), "8:14 AM");
    assert.equal(formatIstTime("2026-12-06T18:30:00.000Z"), "12:00 AM");
    assert.equal(formatIstTime("2026-12-07T06:30:00.000Z"), "12:00 PM");
    assert.equal(formatIstTime("2026-12-07T13:05:00.000Z"), "6:35 PM");
  });

  it("returns an em dash for garbage", () => {
    assert.equal(formatIstTime("not a date"), "—");
    assert.equal(formatIstDateTime("nope"), "—");
  });

  it("formats date labels and date-times", () => {
    assert.equal(formatIstDateLabel("2026-12-07"), "Mon, 7 Dec");
    assert.equal(formatIstDateLabel("garbage"), "garbage");
    assert.equal(formatIstDateTime("2026-12-07T02:44:00.000Z"), "7 Dec, 8:14 AM");
    // Rolls into the next IST calendar day.
    assert.equal(formatIstDateTime("2026-12-06T20:00:00.000Z"), "7 Dec, 1:30 AM");
  });

  it("greets by the IST hour", () => {
    assert.equal(getIstGreeting(new Date("2026-12-07T02:44:00.000Z")), "Good morning");
    assert.equal(getIstGreeting(new Date("2026-12-07T06:30:00.000Z")), "Good afternoon");
    assert.equal(getIstGreeting(new Date("2026-12-07T11:30:00.000Z")), "Good evening");
  });
});
