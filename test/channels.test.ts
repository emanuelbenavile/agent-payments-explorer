import assert from "node:assert/strict";
import { test } from "node:test";
import { buildChannel, formatAmount } from "../src/channels.ts";
import type { ChannelRow, EventRow } from "../src/store.ts";

const row = { contract: "C", token: "T" } as ChannelRow;

let nextId = 0;
const event = (kind: EventRow["kind"], fields: Partial<EventRow>): EventRow => ({
  id: String(nextId++), contract: "C", kind, ledger: 1, closedAt: "", txHash: "", amount: null, effectiveAtLedger: null, ...fields,
});
const open = event("open", { amount: "100" });
const closeAt = (effectiveAtLedger: number) => event("close", { effectiveAtLedger });

test("a close is pending until its ledger arrives", () => {
  assert.equal(buildChannel(row, [open], 50).status, "open");
  assert.equal(buildChannel(row, [open, closeAt(60)], 59).status, "closing");
  assert.equal(buildChannel(row, [open, closeAt(60)], 60).status, "closed");
});

test("the recipient closing early replaces the pending close", () => {
  const channel = buildChannel(row, [open, closeAt(900), closeAt(50)], 55);
  assert.equal(channel.status, "closed");
  assert.equal(channel.refundableAtLedger, 50);
});

test("infers the smallest top-up when more was paid out than deposited", () => {
  const events = [open, event("withdraw", { amount: "90" }), event("refund", { amount: "40" })];
  const channel = buildChannel(row, events, 50);
  assert.equal(channel.minimumTopUp, 30n);
  assert.equal(channel.status, "refunded");
});

test("formats amounts without rounding", () => {
  assert.equal(formatAmount(723525n, 7), "0.0723525");
  assert.equal(formatAmount(10000000n, 7), "1");
  assert.equal(formatAmount(-5n, 1), "-0.5");
  assert.equal(formatAmount(12n, 0), "12");
  assert.equal(formatAmount(12n, null), "12 raw units");
});
