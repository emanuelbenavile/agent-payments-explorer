import { formatAmount, loadChannels, type ChannelStatus } from "./channels.ts";
import { unidentifiedSettlers, type UnidentifiedSettler } from "./discovery.ts";
import type { Network } from "./networks.ts";
import { PAYMENT_SOURCES, type PaymentSource, type Protocol } from "./payments.ts";
import type { Gap, Store } from "./store.ts";

/**
 * The public shape of the data: what the dashboard reads and what an agent can
 * fetch as JSON. Amounts are decimal strings in units of their token.
 */
export interface Report {
  summary: NetworkSummary;
  payments: PaymentView[];
  channels: ChannelView[];
}

export interface NetworkSummary {
  network: Network;
  /** When everything was last read to the end. A failed read does not move it. */
  updatedAt: string | null;
  ledgers: { channelsFrom: number; latest: number; gaps: Gap[] };
  tokens: Record<string, TokenView>;
  sources: readonly PaymentSource[];
  /** Payments between two different accounts. An account paying itself is counted apart. */
  payments: Record<Protocol, ProtocolTotals>;
  /** Accounts that settle payments for x402 services and that no source names. Not in the totals. */
  unidentified: UnidentifiedSettler[];
  channels: { total: number; byStatus: Record<ChannelStatus, number>; funders: number; recipients: number };
  /** Closed channels whose funder can take back what was not withdrawn. */
  reclaimable: { channel: string; funder: string; token: string; amount: string }[];
}

export interface TokenView {
  symbol: string;
  /** `CODE:ISSUER` for classic assets. Symbols alone can be copied. */
  name: string | null;
  /** False when the decimals are unknown and amounts are raw units. */
  decimalsKnown: boolean;
}

export interface ProtocolTotals {
  count: number;
  payers: number;
  /** Payers with more than one payment. */
  repeatPayers: number;
  recipients: number;
  /** Payments whose payer and recipient are the same account. In no other figure here. */
  selfPayments: number;
  firstAt: string | null;
  lastAt: string | null;
  volume: { token: string; amount: string; count: number }[];
}

export interface PaymentView {
  tx: string;
  protocol: Protocol;
  /** The `id` in `sources` that it was found through. */
  via: string;
  /** The payer and the recipient are the same account. */
  selfPayment: boolean;
  at: string;
  ledger: number;
  payer: string;
  recipient: string;
  token: string;
  amount: string;
}

export interface ChannelView {
  channel: string;
  status: ChannelStatus;
  funder: string;
  recipient: string;
  token: string;
  openedAt: string;
  openingDeposit: string;
  minimumTopUp: string;
  withdrawn: string;
  refunded: string;
  refundableAtLedger: number | null;
  refundWaitingPeriod: number;
  wasmHash: string | null;
  events: { kind: string; at: string; ledger: number; tx: string; amount: string | null }[];
}

interface TokenRow {
  token: string;
  symbol: string | null;
  tokenName: string | null;
  decimals: number | null;
}

/** Returns null when the network has not been indexed yet. */
export function buildReport(store: Store, network: Network): Report | null {
  const progress = store.progress(network);
  if (!progress) return null;

  const tokens: Record<string, TokenView> = {};
  const addToken = (row: TokenRow) => {
    tokens[row.token] ??= {
      symbol: row.tokenName === "native" ? "XLM" : (row.symbol ?? "unknown token"),
      name: row.tokenName,
      decimalsKnown: row.decimals !== null,
    };
  };
  const amountOf = (units: bigint, { decimals }: TokenRow) =>
    decimals === null ? units.toString() : formatAmount(units, decimals);

  const paymentRows = store.payments(network);
  paymentRows.forEach(addToken);
  const totals = (protocol: Protocol): ProtocolTotals => {
    const all = paymentRows.filter((p) => p.protocol === protocol);
    const rows = all.filter((p) => p.payer !== p.recipient);
    const byPayer = [...Map.groupBy(rows, (p) => p.payer).values()];
    const volume = [...Map.groupBy(rows, (p) => p.token).values()].map((group) => ({
      token: group[0]!.token,
      amount: amountOf(group.reduce((sum, p) => sum + BigInt(p.amount), 0n), group[0]!),
      count: group.length,
    }));
    return {
      count: rows.length,
      payers: byPayer.length,
      repeatPayers: byPayer.filter((payments) => payments.length > 1).length,
      recipients: new Set(rows.map((p) => p.recipient)).size,
      selfPayments: all.length - rows.length,
      firstAt: rows.at(-1)?.closedAt ?? null, // rows come newest first
      lastAt: rows[0]?.closedAt ?? null,
      volume: volume.sort((a, b) => b.count - a.count),
    };
  };

  const eventsByContract = Map.groupBy(store.events(network), (e) => e.contract);
  const { channels } = loadChannels(store, network);
  const byStatus: Record<ChannelStatus, number> = { open: 0, closing: 0, closed: 0, refunded: 0 };
  const reclaimable: NetworkSummary["reclaimable"] = [];
  const channelViews = channels.map((c): ChannelView => {
    addToken(c);
    byStatus[c.status]++;
    const left = c.openingDeposit + c.minimumTopUp - c.withdrawn;
    if (c.status === "closed" && left > 0n) {
      reclaimable.push({ channel: c.contract, funder: c.funder, token: c.token, amount: amountOf(left, c) });
    }
    return {
      channel: c.contract,
      status: c.status,
      funder: c.funder,
      recipient: c.recipient,
      token: c.token,
      openedAt: c.openedAt,
      openingDeposit: amountOf(c.openingDeposit, c),
      minimumTopUp: amountOf(c.minimumTopUp, c),
      withdrawn: amountOf(c.withdrawn, c),
      refunded: amountOf(c.refunded, c),
      refundableAtLedger: c.refundableAtLedger,
      refundWaitingPeriod: c.refundWaitingPeriod,
      wasmHash: c.wasmHash,
      events: (eventsByContract.get(c.contract) ?? []).map((e) => ({
        kind: e.kind,
        at: e.closedAt,
        ledger: e.ledger,
        tx: e.txHash,
        amount: e.amount === null ? null : amountOf(BigInt(e.amount), c),
      })),
    };
  });

  return {
    summary: {
      network,
      updatedAt: store.lastCompletedRead(network),
      ledgers: { channelsFrom: progress.firstLedger, latest: progress.latestLedger, gaps: store.gaps(network) },
      tokens,
      sources: PAYMENT_SOURCES[network],
      payments: { x402: totals("x402"), mpp: totals("mpp") },
      unidentified: unidentifiedSettlers(store, network),
      channels: {
        total: channels.length,
        byStatus,
        funders: new Set(channels.map((c) => c.funder)).size,
        recipients: new Set(channels.map((c) => c.recipient)).size,
      },
      reclaimable,
    },
    payments: paymentRows.map((p) => ({
      tx: p.txHash,
      protocol: p.protocol,
      via: p.source,
      selfPayment: p.payer === p.recipient,
      at: p.closedAt,
      ledger: p.ledger,
      payer: p.payer,
      recipient: p.recipient,
      token: p.token,
      amount: amountOf(BigInt(p.amount), p),
    })),
    channels: channelViews,
  };
}
