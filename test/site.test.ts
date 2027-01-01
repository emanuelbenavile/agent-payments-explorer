import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { sync } from "../src/indexer.ts";
import type { PaymentSource } from "../src/payments.ts";
import { buildReport } from "../src/report.ts";
import { buildSite, serveSite } from "../src/site.ts";
import { Store } from "../src/store.ts";
import * as h from "./helpers.ts";

const OTHER_TOKEN = h.OTHER_CHANNEL;
const source: PaymentSource = { id: "x402", protocol: "x402", name: "Test", account: h.RECIPIENT, role: "recipient", evidence: "" };
const store = new Store(":memory:");
const out = mkdtempSync(join(tmpdir(), "explorer-"));

before(async () => {
  const rpc = new h.FakeRpc();
  rpc.events = [
    h.raw(1100, 0, "open", h.openValue(100n)),
    h.raw(1200, 0, "withdraw", h.withdrawValue(30n)),
    h.raw(1200, 1, "close", h.closeValue(1200)),
    h.raw(1300, 0, "open", h.openValue(5n), h.OTHER_CHANNEL),
  ];
  await sync("testnet", rpc, store);
  const payment = { ledger: 1, closedAt: "2026-12-27T00:00:00Z", payer: h.FUNDER, recipient: h.RECIPIENT };
  store.savePayments("testnet", source, [
    { ...payment, txHash: "a", token: h.TOKEN, amount: 2n ** 80n },
    { ...payment, txHash: "b", token: h.TOKEN, amount: 1n },
    { ...payment, txHash: "c", token: OTHER_TOKEN, amount: 7n },
    { ...payment, txHash: "d", token: h.TOKEN, amount: 9n, payer: h.RECIPIENT },
  ], "3");
  store.saveInstances("testnet", [
    { contractId: h.TOKEN, wasmHash: null, symbol: "USDC", name: "USDC:G", decimals: 7 },
  ]);
});

after(() => rmSync(out, { recursive: true }));

test("totals payments per token, exactly", () => {
  const { x402, mpp } = buildReport(store, "testnet")!.summary.payments;
  assert.equal(mpp.count, 0);
  assert.deepEqual([x402.count, x402.payers, x402.repeatPayers, x402.recipients], [3, 1, 1, 1]);
  assert.deepEqual(x402.volume.map((v) => [v.token, v.count]), [[h.TOKEN, 2], [OTHER_TOKEN, 1]]);
  assert.equal(x402.volume[0]!.amount.replace(".", ""), (2n ** 80n + 1n).toString());
  assert.equal(x402.volume[1]!.amount, "7");
});

test("counts an account paying itself apart, and still lists the payment", () => {
  const { summary, payments } = buildReport(store, "testnet")!;
  assert.equal(summary.payments.x402.selfPayments, 1);
  assert.deepEqual(payments.filter((p) => p.selfPayment).map((p) => [p.tx, p.via]), [["d", "x402"]]);
});

test("lists what the funder of a closed channel can take back", () => {
  const { reclaimable } = buildReport(store, "testnet")!.summary;
  assert.deepEqual(reclaimable, [{ channel: h.CHANNEL, funder: h.FUNDER, token: h.TOKEN, amount: "0.000007" }]);
});

test("reports the time of the last complete read, not the current time", () => {
  assert.equal(buildReport(store, "testnet")!.summary.updatedAt, null);
  store.saveCompletedRead("testnet", "2026-12-27T00:00:00.000Z");
  assert.equal(buildReport(store, "testnet")!.summary.updatedAt, "2026-12-27T00:00:00.000Z");
  assert.equal(buildReport(store, "mainnet"), null);
});

test("writes a site that only serves its own files", async (t) => {
  buildSite(store, out);
  const payments = JSON.parse(readFileSync(join(out, "data/testnet/payments.json"), "utf8"));
  assert.equal(payments.length, 4);

  const server = await serveSite(out, 0);
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  // fetch() cleans ".." before sending, so the raw path needs http.request.
  const status = (path: string) =>
    new Promise((resolve, reject) => {
      request({ host: "127.0.0.1", port, path, agent: false }, (r) => resolve(r.resume().statusCode)).on("error", reject).end();
    });
  assert.equal(await status("/"), 200);
  assert.equal(await status("/data/testnet/summary.json?x=1"), 200);
  for (const path of ["/../package.json", "/%2e%2e/package.json", "/..%2fpackage.json", "/missing.js", "/%", "/data/"]) {
    assert.equal(await status(path), 404, path);
  }
});
