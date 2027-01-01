/** Minimal Horizon client: one account's successful transactions, oldest first. */

export interface HorizonTransaction {
  hash: string;
  ledger: number;
  created_at: string;
  paging_token: string;
  fee_account: string;
  successful: boolean;
  envelope_xdr: string;
}

export interface Horizon {
  accountTransactions(account: string, cursor: string | null): Promise<HorizonTransaction[]>;
}

export const PAGE_SIZE = 200; // the Horizon limit
const TIMEOUT_MS = 30_000;
const ATTEMPTS = 4;

export class HttpHorizon implements Horizon {
  readonly #url: string;

  constructor(url: string) {
    this.#url = url.replace(/\/+$/, "");
  }

  async accountTransactions(account: string, cursor: string | null): Promise<HorizonTransaction[]> {
    const query = new URLSearchParams({ order: "asc", limit: String(PAGE_SIZE), ...(cursor && { cursor }) });
    const url = `${this.#url}/accounts/${account}/transactions?${query}`;
    for (let attempt = 1; ; attempt++) {
      try {
        return await request(url);
      } catch (error) {
        if (error instanceof HorizonError || attempt === ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
      }
    }
  }
}

/** A request the server refused on purpose. Retrying will not help. */
export class HorizonError extends Error {}

async function request(url: string): Promise<HorizonTransaction[]> {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    const message = `Horizon: HTTP ${response.status}`;
    const retryable = response.status === 429 || response.status >= 500;
    throw retryable ? new Error(message) : new HorizonError(message);
  }
  const body = (await response.json()) as { _embedded?: { records?: HorizonTransaction[] } };
  if (!body._embedded?.records) throw new Error("Horizon: unexpected response");
  return body._embedded.records;
}
