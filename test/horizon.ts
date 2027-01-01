import { Account, Address, Keypair, nativeToScVal, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { PAGE_SIZE, type Horizon, type HorizonTransaction } from "../src/horizon.ts";
import { FUNDER as PAYER, RECIPIENT as SERVICE, TOKEN } from "./helpers.ts";

export const FACILITATOR = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3));

export const transfer = (to = SERVICE, amount = 20n, name = "transfer", from = PAYER) =>
  Operation.invokeContractFunction({
    contract: TOKEN,
    function: name,
    args: [new Address(from).toScVal(), new Address(to).toScVal(), nativeToScVal(amount, { type: "i128" })],
  });

export function build(operation: ReturnType<typeof transfer>) {
  const tx = new TransactionBuilder(new Account(FACILITATOR.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(operation)
    .setTimeout(0)
    .build();
  tx.sign(FACILITATOR);
  return tx;
}

export function record(n: number, envelope = build(transfer()).toXDR(), extra: Partial<HorizonTransaction> = {}): HorizonTransaction {
  return {
    hash: n.toString(16).padStart(64, "0"),
    ledger: 1000 + n,
    created_at: "2026-12-27T00:00:00Z",
    paging_token: String(n),
    fee_account: FACILITATOR.publicKey(),
    successful: true,
    envelope_xdr: envelope,
    ...extra,
  };
}

/** Serves pages after a cursor, and can fail on a given request. */
export class FakeHorizon implements Horizon {
  records: HorizonTransaction[] = [];
  failOnRequest = 0;
  requests = 0;
  cursors: (string | null)[] = [];

  async accountTransactions(_account: string, cursor: string | null) {
    this.cursors.push(cursor);
    if (++this.requests === this.failOnRequest) throw new Error("Horizon: HTTP 503");
    return this.records.filter((r) => Number(r.paging_token) > Number(cursor ?? 0)).slice(0, PAGE_SIZE);
  }
}
