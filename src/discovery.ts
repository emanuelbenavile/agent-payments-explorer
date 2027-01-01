import { PAGE_SIZE, type Horizon, type HorizonTransaction } from "./horizon.ts";
import type { Network } from "./networks.ts";
import { decodePayment, PAYMENT_SOURCES } from "./payments.ts";
import type { Store } from "./store.ts";

/**
 * Finds facilitators that nobody has listed. A service already known to be paid
 * over x402 may also be paid through others, and those leave a trace: a token
 * transfer to the service whose network fee is paid by a third account.
 *
 * This is a lead, not proof. The third account can be a private facilitator, a
 * wallet that sponsors fees, or the service's own second account.
 */
export interface SponsoredTransfer {
  txHash: string;
  /** Paid the network fee, and is neither the payer nor the recipient. */
  sponsor: string;
  payer: string;
  recipient: string;
  closedAt: string;
}

export interface UnidentifiedSettler {
  account: string;
  payments: number;
  payers: number;
  services: string[];
  firstAt: string;
  lastAt: string;
  lastTx: string;
}

/** Busy accounts are read over several runs, so one service cannot use up the request limit. */
const PAGES_PER_SERVICE = 8;
/** Fewer transfers than this say too little about an account. */
const MIN_PAYMENTS = 10;

/** Reads what is new in every known x402 service. Returns how many sponsored transfers were new. */
export async function discoverSettlers(
  network: Network,
  horizon: Horizon,
  store: Store,
  signal?: AbortSignal,
): Promise<number> {
  const services = new Set(
    store
      .payments(network)
      // Horizon lists transactions of accounts (G…), not of contracts.
      .filter((p) => p.protocol === "x402" && p.payer !== p.recipient && p.recipient.startsWith("G"))
      .map((p) => p.recipient),
  );
  let saved = 0;
  for (const service of services) {
    const cursorId = `discover:${service}`;
    for (let pages = 0; pages < PAGES_PER_SERVICE && !signal?.aborted; pages++) {
      const page = await horizon.accountTransactions(service, store.paymentCursor(network, cursorId));
      const last = page.at(-1);
      if (!last) break;
      const transfers = page.map((raw) => sponsoredTransfer(network, service, raw)).filter((t) => t !== null);
      saved += store.saveSponsored(network, cursorId, transfers, last.paging_token);
      if (page.length < PAGE_SIZE) break;
    }
  }
  return saved;
}

export function sponsoredTransfer(network: Network, service: string, raw: HorizonTransaction): SponsoredTransfer | null {
  let payment;
  try {
    payment = decodePayment(network, { account: service, role: "recipient" }, raw);
  } catch {
    return null; // A service's account also holds transactions this SDK cannot read.
  }
  if (!payment || payment.payer === payment.recipient) return null;
  if (raw.fee_account === payment.payer || raw.fee_account === payment.recipient) return null;
  const { txHash, payer, recipient, closedAt } = payment;
  return { txHash, sponsor: raw.fee_account, payer, recipient, closedAt };
}

/** Known sources are left out here and not when saving, so naming one later needs no new read. */
export function unidentifiedSettlers(store: Store, network: Network): UnidentifiedSettler[] {
  const known = new Set(PAYMENT_SOURCES[network].map((s) => s.account));
  const transfers = store.sponsored(network).filter((t) => !known.has(t.sponsor));
  return [...Map.groupBy(transfers, (t) => t.sponsor)]
    .filter(([, rows]) => rows.length >= MIN_PAYMENTS)
    .map(([account, rows]) => ({
      account,
      payments: rows.length,
      payers: new Set(rows.map((t) => t.payer)).size,
      services: [...new Set(rows.map((t) => t.recipient))],
      firstAt: rows.at(-1)!.closedAt, // rows come newest first
      lastAt: rows[0]!.closedAt,
      lastTx: rows[0]!.txHash,
    }))
    .sort((a, b) => b.payments - a.payments);
}
