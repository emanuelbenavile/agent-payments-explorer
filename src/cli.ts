import { parseArgs } from "node:util";
import { formatAmount, summarize } from "./channels.ts";
import { discoverSettlers, unidentifiedSettlers } from "./discovery.ts";
import { HttpHorizon } from "./horizon.ts";
import { sync, syncInstances } from "./indexer.ts";
import { horizonUrl, NETWORKS, rpcUrl, type Network } from "./networks.ts";
import { PAYMENT_SOURCES, syncPayments } from "./payments.ts";
import { buildReport } from "./report.ts";
import { HttpRpc } from "./rpc.ts";
import { buildSite, serveSite } from "./site.ts";
import { readSources } from "./sources.ts";
import { Store } from "./store.ts";

const USAGE = `Usage: node src/cli.ts <start|index|watch|discover|check|stats|site> [--network mainnet|testnet]

  start     read the network, open the dashboard on PORT (default 4020) and keep it updated
  index     read new payments and channel events once and exit
  watch     keep reading every WATCH_SECONDS (default 30)
  discover  look for accounts that settle payments and are not known yet (mainnet)
  check     show what would be counted for an account before listing it:
            check G... [--role recipient|"fee payer"] [--network testnet]
  stats     print what has been indexed
  site      write the dashboard as static files in SITE_PATH (default site)`;

/** It asks Horizon about every service, so it runs far less often than the rest. */
const DISCOVERY_EVERY_MS = 60 * 60_000;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { network: { type: "string" }, role: { type: "string", default: "recipient" } },
});
const command = positionals[0] ?? "";
const networks = NETWORKS.filter((n) => !values.network || n === values.network);
const watchSeconds = Number(process.env.WATCH_SECONDS ?? 30);
const sitePath = process.env.SITE_PATH ?? "site";
const port = Number(process.env.PORT ?? 4020);

if (!["start", "index", "watch", "discover", "check", "stats", "site"].includes(command) || networks.length === 0 || !(watchSeconds > 0)) {
  console.error(USAGE);
  process.exit(1);
}

// A check must leave nothing behind, so it gets a database of its own.
const store = new Store(command === "check" ? ":memory:" : process.env.DB_PATH ?? "data/explorer.sqlite");

if (command === "stats") {
  networks.forEach(printStats);
} else if (command === "site") {
  buildSite(store, sitePath);
  console.log(`Site written to ${sitePath}/`);
} else if (command === "index") {
  if (!(await syncAll())) process.exitCode = 1;
  networks.forEach(printStats);
} else if (command === "check") {
  await check(positionals[1] ?? "", values.role);
} else if (command === "discover") {
  await discover();
} else {
  let running = true;
  let nextDiscovery = 0;
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      running = false;
      stop.abort();
    });
  }
  const server = command === "start" ? await openDashboard() : null;
  stop.signal.addEventListener("abort", () => server?.close());
  while (running) {
    await syncAll();
    if (server) buildSite(store, sitePath);
    if (running && Date.now() >= nextDiscovery) {
      await discover(stop.signal).catch((error) => console.error(`discovery: ${String(error)}`));
      nextDiscovery = Date.now() + DISCOVERY_EVERY_MS;
      if (server) buildSite(store, sitePath);
    }
    if (running) await sleep(watchSeconds * 1000, stop.signal);
  }
}
store.close();

/** The first read comes before the page, so it never opens empty. */
async function openDashboard() {
  console.log("Reading the network. The first time takes a minute or two.");
  await syncAll();
  buildSite(store, sitePath);
  const server = await serveSite(sitePath, port);
  console.log(`\nDashboard: http://localhost:${port}\nPress Ctrl+C to stop.\n`);
  return server;
}

/** Reads one account the way the indexer would, without saving it. */
async function check(account: string, role: string): Promise<void> {
  const network: Network = values.network === "testnet" ? "testnet" : "mainnet";
  const entry = { id: "check", protocol: role === "recipient" ? "mpp" : "x402", name: "Check", account, role, evidence: "https://example.com" };
  const source = readSources({ mainnet: [], testnet: [], [network]: [entry] })[network][0]!;
  await syncPayments(network, source, new HttpHorizon(horizonUrl(network)), store);
  // The site counts an account paying itself apart.
  const payments = store.payments(network).filter((p) => p.payer !== p.recipient);
  const payers = new Set(payments.map((p) => p.payer));
  console.log(`${network}: ${payments.length} payments from ${payers.size} accounts would be counted for ${account}`);
}

/** Mainnet only: testnet has thousands of throwaway services. */
async function discover(signal?: AbortSignal): Promise<void> {
  if (!networks.includes("mainnet")) return console.log("Discovery only runs on mainnet.");
  const saved = await discoverSettlers("mainnet", new HttpHorizon(horizonUrl("mainnet")), store, signal);
  const found = unidentifiedSettlers(store, "mainnet");
  console.log(`${new Date().toISOString()} mainnet: ${saved} new sponsored transfers, ${found.length} unidentified settlers`);
  for (const s of found) {
    console.log(`  ${s.account} ${s.payments} payments, ${s.payers} payers, ${s.services.length} services`);
  }
}

/** One network failing must not stop the other. */
async function syncAll(): Promise<boolean> {
  const results = await Promise.allSettled(
    networks.map(async (network) => {
      const rpc = new HttpRpc(rpcUrl(network));
      const { saved, ledger, gap } = await sync(network, rpc, store);
      console.log(`${new Date().toISOString()} ${network}: ${saved} new channel events, at ledger ${ledger}`);
      if (gap) console.warn(`${network}: missed ledgers ${gap.fromLedger} to ${gap.toLedger}`);

      const horizon = new HttpHorizon(horizonUrl(network));
      // Testnet has tens of thousands of test payments, so they start where channels do.
      const fromLedger = network === "testnet" ? store.progress(network)?.firstLedger : undefined;
      const removed = store.keepSources(network, PAYMENT_SOURCES[network].map((source) => source.id));
      if (removed) console.log(`${network}: removed ${removed} payments from sources no longer listed`);
      for (const source of PAYMENT_SOURCES[network]) {
        const payments = await syncPayments(network, source, horizon, store, fromLedger);
        console.log(`${new Date().toISOString()} ${network}: ${payments} new payments from ${source.name}`);
      }
      await syncInstances(network, rpc, store);
      store.saveCompletedRead(network, new Date().toISOString());
    }),
  );
  for (const [i, result] of results.entries()) {
    if (result.status === "rejected") console.error(`${networks[i]}: ${String(result.reason)}`);
  }
  return results.every((result) => result.status === "fulfilled");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

function printStats(network: Network): void {
  const s = summarize(store, network);
  if (!s) return console.log(`\n${network}: nothing indexed yet`);
  const { open, closing, closed, refunded } = s.byStatus;
  console.log(`
${network}, ledgers ${s.firstLedger} to ${s.latestLedger}
  channels     ${s.channels} (${open} open, ${closing} closing, ${closed} closed, ${refunded} refunded)
  parties      ${s.funders} funders, ${s.recipients} recipients
  withdrawals  ${s.withdrawals}
  wasm builds  ${s.wasmHashes}
  unmatched    ${s.unmatchedEvents} events from channels opened before this range`);
  for (const gap of s.gaps) console.log(`  gap          ledgers ${gap.fromLedger} to ${gap.toLedger}`);
  for (const t of s.tokens.slice(0, 5)) {
    const amount = (units: bigint) => formatAmount(units, t.decimals);
    // Anyone can issue a token called USDC, so the contract id is always shown.
    const label = `${t.symbol ?? "unknown"} (${t.token.slice(0, 4)}…${t.token.slice(-4)})`;
    console.log(
      `  ${label.padEnd(20)} ${t.channels} channels, deposited ${amount(t.deposited)}, ` +
        `withdrawn ${amount(t.withdrawn)}, refunded ${amount(t.refunded)}`,
    );
  }
  if (s.tokens.length > 5) console.log(`  and ${s.tokens.length - 5} more tokens`);

  const { summary } = buildReport(store, network)!;
  for (const [protocol, p] of Object.entries(summary.payments)) {
    if (p.count + p.selfPayments === 0) continue;
    console.log(`  ${protocol}`.padEnd(15) + `${p.count} payments from ${p.payers} payers to ${p.recipients} recipients, and ${p.selfPayments} from an account to itself`);
    for (const v of p.volume) {
      console.log(`    ${v.amount} ${summary.tokens[v.token]!.symbol} (${v.token.slice(0, 4)}…${v.token.slice(-4)}) in ${v.count}`);
    }
  }
}
