import { CHANNEL_TOPICS, decodeChannelEvent } from "./decode.ts";
import { fetchInstances } from "./instances.ts";
import type { Network } from "./networks.ts";
import type { Rpc } from "./rpc.ts";
import type { Gap, Store } from "./store.ts";

export interface SyncResult {
  saved: number;
  ledger: number;
  gap: Gap | null;
}

// The oldest ledgers can expire between getHealth and getEvents.
const START_MARGIN = 50;

/**
 * Reads every channel event from the saved cursor up to the latest ledger.
 * The RPC only keeps about 7 days of events. If the indexer was off for longer,
 * the ledgers it missed are stored as a gap instead of being hidden.
 */
export async function sync(network: Network, rpc: Rpc, store: Store): Promise<SyncResult> {
  const health = await rpc.getHealth();
  const saved = store.progress(network);
  const oldest = health.oldestLedger + START_MARGIN;

  if (saved && ledgerOf(saved.cursor) > health.latestLedger + START_MARGIN) {
    throw new Error(
      `${network}: the saved position (ledger ${ledgerOf(saved.cursor)}) is ahead of the network ` +
        `(${health.latestLedger}). Testnet was probably reset: use a new database file.`,
    );
  }

  const expired = saved !== null && ledgerOf(saved.cursor) < health.oldestLedger;
  let gap: Gap | null = expired ? { fromLedger: ledgerOf(saved.cursor), toLedger: oldest - 1 } : null;
  const firstGap = gap;
  let cursor = saved && !expired ? saved.cursor : undefined;
  const firstLedger = saved?.firstLedger ?? oldest;
  let count = 0;

  for (;;) {
    const page = await rpc.getEvents({
      filters: [{ type: "contract", topics: CHANNEL_TOPICS }],
      ...(cursor ? { cursor } : { startLedger: oldest }),
    });
    const events = page.events.map(decodeChannelEvent).filter((e) => e !== null);
    const next = page.cursor || cursor;
    if (!next) throw new Error(`${network}: the RPC returned no cursor`);

    store.savePage(network, events, { cursor: next, firstLedger, latestLedger: page.latestLedger }, gap ?? undefined);
    gap = null;
    count += events.length;

    // Empty pages are normal: the RPC scans a limited ledger range per call.
    const caughtUp = page.events.length === 0 && ledgerOf(next) >= page.latestLedger;
    if (caughtUp || next === cursor) break;
    cursor = next;
  }

  await syncInstances(network, rpc, store);

  return { saved: count, ledger: store.progress(network)!.latestLedger, gap: firstGap };
}

/** Reads the token metadata and wasm hash of every contract seen for the first time. */
export async function syncInstances(network: Network, rpc: Rpc, store: Store): Promise<void> {
  const missing = store.contractsWithoutInstance(network);
  if (missing.length > 0) store.saveInstances(network, await fetchInstances(rpc, missing));
}

/** Event cursors start with a TOID, whose upper 32 bits are the ledger number. */
export function ledgerOf(cursor: string): number {
  return Number(BigInt(cursor.split("-")[0]!) >> 32n);
}
