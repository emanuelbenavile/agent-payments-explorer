import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { discoverSettlers, sponsoredTransfer, unidentifiedSettlers } from "../src/discovery.ts";
import { PAGE_SIZE } from "../src/horizon.ts";
import { PAYMENT_SOURCES, type PaymentSource } from "../src/payments.ts";
import { Store } from "../src/store.ts";
import { FUNDER as PAYER, RECIPIENT as SERVICE, TOKEN } from "./helpers.ts";
import { build, FACILITATOR, FakeHorizon, record, transfer } from "./horizon.ts";

const x402: PaymentSource = { id: "x402", protocol: "x402", name: "Test", account: PAYER, role: "fee payer", evidence: "" };
const envelope = build(transfer()).toXDR();
let horizon: FakeHorizon;
let store: Store;

beforeEach(() => {
  horizon = new FakeHorizon();
  store = new Store(":memory:");
  const payment = { txHash: "known", ledger: 1, closedAt: "2026-12-27T00:00:00Z", payer: PAYER, recipient: SERVICE };
  store.savePayments("testnet", x402, [{ ...payment, token: TOKEN, amount: 1n }], "1");
});

test("needs a fee payer that is neither the payer nor the service", () => {
  assert.equal(sponsoredTransfer("testnet", SERVICE, record(1, envelope))?.sponsor, FACILITATOR.publicKey());
  for (const fee_account of [PAYER, SERVICE]) {
    assert.equal(sponsoredTransfer("testnet", SERVICE, record(1, envelope, { fee_account })), null);
  }
});

test("ignores an account paying itself, other recipients and unreadable transactions", () => {
  const toItself = build(transfer(SERVICE, 20n, "transfer", SERVICE)).toXDR();
  assert.equal(sponsoredTransfer("testnet", SERVICE, record(1, toItself)), null);
  assert.equal(sponsoredTransfer("testnet", PAYER, record(1, envelope)), null);
  assert.equal(sponsoredTransfer("testnet", SERVICE, record(1, "not xdr")), null);
});

test("reports an account from ten payments on, with its services and payers", async () => {
  horizon.records = Array.from({ length: 9 }, (_, i) => record(i + 1, envelope));
  assert.equal(await discoverSettlers("testnet", horizon, store), 9);
  assert.deepEqual(unidentifiedSettlers(store, "testnet"), []);

  horizon.records.push(record(10, envelope));
  assert.equal(await discoverSettlers("testnet", horizon, store), 1);
  const [found, ...others] = unidentifiedSettlers(store, "testnet");
  assert.equal(others.length, 0);
  assert.deepEqual(
    [found!.account, found!.payments, found!.payers, found!.services],
    [FACILITATOR.publicKey(), 10, 1, [SERVICE]],
  );
});

test("leaves out the sources that are already known", async () => {
  const { account } = PAYMENT_SOURCES.testnet[0]!;
  horizon.records = Array.from({ length: 12 }, (_, i) => record(i + 1, envelope, { fee_account: account }));
  assert.equal(await discoverSettlers("testnet", horizon, store), 12);
  assert.deepEqual(unidentifiedSettlers(store, "testnet"), []);
});

test("reads a busy service over several runs", async () => {
  horizon.records = Array.from({ length: PAGE_SIZE * 8 + 3 }, (_, i) => record(i + 1, envelope));
  assert.equal(await discoverSettlers("testnet", horizon, store), PAGE_SIZE * 8);
  assert.equal(await discoverSettlers("testnet", horizon, store), 3);
});

test("stops when asked to", async () => {
  horizon.records = [record(1, envelope)];
  assert.equal(await discoverSettlers("testnet", horizon, store, AbortSignal.abort()), 0);
  assert.equal(horizon.requests, 0);
});
