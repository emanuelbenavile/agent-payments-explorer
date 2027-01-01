export type Network = "mainnet" | "testnet";

export const NETWORKS: readonly Network[] = ["mainnet", "testnet"];

const DEFAULT_RPC: Record<Network, string> = {
  mainnet: "https://mainnet.sorobanrpc.com",
  testnet: "https://soroban-testnet.stellar.org",
};

export function rpcUrl(network: Network): string {
  return process.env[`RPC_${network.toUpperCase()}`] ?? DEFAULT_RPC[network];
}

const DEFAULT_HORIZON: Record<Network, string> = {
  mainnet: "https://horizon.stellar.org",
  testnet: "https://horizon-testnet.stellar.org",
};

export function horizonUrl(network: Network): string {
  return process.env[`HORIZON_${network.toUpperCase()}`] ?? DEFAULT_HORIZON[network];
}
