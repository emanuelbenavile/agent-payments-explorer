import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeChannelEvent } from "../src/decode.ts";
import * as h from "./helpers.ts";

test("decodes the four channel events", () => {
  const open = decodeChannelEvent(h.raw(1, 0, "open", h.openValue(50n)));
  assert.deepEqual(open, {
    id: h.cursorAt(1),
    contractId: h.CHANNEL,
    ledger: 1,
    closedAt: "2026-12-27T00:00:00Z",
    txHash: "ab".repeat(32),
    kind: "open",
    from: h.FUNDER,
    to: h.RECIPIENT,
    token: h.TOKEN,
    amount: 50n,
    commitmentKey: "07".repeat(32),
    refundWaitingPeriod: 100,
  });
  const withdraw = decodeChannelEvent(h.raw(1, 1, "withdraw", h.withdrawValue(3n)));
  assert.ok(withdraw?.kind === "withdraw" && withdraw.amount === 3n);
  const close = decodeChannelEvent(h.raw(1, 2, "close", h.closeValue(9)));
  assert.ok(close?.kind === "close" && close.effectiveAtLedger === 9);
  const refund = decodeChannelEvent(h.raw(1, 3, "refund", h.refundValue(4n)));
  assert.ok(refund?.kind === "refund" && refund.amount === 4n);
});

test("keeps amounts wider than 64 bits exact", () => {
  const amount = 2n ** 100n + 1n;
  const event = decodeChannelEvent(h.raw(1, 0, "withdraw", h.withdrawValue(amount)));
  assert.ok(event?.kind === "withdraw" && event.amount === amount);
});

test("accepts channel builds that add fields to open", () => {
  assert.equal(decodeChannelEvent(h.raw(1, 0, "open", h.openValue(1n, h.maxAmount)))?.kind, "open");
});

test("rejects events of other contracts that reuse the names", () => {
  assert.equal(decodeChannelEvent(h.raw(1, 0, "withdraw", h.vaultWithdrawValue())), null);
  const twoTopics = { ...h.raw(1, 0, "withdraw", h.withdrawValue(1n)), topic: [h.symbol("withdraw"), h.symbol("x")] };
  assert.equal(decodeChannelEvent(twoTopics), null);
  assert.equal(decodeChannelEvent(h.raw(1, 0, "transfer", h.withdrawValue(1n))), null);
  assert.equal(decodeChannelEvent(h.raw(1, 0, "open", h.symbol("nope"))), null);
});
