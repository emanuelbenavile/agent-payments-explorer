import assert from "node:assert/strict";
import { test } from "node:test";
import { PAYMENT_SOURCES } from "../src/payments.ts";
import { readSources } from "../src/sources.ts";
import { FUNDER, RECIPIENT } from "./helpers.ts";

const service = { id: "mpp-test", protocol: "mpp", name: "Test", account: RECIPIENT, role: "recipient", evidence: "https://example.com/openapi.json" };
const read = (...mainnet: unknown[]) => readSources({ mainnet, testnet: [] }).mainnet;

test("the public list is valid and covers both networks", () => {
  assert.ok(PAYMENT_SOURCES.mainnet.some((s) => s.protocol === "mpp"));
  assert.ok(PAYMENT_SOURCES.testnet.length > 0);
});

test("accepts a service and drops fields it does not know", () => {
  assert.deepEqual(read({ ...service, extra: 1 }), [service]);
});

test("rejects an entry that would count the wrong payments", () => {
  assert.throws(() => read({ ...service, account: "GABC" }), /mpp-test: account/);
  assert.throws(() => read({ ...service, role: "fee payer" }), /role "recipient"/);
  assert.throws(() => read({ ...service, protocol: "other" }), /protocol/);
  assert.throws(() => read({ ...service, evidence: "javascript:alert(1)" }), /https link/);
  assert.throws(() => read(null), /mainnet source 1/);
});

test("rejects a repeated id or account", () => {
  assert.throws(() => read(service, { ...service, account: FUNDER }), /id is already listed/);
  assert.throws(() => read(service, { ...service, id: "mpp-other" }), /account is already listed/);
});
