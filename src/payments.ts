import listed from "../sources.json" with { type: "json" };
import { Address, extractBaseAddress, FeeBumpTransaction, Networks, scValToNative, TransactionBuilder } from "@stellar/stellar-sdk";
import { PAGE_SIZE, type Horizon, type HorizonTransaction } from "./horizon.ts";
import type { Network } from "./networks.ts";
import { readSources } from "./sources.ts";
import type { Store } from "./store.ts";

export type Protocol = "x402" | "mpp";

/**
 * A single payment (x402, or MPP in charge mode) is a plain token transfer, and
 * nothing in it says which protocol it belongs to. What identifies it is a known
 * account: the one that pays the network fee, or the one that gets the money.
 */
export interface PaymentSource {
  id: string;
  protocol: Protocol;
  name: string;
  account: string;
  role: "fee payer" | "recipient";
  /** Where its owner, or public code that uses it, names this account. */
  evidence: string;
}

/** Anyone can add their service: see "List your service" in the README. */
export const PAYMENT_SOURCES = readSources(listed);

const PASSPHRASE: Record<Network, string> = { mainnet: Networks.PUBLIC, testnet: Networks.TESTNET };

export interface Payment {
  txHash: string;
  ledger: number;
  closedAt: string;
  payer: string;
  recipient: string;
  token: string;
  amount: bigint;
}

/**
 * Reads the payment out of the signed transaction, so no extra request is needed.
 * Returns null for anything else these accounts do: funding, channel calls, or
 * classic payments, which neither protocol uses.
 */
export function decodePayment(
  network: Network,
  source: Pick<PaymentSource, "account" | "role">,
  raw: HorizonTransaction,
): Payment | null {
  if (!raw.successful) return null;
  if (source.role === "fee payer" && raw.fee_account !== source.account) return null;

  const envelope = TransactionBuilder.fromXDR(raw.envelope_xdr, PASSPHRASE[network]);
  const { operations } = envelope instanceof FeeBumpTransaction ? envelope.innerTransaction : envelope;
  const [operation] = operations;
  // A transaction that calls a contract holds exactly one operation.
  if (operations.length !== 1 || operation?.type !== "invokeHostFunction") return null;
  if (operation.func.type !== "hostFunctionTypeInvokeContract") return null;

  const { contractAddress, functionName, args } = operation.func.invokeContract;
  if (functionName.toString() !== "transfer" || args.length !== 3) return null;
  const [from, to, amount] = args.map((arg) => scValToNative(arg) as unknown);
  if (typeof from !== "string" || typeof to !== "string" || typeof amount !== "bigint") return null;

  const recipient = extractBaseAddress(to);
  if (source.role === "recipient" && recipient !== source.account) return null;

  return {
    txHash: raw.hash,
    ledger: raw.ledger,
    closedAt: raw.created_at,
    payer: extractBaseAddress(from),
    recipient,
    token: Address.fromScAddress(contractAddress).toString(),
    amount,
  };
}

/**
 * Reads one source from its saved cursor to the end. Returns how many payments were new.
 * The first read starts at `fromLedger`, or at the account's first transaction.
 */
export async function syncPayments(
  network: Network,
  source: PaymentSource,
  horizon: Horizon,
  store: Store,
  fromLedger?: number,
): Promise<number> {
  let saved = 0;
  const start = fromLedger === undefined ? null : ledgerCursor(fromLedger);
  for (;;) {
    const cursor = store.paymentCursor(network, source.id) ?? start;
    const page = await horizon.accountTransactions(source.account, cursor);
    const last = page.at(-1);
    if (!last) return saved;
    if (last.paging_token === cursor) throw new Error(`${source.id}: Horizon returned the same page twice`);

    const payments = page.map((raw) => decodePayment(network, source, raw)).filter((p) => p !== null);
    saved += store.savePayments(network, source, payments, last.paging_token);
    if (page.length < PAGE_SIZE) return saved;
  }
}

/** Horizon cursors hold the ledger in their upper 32 bits. */
function ledgerCursor(ledger: number): string {
  return (BigInt(ledger) << 32n).toString();
}
