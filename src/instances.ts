import { Contract, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { Rpc } from "./rpc.ts";

/** What a contract's instance entry says about it. */
export interface Instance {
  contractId: string;
  /** Null for the built-in Stellar Asset Contract, which has no wasm. */
  wasmHash: string | null;
  /** Token metadata. Null when the contract does not publish it the usual way. */
  symbol: string | null;
  /** For classic assets this is `CODE:ISSUER`. Symbols alone can be copied. */
  name: string | null;
  decimals: number | null;
}

const BATCH = 200; // the RPC limit per getLedgerEntries call

/** Contracts whose entry is archived or missing are left out of the result. */
export async function fetchInstances(rpc: Rpc, contractIds: string[]): Promise<Instance[]> {
  const found: Instance[] = [];
  for (let i = 0; i < contractIds.length; i += BATCH) {
    const idByKey = new Map(
      contractIds
        .slice(i, i + BATCH)
        .map((id) => [new Contract(id).getFootprint().toXDR("base64"), id] as const),
    );
    for (const entry of await rpc.getLedgerEntries([...idByKey.keys()])) {
      const contractId = idByKey.get(entry.key);
      const instance = contractId ? parseInstance(contractId, entry.xdr) : null;
      if (instance) found.push(instance);
    }
  }
  return found;
}

function parseInstance(contractId: string, entryXdr: string): Instance | null {
  const data = xdr.LedgerEntryData.fromXDR(entryXdr, "base64");
  if (data.type !== "contractData" || data.contractData.val.type !== "scvContractInstance") return null;
  const { executable, storage } = data.contractData.val.instance;

  const metadata = storage?.find(({ key }) => key.type === "scvSymbol" && scValToNative(key) === "METADATA");
  const fields = metadata ? (scValToNative(metadata.val) as Record<string, unknown>) : {};

  return {
    contractId,
    wasmHash:
      executable.type === "contractExecutableWasm" ? Buffer.from(executable.wasmHash.value).toString("hex") : null,
    name: typeof fields.name === "string" ? fields.name : null,
    symbol: typeof fields.symbol === "string" ? fields.symbol : null,
    decimals: typeof fields.decimal === "number" ? fields.decimal : null,
  };
}
