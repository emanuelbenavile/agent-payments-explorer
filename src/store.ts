import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChannelEvent } from "./decode.ts";
import type { SponsoredTransfer } from "./discovery.ts";
import type { Instance } from "./instances.ts";
import type { Network } from "./networks.ts";
import type { Payment, PaymentSource, Protocol } from "./payments.ts";

// Amounts are i128 on chain, wider than a SQLite integer, so they are stored as
// text and added up in JavaScript with BigInt.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  network   TEXT NOT NULL,
  id        TEXT NOT NULL,
  contract  TEXT NOT NULL,
  kind      TEXT NOT NULL CHECK (kind IN ('open', 'withdraw', 'close', 'refund')),
  ledger    INTEGER NOT NULL,
  closed_at TEXT NOT NULL,
  tx_hash   TEXT NOT NULL,
  amount    TEXT,
  effective_at_ledger INTEGER,
  PRIMARY KEY (network, id)
) STRICT;
CREATE INDEX IF NOT EXISTS events_by_contract ON events (network, contract, id);

CREATE TABLE IF NOT EXISTS channels (
  network         TEXT NOT NULL,
  contract        TEXT NOT NULL,
  funder          TEXT NOT NULL,
  recipient       TEXT NOT NULL,
  token           TEXT NOT NULL,
  commitment_key  TEXT NOT NULL,
  refund_waiting_period INTEGER NOT NULL,
  opened_ledger   INTEGER NOT NULL,
  PRIMARY KEY (network, contract)
) STRICT;

CREATE TABLE IF NOT EXISTS instances (
  network   TEXT NOT NULL,
  contract  TEXT NOT NULL,
  wasm_hash TEXT,
  symbol    TEXT,
  name      TEXT,
  decimals  INTEGER,
  PRIMARY KEY (network, contract)
) STRICT;

CREATE TABLE IF NOT EXISTS progress (
  network       TEXT PRIMARY KEY,
  cursor        TEXT NOT NULL,
  first_ledger  INTEGER NOT NULL,
  latest_ledger INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS payments (
  network   TEXT NOT NULL,
  tx_hash   TEXT NOT NULL,
  source    TEXT NOT NULL,
  protocol  TEXT NOT NULL CHECK (protocol IN ('x402', 'mpp')),
  ledger    INTEGER NOT NULL,
  closed_at TEXT NOT NULL,
  payer     TEXT NOT NULL,
  recipient TEXT NOT NULL,
  token     TEXT NOT NULL,
  amount    TEXT NOT NULL,
  PRIMARY KEY (network, tx_hash)
) STRICT;

CREATE TABLE IF NOT EXISTS payment_cursors (
  network TEXT NOT NULL,
  source  TEXT NOT NULL,
  cursor  TEXT NOT NULL,
  PRIMARY KEY (network, source)
) STRICT;

CREATE TABLE IF NOT EXISTS sponsored_transfers (
  network   TEXT NOT NULL,
  tx_hash   TEXT NOT NULL,
  sponsor   TEXT NOT NULL,
  payer     TEXT NOT NULL,
  recipient TEXT NOT NULL,
  closed_at TEXT NOT NULL,
  PRIMARY KEY (network, tx_hash)
) STRICT;

CREATE TABLE IF NOT EXISTS completed_reads (
  network TEXT PRIMARY KEY,
  at      TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS gaps (
  network     TEXT NOT NULL,
  from_ledger INTEGER NOT NULL,
  to_ledger   INTEGER NOT NULL,
  PRIMARY KEY (network, from_ledger)
) STRICT;
`;

export interface Progress {
  cursor: string;
  firstLedger: number;
  latestLedger: number;
}

export interface Gap {
  fromLedger: number;
  toLedger: number;
}

export interface ChannelRow {
  contract: string;
  funder: string;
  recipient: string;
  token: string;
  refundWaitingPeriod: number;
  openedLedger: number;
  wasmHash: string | null;
  symbol: string | null;
  tokenName: string | null;
  decimals: number | null;
}

export interface EventRow {
  id: string;
  contract: string;
  kind: ChannelEvent["kind"];
  ledger: number;
  closedAt: string;
  txHash: string;
  amount: string | null;
  effectiveAtLedger: number | null;
}

export interface PaymentRow {
  txHash: string;
  source: string;
  protocol: Protocol;
  ledger: number;
  closedAt: string;
  payer: string;
  recipient: string;
  token: string;
  amount: string;
  symbol: string | null;
  tokenName: string | null;
  decimals: number | null;
}

export class Store {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.#db.exec(SCHEMA);
  }

  close(): void {
    this.#db.close();
  }

  /** When channels and payments were last both read to the end. */
  lastCompletedRead(network: Network): string | null {
    const row = this.#db.prepare(`SELECT at FROM completed_reads WHERE network = ?`).get(network);
    return (row as { at: string } | undefined)?.at ?? null;
  }

  saveCompletedRead(network: Network, at: string): void {
    this.#db.prepare(`INSERT OR REPLACE INTO completed_reads VALUES (?, ?)`).run(network, at);
  }

  progress(network: Network): Progress | null {
    const row = this.#db
      .prepare(
        `SELECT cursor, first_ledger AS firstLedger, latest_ledger AS latestLedger
         FROM progress WHERE network = ?`,
      )
      .get(network);
    return (row as Progress | undefined) ?? null;
  }

  /**
   * Saves one page and moves the cursor in the same transaction, so a crash
   * never skips events, and reading a page twice never counts it twice.
   */
  savePage(network: Network, events: ChannelEvent[], progress: Progress, gap?: Gap): void {
    const insertEvent = this.#db.prepare(`INSERT OR IGNORE INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insertChannel = this.#db.prepare(`INSERT OR IGNORE INTO channels VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);

    this.#db.exec("BEGIN IMMEDIATE");
    try {
      for (const e of events) {
        const amount = "amount" in e ? e.amount.toString() : null;
        const effectiveAt = e.kind === "close" ? e.effectiveAtLedger : null;
        insertEvent.run(network, e.id, e.contractId, e.kind, e.ledger, e.closedAt, e.txHash, amount, effectiveAt);
        if (e.kind === "open") {
          insertChannel.run(
            network, e.contractId, e.from, e.to, e.token, e.commitmentKey, e.refundWaitingPeriod, e.ledger,
          );
        }
      }
      if (gap) {
        this.#db.prepare(`INSERT OR IGNORE INTO gaps VALUES (?, ?, ?)`).run(network, gap.fromLedger, gap.toLedger);
      }
      this.#db
        .prepare(`INSERT OR REPLACE INTO progress VALUES (?, ?, ?, ?)`)
        .run(network, progress.cursor, progress.firstLedger, progress.latestLedger);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  paymentCursor(network: Network, source: string): string | null {
    const row = this.#db
      .prepare(`SELECT cursor FROM payment_cursors WHERE network = ? AND source = ?`)
      .get(network, source);
    return (row?.cursor as string | undefined) ?? null;
  }

  /** Same rule as `savePage`: the payments and the cursor are saved together. */
  savePayments(network: Network, source: PaymentSource, payments: Payment[], cursor: string): number {
    const insert = this.#db.prepare(`INSERT OR IGNORE INTO payments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    let saved = 0;
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      for (const p of payments) {
        const { changes } = insert.run(
          network, p.txHash, source.id, source.protocol, p.ledger, p.closedAt,
          p.payer, p.recipient, p.token, p.amount.toString(),
        );
        saved += Number(changes);
      }
      this.#db.prepare(`INSERT OR REPLACE INTO payment_cursors VALUES (?, ?, ?)`).run(network, source.id, cursor);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return saved;
  }

  /**
   * Deletes the payments of sources that are no longer listed. A payment is stored once, so a listed
   * source may have skipped one that a deleted source already had: all of them are read again.
   */
  keepSources(network: Network, ids: string[]): number {
    const listed = JSON.stringify(ids);
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const { changes } = this.#db
        .prepare(`DELETE FROM payments WHERE network = ? AND source NOT IN (SELECT value FROM json_each(?))`)
        .run(network, listed);
      // Discovery keeps its own cursors in the same table.
      this.#db
        .prepare(
          `DELETE FROM payment_cursors WHERE network = ? AND source NOT LIKE 'discover:%'
           AND (? > 0 OR source NOT IN (SELECT value FROM json_each(?)))`,
        )
        .run(network, changes, listed);
      this.#db.exec("COMMIT");
      return Number(changes);
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Same rule as `savePage`. The cursor belongs to the service that was read. */
  saveSponsored(network: Network, cursorId: string, transfers: SponsoredTransfer[], cursor: string): number {
    const insert = this.#db.prepare(`INSERT OR IGNORE INTO sponsored_transfers VALUES (?, ?, ?, ?, ?, ?)`);
    let saved = 0;
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      for (const t of transfers) {
        saved += Number(insert.run(network, t.txHash, t.sponsor, t.payer, t.recipient, t.closedAt).changes);
      }
      this.#db.prepare(`INSERT OR REPLACE INTO payment_cursors VALUES (?, ?, ?)`).run(network, cursorId, cursor);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return saved;
  }

  /** Newest first. */
  sponsored(network: Network): SponsoredTransfer[] {
    return this.#db
      .prepare(
        `SELECT tx_hash AS txHash, sponsor, payer, recipient, closed_at AS closedAt
         FROM sponsored_transfers WHERE network = ? ORDER BY closed_at DESC, tx_hash`,
      )
      .all(network) as unknown as SponsoredTransfer[];
  }

  payments(network: Network): PaymentRow[] {
    return this.#db
      .prepare(
        `SELECT p.tx_hash AS txHash, p.source, p.protocol, p.ledger, p.closed_at AS closedAt,
                p.payer, p.recipient, p.token, p.amount,
                t.symbol, t.name AS tokenName, t.decimals
         FROM payments p
         LEFT JOIN instances t ON t.network = p.network AND t.contract = p.token
         WHERE p.network = ? ORDER BY p.ledger DESC, p.tx_hash`,
      )
      .all(network) as unknown as PaymentRow[];
  }

  /** Channel and token contracts whose instance entry has not been read yet. */
  contractsWithoutInstance(network: Network): string[] {
    const rows = this.#db
      .prepare(
        `SELECT contract FROM channels WHERE network = :network
         UNION SELECT token FROM channels WHERE network = :network
         UNION SELECT token FROM payments WHERE network = :network
         EXCEPT SELECT contract FROM instances WHERE network = :network`,
      )
      .all({ network });
    return rows.map((row) => row.contract as string);
  }

  saveInstances(network: Network, instances: Instance[]): void {
    const insert = this.#db.prepare(`INSERT OR REPLACE INTO instances VALUES (?, ?, ?, ?, ?, ?)`);
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      for (const i of instances) insert.run(network, i.contractId, i.wasmHash, i.symbol, i.name, i.decimals);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  channels(network: Network): ChannelRow[] {
    return this.#db
      .prepare(
        `SELECT c.contract, c.funder, c.recipient, c.token,
                c.refund_waiting_period AS refundWaitingPeriod, c.opened_ledger AS openedLedger,
                own.wasm_hash AS wasmHash,
                tok.symbol, tok.name AS tokenName, tok.decimals
         FROM channels c
         LEFT JOIN instances own ON own.network = c.network AND own.contract = c.contract
         LEFT JOIN instances tok ON tok.network = c.network AND tok.contract = c.token
         WHERE c.network = ? ORDER BY c.opened_ledger DESC, c.contract`,
      )
      .all(network) as unknown as ChannelRow[];
  }

  events(network: Network): EventRow[] {
    return this.#db
      .prepare(
        `SELECT id, contract, kind, ledger, closed_at AS closedAt, tx_hash AS txHash,
                amount, effective_at_ledger AS effectiveAtLedger
         FROM events WHERE network = ? ORDER BY id`,
      )
      .all(network) as unknown as EventRow[];
  }

  gaps(network: Network): Gap[] {
    return this.#db
      .prepare(
        `SELECT from_ledger AS fromLedger, to_ledger AS toLedger
         FROM gaps WHERE network = ? ORDER BY from_ledger`,
      )
      .all(network) as unknown as Gap[];
  }
}
