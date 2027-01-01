import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { summarize } from "../src/channels.ts";
import { ledgerOf, sync } from "../src/indexer.ts";
import { Store } from "../src/store.ts";
import * as h from "./helpers.ts";

let rpc: h.FakeRpc;
let store: Store;

beforeEach(() => {
  rpc = new h.FakeRpc();
  store = new Store(":memory:");
  rpc.events = [
    h.raw(1100, 0, "open", h.openValue(100n)),
    h.raw(1200, 0, "withdraw", h.withdrawValue(30n)),
    h.raw(1200, 1, "close", h.closeValue(1200)),
    h.raw(1200, 2, "refund", h.refundValue(70n)),
    h.raw(1300, 0, "open", h.openValue(5n), h.OTHER_CHANNEL),
  ];
});

test("reads every page and totals the channels", async () => {
  const result = await sync("testnet", rpc, store);
  assert.deepEqual(result, { saved: 5, ledger: 2000, gap: null });

  const summary = summarize(store, "testnet")!;
  assert.equal(summary.channels, 2);
  assert.deepEqual(summary.byStatus, { open: 1, closing: 0, closed: 0, refunded: 1 });
  assert.equal(summary.tokens[0]!.deposited, 105n);
  assert.equal(summary.tokens[0]!.withdrawn, 30n);
  assert.equal(summary.tokens[0]!.refunded, 70n);
});

test("resumes from the cursor and never counts an event twice", async () => {
  await sync("testnet", rpc, store);
  rpc.events.push(h.raw(2100, 0, "withdraw", h.withdrawValue(2n), h.OTHER_CHANNEL));
  rpc.health = { oldestLedger: 1100, latestLedger: 2200 };
  rpc.requests = [];

  assert.equal((await sync("testnet", rpc, store)).saved, 1);
  assert.ok(rpc.requests.every((request) => request.cursor && !request.startLedger));
  assert.equal(summarize(store, "testnet")!.withdrawals, 2);

  const events = store.events("testnet").length;
  const progress = store.progress("testnet")!;
  store.savePage("testnet", [], progress);
  assert.equal(store.events("testnet").length, events);
});

test("keeps what was indexed after the RPC forgets it, and records the gap", async () => {
  await sync("testnet", rpc, store);
  rpc.events = [h.raw(9100, 0, "withdraw", h.withdrawValue(1n), h.OTHER_CHANNEL)];
  rpc.health = { oldestLedger: 9000, latestLedger: 9500 };

  const { gap } = await sync("testnet", rpc, store);
  assert.deepEqual(gap, { fromLedger: 2000, toLedger: 9049 });
  const summary = summarize(store, "testnet")!;
  assert.deepEqual({ ...summary.gaps[0] }, gap);
  assert.equal(summary.channels, 2);
  assert.equal(summary.withdrawals, 2);
  assert.equal(summary.firstLedger, 1050);
});

test("counts events of channels it never saw open separately", async () => {
  rpc.events = [h.raw(1500, 0, "withdraw", h.withdrawValue(8n))];
  await sync("testnet", rpc, store);
  const summary = summarize(store, "testnet")!;
  assert.equal(summary.channels, 0);
  assert.equal(summary.withdrawals, 0);
  assert.equal(summary.unmatchedEvents, 1);
});

test("stops when the network is behind the saved position", async () => {
  await sync("testnet", rpc, store);
  rpc.health = { oldestLedger: 1, latestLedger: 500 };
  await assert.rejects(sync("testnet", rpc, store), /Testnet was probably reset/);
});

test("keeps the networks apart", async () => {
  await sync("testnet", rpc, store);
  assert.equal(summarize(store, "mainnet"), null);
  await sync("mainnet", new h.FakeRpc(), store);
  assert.equal(summarize(store, "mainnet")!.channels, 0);
});

test("reads the ledger out of a cursor", () => {
  assert.equal(ledgerOf("0284109732989591552-0000000001"), 66149452);
});
