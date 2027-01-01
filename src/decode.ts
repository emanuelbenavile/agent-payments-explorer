import { scValToNative, xdr } from "@stellar/stellar-sdk";
import type { RawEvent } from "./rpc.ts";

/**
 * Events of the MPP one-way-channel contract.
 *
 * Every channel is its own contract, and several builds of it are deployed, so
 * there is no single contract id or wasm hash to filter by. What the builds
 * share is the shape of their events: one topic (the event name) and a map with
 * a known set of fields. Other contracts also emit `withdraw` or `close`, so
 * both the topic count and the fields are checked. `open` may carry extra
 * fields, because at least one build on testnet adds `max_amount`.
 */
export type ChannelEvent = {
  id: string;
  contractId: string;
  ledger: number;
  closedAt: string;
  txHash: string;
} & (
  | {
      kind: "open";
      from: string;
      to: string;
      token: string;
      amount: bigint;
      commitmentKey: string;
      refundWaitingPeriod: number;
    }
  | { kind: "withdraw"; to: string; amount: bigint }
  | { kind: "close"; effectiveAtLedger: number }
  | { kind: "refund"; from: string; amount: bigint }
);

const FIELDS: Record<ChannelEvent["kind"], string[]> = {
  open: ["amount", "commitment_key", "from", "refund_waiting_period", "to", "token"],
  withdraw: ["amount", "to"],
  close: ["effective_at_ledger"],
  refund: ["amount", "from"],
};

const KINDS = Object.keys(FIELDS) as ChannelEvent["kind"][];

/** One-topic filters: the RPC drops events with extra topics before sending them. */
export const CHANNEL_TOPICS: string[][] = KINDS.map((kind) => [
  xdr.ScVal.scvSymbol(kind).toXDR("base64"),
]);

/** Returns null when the event does not come from a one-way-channel contract. */
export function decodeChannelEvent(raw: RawEvent): ChannelEvent | null {
  if (raw.topic.length !== 1) return null;
  const kind = KINDS.find((_, i) => CHANNEL_TOPICS[i]![0] === raw.topic[0]);
  if (!kind) return null;

  const value: unknown = scValToNative(xdr.ScVal.fromXDR(raw.value, "base64"));
  if (value === null || typeof value !== "object") return null;
  if (!FIELDS[kind].every((field) => field in value)) return null;
  if (kind !== "open" && Object.keys(value).length !== FIELDS[kind].length) return null;
  const v = value as Record<string, unknown>;

  const base = {
    id: raw.id,
    contractId: raw.contractId,
    ledger: raw.ledger,
    closedAt: raw.ledgerClosedAt,
    txHash: raw.txHash,
  };

  switch (kind) {
    case "open":
      if (!isAddress(v.from) || !isAddress(v.to) || !isAddress(v.token)) return null;
      if (typeof v.amount !== "bigint" || typeof v.refund_waiting_period !== "number") return null;
      if (!(v.commitment_key instanceof Uint8Array)) return null;
      return {
        ...base,
        kind,
        from: v.from,
        to: v.to,
        token: v.token,
        amount: v.amount,
        commitmentKey: Buffer.from(v.commitment_key).toString("hex"),
        refundWaitingPeriod: v.refund_waiting_period,
      };
    case "withdraw":
      if (!isAddress(v.to) || typeof v.amount !== "bigint") return null;
      return { ...base, kind, to: v.to, amount: v.amount };
    case "close":
      if (typeof v.effective_at_ledger !== "number") return null;
      return { ...base, kind, effectiveAtLedger: v.effective_at_ledger };
    case "refund":
      if (!isAddress(v.from) || typeof v.amount !== "bigint") return null;
      return { ...base, kind, from: v.from, amount: v.amount };
  }
}

function isAddress(value: unknown): value is string {
  return typeof value === "string" && /^[GC][A-Z2-7]{55}$/.test(value);
}
