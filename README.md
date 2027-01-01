# Agent Payments Explorer

See what AI agents pay for on Stellar. One place to look up x402 payments, MPP Router payments and MPP payment channels, where every payment links to its transaction.

[**Open the explorer**](https://emanuelbenavile.github.io/agent-payments-explorer/) | [**Read the docs**](https://emanuelbenavile.github.io/agent-payments-explorer/docs.html)

![Agent Payments Explorer](web/brand/cover.jpg)

**The problem.** On chain, an agent payment looks like any other token transfer, so nobody can tell how much agents really use Stellar. Payment channels are harder still: each one is its own contract, no registry lists them, and the public RPC forgets their events after about 7 days.

**Who it is for.**

- **Services that charge agents:** who paid, how much and when.
- **Teams that fund channels:** what each channel paid out, and whether money was left behind in a closed one.
- **Anyone measuring adoption:** counts per token that can be checked one by one, with accounts that pay themselves left out.

**Why it exists.** It started at the Stellar summit in São Paulo, which had an x402 bounty. The feedback there was that Stellar needed a way to see these payments, and that x402scan could be adapted for it. That became StellarScan (see [prior work](#prior-work)). This explorer is the next step, written from scratch. The question also comes up in the #x402 channel of Stellar's public developer Discord: in June 2026 the operator of a paid service [asked](https://discord.com/channels/897514728459468821/1478431039679627305/1513195926158704710) whether a Dune-style dashboard of x402 and MPP events exists for Stellar, and in August [whether services can be registered or indexed](https://discord.com/channels/897514728459468821/1478431039679627305/1542842791229522001). Now they can: see [list your service](#list-your-service).

## How to run

Needs Node 24 or newer. No keys or accounts.

```sh
npm install && npm start
```

Open http://localhost:4020. The first read takes one or two minutes. After that the indexer reads again every 30 seconds: reload the page to see new payments.

## What it shows

On January 1, 2027, on mainnet:

- **3,398 x402 payments** from 272 payers to 55 recipients since March 6, 2026: 25.27 USDC, 80.42 XLM and 1.10 USDT0. 77 payers came back at least once.
- **1,658 more x402 payments went from an account to itself.** They are listed and labeled, but never counted in the totals.
- **1,751 payments through the ROZO MPP Router** from 25 payers: 43.94 USDC.
- **159 payment channels** opened since December 20, 2026. Two closed ones still held 0.5499568 USDC that their funders can take back.
- **4 accounts that settle payments and that nobody has named.** See [finding unknown facilitators](#finding-unknown-facilitators).

On testnet: 3,814 x402 payments and 6,103 channels since December 21, 2026.

Look up any account, channel, transaction or known name, such as `rozo`, to get its own page. A fresh install finds the same mainnet payments, but only the channels active in the last 7 days. That is why the indexer has to keep running.

Check it yourself:

| What | On chain |
|---|---|
| An x402 payment, 0.002 USDC | [`9219ba86…`](https://stellar.expert/explorer/public/tx/9219ba862697e6fa511ca9bb1cbc0e4e2bf7945da0ba02ed2a7ff8a307a87bac) |
| A payment through the MPP Router, 0.002 USDC | [`ac8efbd4…`](https://stellar.expert/explorer/public/tx/ac8efbd4d541c4d424c0298ec070264751d24f96f9b7181a5218b6c2984490bb) |
| A closed channel with 0.4999568 USDC left | [`CB5K7QXE…`](https://stellar.expert/explorer/public/contract/CB5K7QXEO5AO5MATZRHQ72WUF2YJTD7WOZSBZEREG24XLHYHRZRMS7QP) |

Agents can read the same data as JSON: see [`llms.txt`](web/llms.txt).

## How it works

```
Horizon ──> payments.ts ───┐
Horizon ──> discovery.ts ──┼──> store.ts (SQLite) ──> report.ts ──> site.ts ──> web/
RPC ──────> decode.ts ─────┘
```

- **Finding payments.** A payment does not say which protocol it belongs to. What identifies it is a known account: the facilitator that pays the network fee (x402), or the service that gets the money (MPP Router). Payer, recipient, token and amount are read from the signed transaction itself.
- **Finding channels.** Many builds of the [channel contract](https://github.com/stellar-experimental/one-way-channel) are deployed, so there is no single wasm hash to look for. Channels are recognized by their `open` event, and later events are matched by contract id.
- **Nothing lost or repeated.** Each page and its cursor are saved in one transaction. If the indexer is off for longer than the RPC remembers, the missing ledgers are recorded and shown.
- **Exact amounts.** Amounts are 128-bit integers from the chain to the screen. Totals are per token and never added across tokens.
- **Static site.** The dashboard is plain files with no framework and no backend, so any file host can serve it. A [scheduled workflow](.github/workflows/site.yml) updates the index, saves it in the `data` branch and publishes the site on GitHub Pages.

### Accounts covered

| Network | Found through | Counted as |
|---|---|---|
| Mainnet | OpenZeppelin, Rail402 and Vellar facilitators | x402 |
| Mainnet | ROZO MPP Router | MPP Router |
| Testnet | x402.org facilitator | x402 |

Each account is in [`sources.json`](sources.json) with a link to the public page that names it (OpenZeppelin's needs a free API key).

### List your service

On chain, an MPP charge is a plain transfer: nothing marks it as MPP. So the explorer needs to know which account gets paid. Any MPP service or x402 facilitator can be added without writing code:

1. See what would be counted: `npm run check -- G...` for a service, or add `--role "fee payer"` for a facilitator.
2. Add an entry to [`sources.json`](sources.json) and open a pull request, or fill in [this form](https://github.com/emanuelbenavile/agent-payments-explorer/issues/new?template=list-your-service.yml).

```json
{
  "id": "mpp-your-service",
  "protocol": "mpp",
  "name": "Your service",
  "account": "G...",
  "role": "recipient",
  "evidence": "https://your-service.example/openapi.json"
}
```

`evidence` must be a public page that shows the account. Use an account that only receives payments for the service, because every token transfer to it is counted. Once merged, the next update reads its whole history and gives it a page. If the account changes later, use a new `id`, so its history is read from the start.

### Finding unknown facilitators

There is no list of x402 facilitators on Stellar. The explorer looks for them from the other side: it takes the services that already receive x402 payments and checks who else pays the network fee when somebody pays them. An account that did it at least 10 times is shown as a lead.

A lead is not proof. It can be a private facilitator, or the service itself using a second account. Leads are never added to the totals.

## What the numbers do not say

- **Coverage is partial.** Only the accounts in the table above are counted. Payments through other facilitators are missing until someone names them.
- **MPP Router payments can be x402.** The router sells through both protocols to the same account, and the chain does not tell them apart. They are kept in their own group.
- **The chain does not show the HTTP request.** A transfer settled by an x402 facilitator is counted as an x402 payment. What was bought is not on chain.
- **Payments are not customers.** Some are tests, and one person can use many accounts. Leaving out accounts that pay themselves removes only the most obvious case.
- **A channel withdrawal is not one payment.** Payments inside a channel are signed off chain. One withdrawal can settle one or thousands.
- **Deposits are opening deposits.** `top_up` emits no channel event. When a channel paid out more than its opening deposit, the explorer reports the smallest top-up that explains it.
- **Events are not proof of the contract's code.** Any contract can emit the same events. The wasm hash of each channel is shown so that it can be checked.
- **Token symbols can be copied.** Only USDC from Circle and XLM appear by symbol alone. Any other token shows its contract.

## Commands

| Command | What it does |
|---|---|
| `npm start` | Read both networks, open the dashboard and keep it updated |
| `npm run index` | Read once and print a summary |
| `npm run watch` | Keep reading, without the dashboard |
| `npm run discover` | Look for unknown facilitators on mainnet |
| `npm run check -- G...` | Show what would be counted for an account, without saving it |
| `npm run stats` | Print the summary without using the network |
| `npm run site` | Write the dashboard as static files in `site/` |
| `npm test` | Run the tests, offline |
| `npm run typecheck` | Check the types |

Add `-- --network mainnet` or `-- --network testnet` to read only one network.

| Variable | Default |
|---|---|
| `PORT` | `4020` |
| `RPC_MAINNET` | `https://mainnet.sorobanrpc.com` |
| `RPC_TESTNET` | `https://soroban-testnet.stellar.org` |
| `HORIZON_MAINNET` | `https://horizon.stellar.org` |
| `HORIZON_TESTNET` | `https://horizon-testnet.stellar.org` |
| `DB_PATH` | `data/explorer.sqlite` |
| `SITE_PATH` | `site` |
| `WATCH_SECONDS` | `30` |

## Prior work

The author previously built [StellarScan](https://github.com/emanuelbenavile/x402scan), a fork of [x402scan](https://github.com/Merit-Systems/x402scan) by Merit Systems that adds x402 payments on Stellar. This repository was started for Stellar Hacks: Full Orbit in December 2026 and contains no code from it.

## License

Apache 2.0. The Inter font is under the [SIL Open Font License](web/fonts/OFL.txt).
