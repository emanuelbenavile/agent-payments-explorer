import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Asset, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { PAGE_SIZE } from "../src/horizon.ts";
import { decodePayment, syncPayments, type PaymentSource } from "../src/payments.ts";
import { Store } from "../src/store.ts";
import { FUNDER as PAYER, RECIPIENT as SERVICE, TOKEN } from "./helpers.ts";
import { build, FACILITATOR, FakeHorizon, record, transfer } from "./horizon.ts";

const x402: PaymentSource = { id: "x402", protocol: "x402", name: "Test", account: FACILITATOR.publicKey(), role: "fee payer", evidence: "" };
const mpp: PaymentSource = { id: "mpp", protocol: "mpp", name: "Test", account: SERVICE, role: "recipient", evidence: "" };

let horizon: FakeHorizon;
let store: Store;

beforeEach(() => {
  horizon = new FakeHorizon();
  store = new Store(":memory:");
});

test("reads the payer, recipient, token and amount of a payment", () => {
  assert.deepEqual(decodePayment("testnet", x402, record(1)), {
    txHash: "1".padStart(64, "0"),
    ledger: 1001,
    closedAt: "2026-12-27T00:00:00Z",
    payer: PAYER,
    recipient: SERVICE,
    token: TOKEN,
    amount: 20n,
  });
});

test("reads a payment wrapped in a fee bump", () => {
  const bump = TransactionBuilder.buildFeeBumpTransaction(FACILITATOR, "400", build(transfer()), Networks.TESTNET);
  assert.equal(decodePayment("testnet", x402, record(1, bump.toXDR()))?.amount, 20n);
});

test("ignores transactions that are not payments", () => {
  const classic = Operation.payment({ destination: SERVICE, asset: Asset.native(), amount: "1" });
  assert.equal(decodePayment("testnet", x402, record(1, build(classic).toXDR())), null);
  assert.equal(decodePayment("testnet", x402, record(1, build(transfer(SERVICE, 20n, "approve")).toXDR())), null);
  assert.equal(decodePayment("testnet", x402, record(1, undefined, { successful: false })), null);
});

test("only counts x402 when the facilitator pays the fee, and MPP when the service is paid", () => {
  assert.equal(decodePayment("testnet", x402, record(1, undefined, { fee_account: PAYER })), null);
  assert.ok(decodePayment("testnet", mpp, record(1, undefined, { fee_account: PAYER })));
  assert.equal(decodePayment("testnet", mpp, record(1, build(transfer(PAYER)).toXDR())), null);
});

test("reads every page and never counts a payment twice", async () => {
  const envelope = build(transfer()).toXDR();
  horizon.records = Array.from({ length: PAGE_SIZE + 5 }, (_, i) => record(i + 1, envelope));
  assert.equal(await syncPayments("testnet", x402, horizon, store), PAGE_SIZE + 5);
  assert.equal(await syncPayments("testnet", x402, horizon, store), 0);
  horizon.records.push(record(PAGE_SIZE + 6, envelope));
  assert.equal(await syncPayments("testnet", x402, horizon, store), 1);
  assert.equal(store.payments("testnet").length, PAGE_SIZE + 6);
});

test("continues where a failed read stopped", async () => {
  const envelope = build(transfer()).toXDR();
  horizon.records = Array.from({ length: PAGE_SIZE + 5 }, (_, i) => record(i + 1, envelope));
  horizon.failOnRequest = 2;
  await assert.rejects(syncPayments("testnet", x402, horizon, store), /503/);
  assert.equal(store.paymentCursor("testnet", x402.id), String(PAGE_SIZE));
  assert.equal(await syncPayments("testnet", x402, horizon, store), 5);
  assert.equal(store.payments("testnet").length, PAGE_SIZE + 5);
});

test("can start at a given ledger, and only the first time", async () => {
  await syncPayments("testnet", x402, horizon, store, 1000);
  assert.deepEqual(horizon.cursors, [(1000n << 32n).toString()]);
  horizon.records = [record(5_000_000_000_000)];
  await syncPayments("testnet", x402, horizon, store, 1000);
  await syncPayments("testnet", x402, horizon, store, 1000);
  assert.equal(horizon.cursors.at(-1), "5000000000000");
});

test("a renamed source takes over its payments, and a removed one leaves none", () => {
  const payment = { txHash: "a".repeat(64), ledger: 1, closedAt: "2026-12-27T00:00:00Z", payer: PAYER, recipient: SERVICE, token: TOKEN, amount: 1n };
  const renamed = { ...mpp, id: "mpp-new" };
  store.savePayments("testnet", mpp, [payment], "1");
  store.savePayments("testnet", x402, [], "1");
  store.saveSponsored("testnet", "discover:service", [], "1");

  assert.equal(store.keepSources("testnet", ["x402", "mpp"]), 0);
  assert.equal(store.paymentCursor("testnet", "mpp"), "1");

  assert.equal(store.keepSources("testnet", ["x402", "mpp-new"]), 1);
  assert.equal(store.paymentCursor("testnet", "x402"), null);
  assert.equal(store.paymentCursor("testnet", "discover:service"), "1");
  store.savePayments("testnet", renamed, [payment], "1");
  assert.deepEqual(store.payments("testnet").map((p) => p.source), ["mpp-new"]);

  store.keepSources("testnet", ["x402"]);
  assert.deepEqual(store.payments("testnet"), []);
});
