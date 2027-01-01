import { StrKey } from "@stellar/stellar-sdk";
import { NETWORKS, type Network } from "./networks.ts";
import type { PaymentSource } from "./payments.ts";

/** Checks the public list, so a mistake in one entry stops the build instead of changing the totals. */
export function readSources(listed: Record<Network, readonly unknown[]>): Record<Network, readonly PaymentSource[]> {
  const ids = new Set<string>();
  const read = (network: Network): PaymentSource[] => {
    const accounts = new Set<string>();
    return listed[network].map((entry, i) => {
      const source = readSource(entry, `${network} source ${i + 1}`);
      if (ids.has(source.id)) throw new Error(`${source.id}: this id is already listed`);
      if (accounts.has(source.account)) throw new Error(`${source.id}: this account is already listed on ${network}`);
      ids.add(source.id);
      accounts.add(source.account);
      return source;
    });
  };
  const [mainnet, testnet] = NETWORKS.map(read);
  return { mainnet: mainnet!, testnet: testnet! };
}

function readSource(entry: unknown, where: string): PaymentSource {
  const { id, protocol, name, account, role, evidence } = (entry ?? {}) as Record<string, unknown>;
  const fail = (problem: string): never => {
    throw new Error(`${typeof id === "string" ? id : where}: ${problem}`);
  };
  if (typeof id !== "string" || !/^[a-z0-9-]+$/.test(id)) return fail("id must use lowercase letters, numbers and hyphens");
  if (protocol !== "x402" && protocol !== "mpp") return fail('protocol must be "x402" or "mpp"');
  if (typeof name !== "string" || name.trim() === "") return fail("name is missing");
  if (typeof account !== "string" || !StrKey.isValidEd25519PublicKey(account)) return fail("account must be a G... address");
  if (role !== "fee payer" && role !== "recipient") return fail('role must be "fee payer" or "recipient"');
  if (protocol === "mpp" && role !== "recipient") return fail('an mpp source must have the role "recipient"');
  if (typeof evidence !== "string" || !/^https:\/\//.test(evidence) || !URL.canParse(evidence)) return fail("evidence must be an https link");
  return { id, protocol, name, account, role, evidence };
}
