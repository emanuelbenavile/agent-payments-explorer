import { Address, extractBaseAddress, FeeBumpTransaction, Networks, scValToNative, TransactionBuilder } from "@stellar/stellar-sdk";
import { PAGE_SIZE, type Horizon, type HorizonTransaction } from "./horizon.ts";
import type { Network } from "./networks.ts";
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

export const PAYMENT_SOURCES: Record<Network, readonly PaymentSource[]> = {
  mainnet: [
    {
      id: "x402-openzeppelin",
      protocol: "x402",
      name: "OpenZeppelin x402 facilitator",
      account: "GA5SXMFJTUPTZRIEKM6XZLCYOZRMUEE6KGAHL3GXDBG64DYOUIWYIF3M",
      role: "fee payer",
      evidence: "https://channels.openzeppelin.com/x402/supported", // needs a free key
    },
    {
      id: "x402-rail402",
      protocol: "x402",
      name: "Rail402 facilitator",
      account: "GDNEMVVIZENA2WNMGIBPFUNMIKTLDLUFUXKEIG6DYZWHJVFDSWICCFJY",
      role: "fee payer",
      evidence: "https://mainnet.rail402.dev/supported",
    },
    {
      id: "x402-vellar",
      protocol: "x402",
      name: "Vellar facilitator",
      account: "GBB7PVDR642MJSALMD3PN4SAPZHUJP555XQMFJJNUH3AN33UQY7FVL3H",
      role: "fee payer",
      evidence: "https://github.com/Vellar-Wallet/vellar-dapp/blob/main/services/lifecycle-service/src/server.ts",
    },
    // The router sells over both MPP and x402, and the transfer looks the same.
    {
      id: "mpp-rozo",
      protocol: "mpp",
      name: "ROZO MPP Router",
      account: "GDK3AVW3YE6UL3J4WLNKBMP65KSY32YPUKIOC6PXW65XJ3LEG3YIDXXB",
      role: "recipient",
      evidence: "https://apiserver.mpprouter.dev/health",
    },
  ],
  testnet: [
    {
      id: "x402-org",
      protocol: "x402",
      name: "x402.org facilitator",
      account: "GC5OLUZ4WANPN6VT7YGTK2SRMZG762KOVKJXHWIO4K57UBASO2FMNRET",
      role: "fee payer",
      evidence: "https://www.x402.org/facilitator/supported",
    },
  ],
};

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
