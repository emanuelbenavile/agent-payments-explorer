import type { Network } from "./networks.ts";
import type { ChannelRow, EventRow, Gap, Store } from "./store.ts";

/**
 * - open: accepting payments
 * - closing: the funder started a close and the waiting period is running
 * - closed: the close is effective and no refund has been seen
 * - refunded: the remaining balance went back to the funder
 */
export type ChannelStatus = "open" | "closing" | "closed" | "refunded";

export interface Channel extends ChannelRow {
  status: ChannelStatus;
  openedAt: string;
  openingDeposit: bigint;
  withdrawn: bigint;
  withdrawals: number;
  refunded: bigint;
  /** Ledger at which the funder can take back what was not withdrawn. */
  refundableAtLedger: number | null;
  /**
   * `top_up` emits no channel event. When a channel paid out more than its
   * opening deposit, the difference is the least that must have been added.
   */
  minimumTopUp: bigint;
}

export interface TokenTotals {
  token: string;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
  channels: number;
  deposited: bigint;
  withdrawn: bigint;
  refunded: bigint;
}

export interface Summary {
  network: Network;
  firstLedger: number;
  latestLedger: number;
  gaps: Gap[];
  channels: number;
  byStatus: Record<ChannelStatus, number>;
  withdrawals: number;
  funders: number;
  recipients: number;
  wasmHashes: number;
  /** Totals are per token. Adding up different tokens would mean nothing. */
  tokens: TokenTotals[];
  /** Events of channels opened before the indexed range. Kept, not counted. */
  unmatchedEvents: number;
}

export function buildChannel(row: ChannelRow, events: EventRow[], latestLedger: number): Channel {
  const total = (kind: EventRow["kind"]) =>
    events.filter((e) => e.kind === kind).reduce((sum, e) => sum + BigInt(e.amount ?? 0), 0n);

  const openingDeposit = total("open");
  const withdrawn = total("withdraw");
  const refunded = total("refund");
  // The recipient can cut the waiting period short, so the last close wins.
  const refundableAtLedger = events.findLast((e) => e.kind === "close")?.effectiveAtLedger ?? null;
  const paidOut = withdrawn + refunded;

  let status: ChannelStatus = "open";
  if (events.some((e) => e.kind === "refund")) status = "refunded";
  else if (refundableAtLedger !== null) status = refundableAtLedger <= latestLedger ? "closed" : "closing";

  return {
    ...row,
    status,
    openedAt: events.find((e) => e.kind === "open")?.closedAt ?? "",
    openingDeposit,
    withdrawn,
    withdrawals: events.filter((e) => e.kind === "withdraw").length,
    refunded,
    refundableAtLedger,
    minimumTopUp: paidOut > openingDeposit ? paidOut - openingDeposit : 0n,
  };
}

export function loadChannels(store: Store, network: Network): { channels: Channel[]; unmatchedEvents: number } {
  const latestLedger = store.progress(network)?.latestLedger ?? 0;
  const byContract = Map.groupBy(store.events(network), (e) => e.contract);
  const channels = store.channels(network).map((row) => {
    const events = byContract.get(row.contract) ?? [];
    byContract.delete(row.contract);
    return buildChannel(row, events, latestLedger);
  });
  const unmatchedEvents = [...byContract.values()].reduce((sum, events) => sum + events.length, 0);
  return { channels, unmatchedEvents };
}

export function summarize(store: Store, network: Network): Summary | null {
  const progress = store.progress(network);
  if (!progress) return null;
  const { channels, unmatchedEvents } = loadChannels(store, network);

  const byStatus: Summary["byStatus"] = { open: 0, closing: 0, closed: 0, refunded: 0 };
  const tokens = new Map<string, TokenTotals>();
  for (const c of channels) {
    byStatus[c.status]++;
    const t = tokens.get(c.token) ?? {
      token: c.token,
      symbol: c.symbol,
      name: c.tokenName,
      decimals: c.decimals,
      channels: 0,
      deposited: 0n,
      withdrawn: 0n,
      refunded: 0n,
    };
    t.channels++;
    t.deposited += c.openingDeposit;
    t.withdrawn += c.withdrawn;
    t.refunded += c.refunded;
    tokens.set(c.token, t);
  }

  return {
    network,
    firstLedger: progress.firstLedger,
    latestLedger: progress.latestLedger,
    gaps: store.gaps(network),
    channels: channels.length,
    byStatus,
    withdrawals: channels.reduce((sum, c) => sum + c.withdrawals, 0),
    funders: new Set(channels.map((c) => c.funder)).size,
    recipients: new Set(channels.map((c) => c.recipient)).size,
    wasmHashes: new Set(channels.map((c) => c.wasmHash).filter(Boolean)).size,
    tokens: [...tokens.values()].sort((a, b) => b.channels - a.channels),
    unmatchedEvents,
  };
}

/** Raw units are shown as they are when the token's decimals are unknown. */
export function formatAmount(units: bigint, decimals: number | null): string {
  if (decimals === null) return `${units} raw units`;
  if (decimals === 0) return units.toString();
  const sign = units < 0n ? "-" : "";
  const digits = (units < 0n ? -units : units).toString().padStart(decimals + 1, "0");
  const fraction = digits.slice(-decimals).replace(/0+$/, "");
  return sign + digits.slice(0, -decimals) + (fraction && `.${fraction}`);
}
