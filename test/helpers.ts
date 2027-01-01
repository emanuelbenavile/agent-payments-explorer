import { Address, Keypair, nativeToScVal, StrKey, xdr } from "@stellar/stellar-sdk";
import type { EventsPage, EventsRequest, Health, LedgerEntry, RawEvent, Rpc } from "../src/rpc.ts";

const contract = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
const account = (n: number) => Keypair.fromRawEd25519Seed(Buffer.alloc(32, n)).publicKey();

export const FUNDER = account(1);
export const RECIPIENT = account(2);
export const TOKEN = contract(9);
export const CHANNEL = contract(1);
export const OTHER_CHANNEL = contract(2);

const address = (value: string) => new Address(value).toScVal();
const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });
const u32 = (value: number) => nativeToScVal(value, { type: "u32" });

/** Contract events store their fields sorted by name. */
function map(fields: Record<string, xdr.ScVal>): string {
  const entries = Object.keys(fields)
    .sort()
    .map((name) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: fields[name]! }));
  return xdr.ScVal.scvMap(entries).toXDR("base64");
}

export const symbol = (name: string) => xdr.ScVal.scvSymbol(name).toXDR("base64");

export function raw(ledger: number, index: number, name: string, value: string, contractId = CHANNEL): RawEvent {
  return {
    id: cursorAt(ledger, index),
    ledger,
    ledgerClosedAt: "2026-12-27T00:00:00Z",
    contractId,
    txHash: "ab".repeat(32),
    topic: [symbol(name)],
    value,
  };
}

export const cursorAt = (ledger: number, index = 0) =>
  `${(BigInt(ledger) << 32n).toString().padStart(19, "0")}-${String(index).padStart(10, "0")}`;

export const openValue = (amount: bigint, extra: Record<string, xdr.ScVal> = {}) =>
  map({
    amount: i128(amount),
    commitment_key: nativeToScVal(Buffer.alloc(32, 7)),
    from: address(FUNDER),
    refund_waiting_period: u32(100),
    to: address(RECIPIENT),
    token: address(TOKEN),
    ...extra,
  });
export const maxAmount = { max_amount: i128(5n) };
export const withdrawValue = (amount: bigint) => map({ amount: i128(amount), to: address(RECIPIENT) });
export const refundValue = (amount: bigint) => map({ amount: i128(amount), from: address(FUNDER) });
export const closeValue = (ledger: number) => map({ effective_at_ledger: u32(ledger) });
export const vaultWithdrawValue = () => map({ assets: i128(1n), shares: i128(1n) });

/** Serves events in pages the way the RPC does, over a retention window. */
export class FakeRpc implements Rpc {
  health: Health = { oldestLedger: 1000, latestLedger: 2000 };
  events: RawEvent[] = [];
  pageSize = 2;
  requests: EventsRequest[] = [];

  async getHealth(): Promise<Health> {
    return this.health;
  }

  async getEvents(request: EventsRequest): Promise<EventsPage> {
    this.requests.push(request);
    const after = request.cursor ?? cursorAt(request.startLedger!);
    const pending = this.events.filter((e) => (request.cursor ? e.id > after : e.id >= after));
    const events = pending.slice(0, this.pageSize);
    const cursor = events.at(-1)?.id ?? cursorAt(this.health.latestLedger, 4294967295);
    return { events, cursor, latestLedger: this.health.latestLedger };
  }

  async getLedgerEntries(): Promise<LedgerEntry[]> {
    return [];
  }
}
