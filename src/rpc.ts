/** Minimal Stellar RPC client: only the three methods the indexer needs. */

export interface Health {
  latestLedger: number;
  oldestLedger: number;
}

export interface RawEvent {
  id: string;
  ledger: number;
  ledgerClosedAt: string;
  contractId: string;
  txHash: string;
  topic: string[];
  value: string;
}

export interface EventsPage {
  events: RawEvent[];
  cursor: string;
  latestLedger: number;
}

export interface EventsRequest {
  filters: { type: "contract"; topics: string[][] }[];
  startLedger?: number;
  cursor?: string;
}

export interface LedgerEntry {
  key: string;
  xdr: string;
}

export interface Rpc {
  getHealth(): Promise<Health>;
  getEvents(request: EventsRequest): Promise<EventsPage>;
  getLedgerEntries(keys: string[]): Promise<LedgerEntry[]>;
}

const PAGE_SIZE = 1000;
const TIMEOUT_MS = 30_000;
const ATTEMPTS = 4;

/** An error the server answered with on purpose. Retrying will not help. */
export class RpcError extends Error {}

export class HttpRpc implements Rpc {
  readonly #url: string;

  constructor(url: string) {
    this.#url = url;
  }

  getHealth(): Promise<Health> {
    return this.#call("getHealth");
  }

  getEvents({ filters, startLedger, cursor }: EventsRequest): Promise<EventsPage> {
    // The RPC rejects requests that carry both a cursor and a start ledger.
    const position = cursor ? {} : { startLedger };
    const pagination = { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) };
    return this.#call("getEvents", { ...position, filters, pagination });
  }

  async getLedgerEntries(keys: string[]): Promise<LedgerEntry[]> {
    const result = await this.#call<{ entries: LedgerEntry[] | null }>("getLedgerEntries", { keys });
    return result.entries ?? [];
  }

  async #call<T>(method: string, params?: object): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#request<T>(method, params);
      } catch (error) {
        if (error instanceof RpcError || attempt === ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
      }
    }
  }

  async #request<T>(method: string, params?: object): Promise<T> {
    const response = await fetch(this.#url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
    const body = (await response.json()) as { result?: T; error?: { code: number; message: string } };
    if (body.error) throw new RpcError(`${method}: ${body.error.message} (${body.error.code})`);
    if (body.result === undefined) throw new Error(`${method}: empty response`);
    return body.result;
  }
}
