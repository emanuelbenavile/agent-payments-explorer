// Everything on screen comes from the JSON files next to this page. Token names
// are written by strangers, so text only enters the page through text nodes.

const PAGE = 12;
const DAY = 86_400_000;
const PROTOCOLS = { x402: "x402", mpp: "MPP service" };
const STATUS = { open: "Open", closing: "Closing", closed: "Closed", refunded: "Refunded" };
const main = document.getElementById("main");
const cache = new Map();

addEventListener("hashchange", render);
render();

async function render() {
  const [, networkName, view, id] = location.hash.split("/");
  const network = networkName === "testnet" ? "testnet" : "mainnet";
  for (const link of document.querySelectorAll("[data-network]")) {
    if (link.dataset.network === network) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }

  let data;
  try {
    data = await load(network);
  } catch {
    main.replaceChildren(el("p", { class: "loading" }, `The ${network} data could not be loaded. Reload the page to try again.`));
    return;
  }
  if (!location.hash.startsWith(`#/${network}`) && location.hash) return; // the visitor moved on while it loaded

  const { updatedAt, ledgers } = data.summary;
  document.getElementById("freshness").textContent =
    updatedAt ? `Read up to ledger ${count(ledgers.latest)}, ${dateTime(updatedAt)}.` : "The first read of this network has not finished.";

  if (view === "tx") main.replaceChildren(...transactionPage(data, id ?? ""));
  else if (view === "address") main.replaceChildren(...addressPage(data, id ?? ""));
  else main.replaceChildren(...homePage(data));
  if (view) {
    scrollTo(0, 0);
    main.focus({ preventScroll: true });
  }
}

/** Downloads a network once. Visiting testnet does not cost mainnet visitors anything. */
function load(network) {
  if (!cache.has(network)) {
    const files = ["summary", "payments", "channels"].map(async (name) => {
      const response = await fetch(`data/${network}/${name}.json`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return [name, await response.json()];
    });
    const data = Promise.all(files).then((entries) => ({ network, ...Object.fromEntries(entries) }));
    data.catch(() => cache.delete(network));
    cache.set(network, data);
  }
  return cache.get(network);
}

// Pages

function homePage(data) {
  const { summary, payments, channels } = data;
  const between = payments.filter((p) => !p.selfPayment);
  const shown = Object.keys(PROTOCOLS).filter((key) => summary.payments[key].count > 0);
  const findings = [
    summary.reclaimable.length > 0 && reclaimPanel(data),
    summary.unidentified.length > 0 && unidentifiedPanel(data),
  ].filter(Boolean);

  return [
    el("section", { class: "intro" },
      el("div", {},
        el("h1", {}, `Agent payments on Stellar${data.network === "testnet" ? " testnet" : ""}`),
        el("p", { class: "lead" }, `Every x402 payment, MPP service payment and MPP channel found since ${date(between.at(-1)?.at)}, each linked to its transaction.`),
      ),
      searchBox(data),
    ),
    statsPanel(data, between, shown),
    el("section", { class: "panel split charts" },
      dailyChart("Payments per day", shown.map((key) => (
        { name: PROTOCOLS[key], color: `var(--${key})`, dates: between.filter((p) => p.protocol === key).map((p) => p.at) }
      )), summary.updatedAt, data.network === "mainnet" ? [30, 90, 365] : [14]),
      dailyChart("Channels opened per day", [
        { name: "MPP channel", color: "var(--mpp)", dates: channels.map((c) => c.openedAt) },
      ], summary.updatedAt, [14]),
    ),
    findings.length > 0 && el("section", { class: `pair${findings.length === 1 ? " one" : ""}` }, ...findings),
    listPanel(data),
    methodPanel(data),
  ].filter(Boolean);
}

function statsPanel(data, between, shown) {
  const { payments, channels } = data.summary;
  const perPayer = Map.groupBy(between, (p) => p.payer);
  const repeat = [...perPayer.values()].filter((rows) => rows.length > 1).length;
  const aside = Object.values(payments).reduce((sum, t) => sum + t.selfPayments, 0);
  const stat = (name, value, note, color) => el("div", { class: "stat" },
    el("p", { class: "name" }, color ? el("span", { class: "kind", style: `--c:var(--${color})` }, name) : name),
    el("p", { class: "value" }, count(value)),
    el("p", { class: "note" }, note));
  return el("section", { class: "section" },
    el("div", { class: "panel split stats" },
      ...shown.map((key) => stat(`${PROTOCOLS[key]} payments`, payments[key].count, sums(payments[key]), key)),
      stat("Payers", perPayer.size, `${count(repeat)} paid more than once`),
      shown.length < 2 && stat("Services paid", payments.x402.recipients, "Accounts that received a payment"),
      stat("MPP channels", channels.total, `${count(channels.byStatus.open)} open now`),
    ),
    aside > 0 && el("p", { class: "note" }, `${plural(aside, "more payment")} went from an account to itself and ${aside === 1 ? "is" : "are"} not counted here.`),
  );
}

/** Volume per token. Little-known tokens are only counted. */
function sums({ volume }) {
  const known = volume.filter((v) => TOKENS[v.token]).map((v) => `${round(v.amount)} ${TOKENS[v.token]}`);
  const other = volume.length - known.length;
  if (other) known.push(plural(other, "other token"));
  return new Intl.ListFormat("en").format(known);
}

function searchBox(data) {
  const input = el("input", {
    name: "q", type: "search", autocomplete: "off", spellcheck: "false",
    placeholder: "Account, channel, transaction or name", "aria-label": "Account, channel, transaction or name",
  });
  const message = el("p", { class: "message", role: "status" });
  const form = el("form", { class: "search", role: "search" }, input, el("button", {}, "Look up"));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const q = input.value.trim();
    if (/^[0-9a-f]{64}$/i.test(q)) location.hash = `#/${data.network}/tx/${q.toLowerCase()}`;
    else if (/^[GC][A-Z2-7]{55}$/i.test(q)) location.hash = `#/${data.network}/address/${q.toUpperCase()}`;
    else if (named(q)) location.hash = `#/${data.network}/address/${named(q)}`;
    else message.textContent = "Nothing has that name. Paste a full Stellar account (G…), a channel contract (C…) or a transaction hash.";
  });

  const named = (q) => q.length > 2 && data.summary.sources.find((s) => s.name.toLowerCase().includes(q.toLowerCase()))?.account;
  const example = data.payments.find((p) => !p.selfPayment)?.payer ?? data.channels[0]?.funder;
  return el("div", {}, form, message,
    example && el("p", { class: "note hint" },
      "See what a wallet paid, what a service earned, or what happened to a channel. ",
      el("a", { href: `#/${data.network}/address/${example}` }, "Try the latest payer"), ".",
    ));
}

function finding(title, note, items, draw) {
  return el("div", { class: "panel pad finding" },
    el("div", {}, el("h2", {}, title), el("p", { class: "note" }, note)),
    expandable(items, 4, (visible) => el("ol", {}, ...visible.map((item) => el("li", {}, ...draw(item))))),
  );
}

function reclaimPanel(data) {
  const { reclaimable } = data.summary;
  return finding(
    reclaimable.length === 1 ? "1 closed channel still holds money" : `${count(reclaimable.length)} closed channels still hold money`,
    "The waiting period is over, so whoever funded each channel can call refund and get this back.",
    reclaimable, (r) => [addressLink(data, r.channel), amount(data, r.amount, r.token)],
  );
}

function unidentifiedPanel(data) {
  const { unidentified } = data.summary;
  return finding(
    unidentified.length === 1 ? "1 unknown account settles payments" : `${count(unidentified.length)} unknown accounts settle payments`,
    "Each pays the network fee for a known x402 service. It could be a private facilitator or the service itself, so these are not in the totals.",
    unidentified, (u) => [addressLink(data, u.account), el("span", {}, plural(u.payments, "payment"), " ", el("span", { class: "token" }, `from ${plural(u.payers, "payer")}`))],
  );
}

function listPanel(data) {
  const tabs = {
    Payments: () => paymentTable(data, data.payments),
    Services: () => serviceTable(data),
    "Found through": () => sourceTable(data),
    Channels: () => channelTable(data, data.channels),
  };
  const body = el("div");
  const buttons = segments(Object.keys(tabs), (name) => body.replaceChildren(tabs[name]()));
  return el("section", { class: "section list" }, el("div", { class: "section-head" }, el("h2", {}, "Activity"), buttons), body);
}

function methodPanel({ network, summary }) {
  const gaps = summary.ledgers.gaps.map((g) => `${count(g.fromLedger)} to ${count(g.toLedger)}`);
  const items = [
    ["How payments are found", `An agent payment is a plain token transfer on chain. It counts as x402 when a known facilitator pays the network fee: ${new Intl.ListFormat("en").format(summary.sources.filter((s) => s.protocol === "x402").map((s) => s.name.replace(" facilitator", "")))}.${network === "mainnet" ? " The ROZO MPP Router sells over both protocols to one account, so it has its own group." : ""}`],
    ["Not every payment is a customer", "Some payments are tests, and one person can use many accounts. Payments from an account to itself stay in the list, marked, and out of every total."],
    ["A withdrawal is not one payment", "Payments inside a channel are signed off chain. One withdrawal can settle a single payment or thousands."],
    ["How far back it goes", `${network === "mainnet" ? "Payments go back to the first one. Channels" : "Payments and channels"} start at ledger ${count(summary.ledgers.channelsFrom)}, because the public network forgets contract events after about 7 days.${gaps.length ? ` Ledgers not read: ${gaps.join(", ")}.` : ""}`],
  ];
  return el("section", { class: "section" },
    el("h2", {}, "What is counted"),
    el("div", { class: "panel split method" }, ...items.map(([title, text]) => el("div", {}, el("h3", {}, title), el("p", {}, text)))),
  );
}

function transactionPage(data, hash) {
  const payment = data.payments.find((p) => p.tx === hash);
  const channel = payment ? null : data.channels.find((c) => c.events.some((e) => e.tx === hash));
  if (channel) return addressPage(data, channel.channel);
  if (!payment) return notFound(data, hash, "transaction");
  return [
    detailHead(data, `${payment.selfPayment ? "An account paid itself" : `${PROTOCOLS[payment.protocol]} payment of`} ${payment.amount} ${symbol(data, payment.token)}`, hash, "tx"),
    el("section", { class: "panel pad" }, facts(
      ["Paid by", addressLink(data, payment.payer)],
      ["Paid to", addressLink(data, payment.recipient)],
      ["Found through", addressLink(data, data.summary.sources.find((s) => s.id === payment.via)?.account ?? payment.recipient)],
      ["Settled", dateTime(payment.at)],
      ["Ledger", count(payment.ledger)],
      ["Token contract", outLink(data, "contract", payment.token, short(payment.token))],
    )),
  ];
}

function addressPage(data, id) {
  const channel = data.channels.find((c) => c.channel === id);
  if (channel) return channelPage(data, channel);

  const paid = data.payments.filter((p) => p.payer === id && !p.selfPayment);
  const earned = data.payments.filter((p) => p.recipient === id && !p.selfPayment);
  const toItself = data.payments.filter((p) => p.payer === id && p.selfPayment);
  const source = data.summary.sources.find((s) => s.account === id);
  const settled = source?.role === "fee payer" ? data.payments.filter((p) => p.via === source.id) : [];
  const unidentified = data.summary.unidentified.find((u) => u.account === id);
  const channels = data.channels.filter((c) => c.funder === id || c.recipient === id);
  if (paid.length + earned.length + toItself.length + settled.length + channels.length === 0 && !unidentified) return notFound(data, id, "address");

  const payments = data.payments.filter((p) => p.payer === id || p.recipient === id || settled.length > 0 && p.via === source.id);
  const parts = [
    settled.length && `settled ${plural(settled.length, "payment")}`,
    unidentified && `settled ${plural(unidentified.payments, "payment")} for known x402 services`,
    paid.length && `made ${plural(paid.length, "payment")}`,
    earned.length && `received ${plural(earned.length, "payment")}`,
    toItself.length && `paid itself ${count(toItself.length)} ${toItself.length === 1 ? "time" : "times"}`,
    channels.length && `takes part in ${plural(channels.length, "channel")}`,
  ].filter(Boolean);
  const title = `${source?.name ?? "This address"} ${new Intl.ListFormat("en").format(parts)}`;
  const totals = [
    source && ["Named by", el("a", { href: source.evidence, rel: "noopener" }, new URL(source.evidence).host)],
    settled.length && ["Payers it served", count(new Set(settled.filter((p) => !p.selfPayment).map((p) => p.payer)).size)],
    settled.length && ["Services it served", count(new Set(settled.filter((p) => !p.selfPayment).map((p) => p.recipient)).size)],
    unidentified && ["Who it is", "Not known. A lead, not proof of a facilitator"],
    unidentified && ["Payers", count(unidentified.payers)],
    unidentified && ["Services", el("span", {}, ...unidentified.services.flatMap((s, i) => (i ? [el("br"), addressLink(data, s)] : [addressLink(data, s)])))],
    unidentified && ["First seen", dateTime(unidentified.firstAt)],
    unidentified && ["Last seen", el("a", { href: `https://stellar.expert/explorer/public/tx/${unidentified.lastTx}`, rel: "noopener" }, dateTime(unidentified.lastAt))],
    paid.length && ["Paid", volume(data, paid)],
    paid.length && ["Services paid", count(new Set(paid.map((p) => p.recipient)).size)],
    earned.length && ["Received", volume(data, earned)],
    earned.length && ["Different payers", count(new Set(earned.map((p) => p.payer)).size)],
    payments.length && ["First payment", dateTime(payments.at(-1).at)],
    payments.length && ["Last payment", dateTime(payments[0].at)],
  ].filter(Boolean);

  return [
    detailHead(data, title, id, id.startsWith("C") ? "contract" : "account"),
    totals.length > 0 && el("section", { class: "panel pad" }, facts(...totals)),
    payments.length > 0 && el("section", { class: "section list" }, el("h2", {}, "Payments"), paymentTable(data, payments)),
    channels.length > 0 && el("section", { class: "section list" }, el("h2", {}, "Channels"), channelTable(data, channels)),
  ].filter(Boolean);
}

function channelPage(data, c) {
  const left = data.summary.reclaimable.find((r) => r.channel === c.channel);
  const title = {
    open: "This channel is open",
    closing: `This channel is closing. The funder can reclaim from ledger ${count(c.refundableAtLedger ?? 0)}`,
    closed: left ? `This channel is closed and still holds ${left.amount} ${symbol(data, c.token)}` : "This channel is closed",
    refunded: "This channel is closed and the rest went back to the funder",
  }[c.status];
  const verbs = { open: "Opened with", withdraw: "Recipient withdrew", close: "Close started", refund: "Funder got back" };
  return [
    detailHead(data, title, c.channel, "contract"),
    el("section", { class: "panel pad" }, facts(
      ["Funded by", addressLink(data, c.funder)],
      ["Paid to", addressLink(data, c.recipient)],
      ["Opening deposit", amount(data, c.openingDeposit, c.token)],
      ["Withdrawn by the recipient", amount(data, c.withdrawn, c.token)],
      ["Returned to the funder", amount(data, c.refunded, c.token)],
      c.minimumTopUp !== "0" && ["Added later, at least", amount(data, c.minimumTopUp, c.token)],
      ["Waiting period", `${count(c.refundWaitingPeriod)} ledgers`],
      ["Contract code", c.wasmHash ? `${c.wasmHash.slice(0, 12)}…` : "Archived"],
    )),
    el("section", { class: "section list" }, el("h2", {}, "History"),
      el("ol", { class: "panel pad steps" }, ...c.events.map((e) => el("li", {},
        el("span", { class: "what" }, verbs[e.kind], e.amount !== null && " ", e.amount !== null && amount(data, e.amount, c.token)),
        el("span", { class: "when" }, dateTime(e.at)),
        outLink(data, "tx", e.tx, "See transaction")))),
    ),
  ];
}

function notFound(data, id, what) {
  return [
    el("section", { class: "detail-head" },
      el("h1", {}, `Nothing indexed for this ${what}`),
      el("p", { class: "full" }, id),
      el("p", { class: "note" }, `It may be on the other network, or it may not be an x402 payment or an MPP channel. Searching ${data.network}.`),
      el("p", {}, outLink(data, what === "transaction" ? "tx" : id.startsWith("C") ? "contract" : "account", id, "Look for it on stellar.expert")),
    ),
    searchBox(data),
  ];
}

function detailHead(data, title, id, kind) {
  return el("section", { class: "detail-head" },
    el("p", {}, el("a", { href: `#/${data.network}` }, "All activity")),
    el("h1", {}, title),
    el("p", { class: "full" }, id),
    el("p", {}, outLink(data, kind, id, "Check it on stellar.expert")),
  );
}

// Tables

function paymentTable(data, rows) {
  return table(rows, ["Protocol", "Paid by", "Paid to", "When", "Amount"], (p) => [
    el("span", { class: "kind", style: `--c:var(--${p.protocol})` }, PROTOCOLS[p.protocol]),
    addressLink(data, p.payer),
    p.selfPayment ? el("span", { class: "state" }, "Itself") : addressLink(data, p.recipient),
    el("a", { class: "when-link", href: `#/${data.network}/tx/${p.tx}` }, dateTime(p.at)),
    amount(data, p.amount, p.token),
  ]);
}

function serviceTable(data) {
  const services = [...Map.groupBy(data.payments.filter((p) => !p.selfPayment), (p) => p.recipient)].sort(([, a], [, b]) => b.length - a.length);
  return table(services, ["Paid to", "Payments", "Payers", "Last paid", "Received"], ([id, rows]) => [
    addressLink(data, id),
    count(rows.length),
    count(new Set(rows.map((p) => p.payer)).size),
    date(rows[0].at),
    volume(data, rows),
  ]);
}

function sourceTable(data) {
  const rows = data.summary.sources.map((source) => {
    const payments = data.payments.filter((p) => p.via === source.id && !p.selfPayment);
    return { source, payments };
  }).sort((a, b) => b.payments.length - a.payments.length);
  return table(rows, ["Name", "Protocol", "Payers", "Last payment", "Payments"], ({ source, payments }) => [
    addressLink(data, source.account),
    el("span", { class: "kind", style: `--c:var(--${source.protocol})` }, source.protocol === "mpp" ? "MPP and x402" : "x402"),
    count(new Set(payments.map((p) => p.payer)).size),
    payments[0] ? date(payments[0].at) : "None yet",
    count(payments.length),
  ]);
}

function channelTable(data, rows) {
  return table(rows, ["Channel", "Status", "Funded by", "Opened", "Withdrawn", "Opening deposit"], (c) => [
    addressLink(data, c.channel),
    el("span", { class: `state ${c.status}` }, STATUS[c.status]),
    addressLink(data, c.funder),
    dateTime(c.openedAt),
    c.withdrawn,
    amount(data, c.openingDeposit, c.token),
  ]);
}

function table(rows, headings, cells) {
  const last = headings.length - 1;
  return expandable(rows, PAGE, (visible) => el("div", { class: "panel rows" }, el("table", {},
    el("thead", {}, el("tr", {}, ...headings.map((h, i) => el("th", { scope: "col", class: i === last ? "num" : "" }, h)))),
    el("tbody", {}, ...visible.map((row) => el("tr", {}, ...cells(row).map((cell, i) =>
      el("td", { class: i === last ? "num" : "", "data-label": headings[i] }, cell))))),
  )));
}

/** Shows the first rows and a button that adds more, so long lists stay light. */
function expandable(items, size, draw) {
  const box = el("div", { class: "list" });
  let shown = size;
  const update = () => {
    const more = el("button", { class: "more", type: "button" }, `Show more (${count(items.length - shown)} left)`);
    more.addEventListener("click", () => {
      shown += Math.max(size * 2, 20);
      update();
    });
    box.replaceChildren(draw(items.slice(0, shown)), ...(items.length > shown ? [more] : []));
  };
  update();
  return box;
}

// Chart

function dailyChart(title, series, updatedAt, ranges) {
  const holder = el("div");
  const legend = el("p", { class: "legend" }, ...(series.length > 1 ? series.map((s) => el("span", { style: `--c:${s.color}` }, s.name)) : []));
  const names = ranges.map((days) => (days === 365 ? "1 year" : `${days} days`));
  const draw = (name) => holder.replaceChildren(bars(title, series, updatedAt, ranges[names.indexOf(name)]));
  const picker = ranges.length > 1 ? segments(names, draw) : null;
  if (!picker) draw(names[0]);
  return el("div", { class: "chart" }, el("div", { class: "chart-head" }, el("h2", {}, title), picker), legend, holder);
}

function bars(title, series, updatedAt, days) {
  const step = days > 90 ? 7 : 1; // a year of daily bars would be thinner than a pixel on a phone
  const end = Math.floor((updatedAt ? Date.parse(updatedAt) : Date.now()) / DAY) + 1;
  const size = Math.ceil(days / step);
  const buckets = Array.from({ length: size }, (_, i) => ({
    from: end - (size - i) * step,
    values: series.map(() => 0),
  }));
  series.forEach((s, k) => {
    for (const at of s.dates) {
      const i = Math.floor((Math.floor(Date.parse(at) / DAY) - buckets[0].from) / step);
      if (buckets[i]) buckets[i].values[k]++;
    }
  });
  const sum = (b) => b.values.reduce((a, v) => a + v, 0);
  const top = niceCeiling(Math.max(1, ...buckets.map(sum)));
  const total = buckets.reduce((a, b) => a + sum(b), 0);

  const W = 600, H = 190, left = 40, bottom = 24, plot = H - bottom - 8;
  const band = (W - left) / buckets.length;
  const width = Math.min(24, Math.max(2, band - 2));
  const y = (v) => 8 + plot * (1 - v / top);
  const label = (b) => (step === 1 ? day(b.from) : `${day(b.from)} to ${day(b.from + step - 1)}`);

  const wrap = el("div", { style: "position:relative" });
  const tip = el("div", { class: "tip", hidden: "" });
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", role: "img", "aria-label": `${title}: ${count(total)} in the last ${days} days` });
  for (const v of [0, top / 2, top]) {
    root.append(svg("line", { class: "grid", x1: left, x2: W, y1: y(v), y2: y(v), "vector-effect": "non-scaling-stroke" }));
  }
  buckets.forEach((b, i) => {
    const x = left + i * band + (band - width) / 2;
    let base = 0;
    b.values.forEach((v, k) => {
      if (v === 0) return;
      const isTop = b.values.slice(k + 1).every((later) => later === 0);
      const height = Math.max(1.5, y(base) - y(base + v) - (isTop ? 0 : 2));
      const r = isTop ? Math.min(4, width / 2, height) : 0;
      const bottomY = y(base);
      root.append(svg("path", {
        fill: series[k].color,
        d: `M${x} ${bottomY}v${-(height - r)}q0 ${-r} ${r} ${-r}h${width - 2 * r}q${r} 0 ${r} ${r}v${height - r}z`,
      }));
      base += v;
    });
    const slot = svg("rect", { class: "slot", x: left + i * band, y: 0, width: band, height: H - bottom });
    slot.addEventListener("pointerenter", () => {
      tip.replaceChildren(el("b", {}, label(b)), ...series.map((s, k) => el("div", {}, `${count(b.values[k])} ${s.name}`)));
      tip.hidden = false;
      tip.style.left = `${Math.min(84, Math.max(16, ((left + (i + 0.5) * band) / W) * 100))}%`;
      tip.style.bottom = "calc(100% - 20px)";
    });
    slot.addEventListener("pointerleave", () => (tip.hidden = true));
    root.append(slot);
  });
  // Labels are HTML, so they keep their shape while the bars stretch.
  const tick = (text, style) => el("span", { class: "note", style: `position:absolute;font-size:.78rem;line-height:1;${style}` }, text);
  wrap.append(root, tip,
    ...[0, top / 2, top].map((v) => tick(count(v), `top:calc(${(y(v) / H) * 100}% - .4rem);left:0`)),
    tick(day(buckets[0].from), `left:${(left / W) * 100}%;bottom:0`),
    tick(day(end - 1), "right:0;bottom:0"),
  );
  return wrap;
}

function niceCeiling(max) {
  const power = 10 ** Math.floor(Math.log10(max));
  const nice = [1, 2, 4, 6, 8, 10].find((n) => n * power >= max) * power;
  return Math.max(2, nice);
}

// Small pieces

function segments(names, choose) {
  const box = el("div", { class: "segments" });
  const select = (name) => {
    for (const b of box.children) b.setAttribute("aria-pressed", String(b.textContent === name));
    choose(name);
  };
  box.append(...names.map((name) => {
    const button = el("button", { type: "button" }, name);
    button.addEventListener("click", () => select(name));
    return button;
  }));
  select(names[0]);
  return box;
}

function facts(...pairs) {
  return el("dl", { class: "facts" }, ...pairs.filter(Boolean).map(([term, value]) => el("div", {}, el("dt", {}, term), el("dd", {}, value))));
}

function amount(data, value, token) {
  return el("span", { title: data.summary.tokens[token]?.name ?? token }, value, " ", el("span", { class: "token" }, symbol(data, token)));
}

const TOKENS = {
  CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: "USDC",
  CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA: "XLM",
  CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA: "USDC",
  CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC: "XLM",
};

/** Well-known tokens go by their symbol. Any other symbol may be an imitation, so its contract is shown. */
function symbol(data, token) {
  const known = TOKENS[token];
  const view = data.summary.tokens[token];
  const name = known ?? `${view?.symbol ?? "token"} (${token.slice(0, 4)}…${token.slice(-4)})`;
  return view && !view.decimalsKnown ? `raw units of ${name}` : name;
}

/** Adds up each token on its own, in whole units of the smallest decimal, to stay exact. */
function volume(data, payments) {
  const totals = [...Map.groupBy(payments, (p) => p.token)].map(([token, rows]) => {
    const places = Math.max(...rows.map((p) => p.amount.split(".")[1]?.length ?? 0));
    const units = rows.reduce((sum, p) => {
      const [whole, fraction = ""] = p.amount.split(".");
      return sum + BigInt(whole + fraction.padEnd(places, "0"));
    }, 0n);
    const digits = units.toString().padStart(places + 1, "0");
    const fraction = places ? digits.slice(-places).replace(/0+$/, "") : "";
    return amount(data, digits.slice(0, digits.length - places) + (fraction && `.${fraction}`), token);
  });
  return el("span", {}, ...totals.flatMap((t, i) => (i ? [el("br"), t] : [t])));
}

function addressLink(data, id) {
  const name = data.summary.sources.find((s) => s.account === id)?.name;
  return el("a", { class: name ? "id" : "id raw", href: `#/${data.network}/address/${id}`, title: id }, name ?? short(id));
}

function outLink(data, kind, id, text) {
  const network = data.network === "mainnet" ? "public" : "testnet";
  return el("a", { href: `https://stellar.expert/explorer/${network}/${kind}/${encodeURIComponent(id)}`, rel: "noopener" }, text);
}

function el(tag, attributes = {}, ...children) {
  return fill(document.createElement(tag), attributes, children);
}

function svg(tag, attributes) {
  return fill(document.createElementNS("http://www.w3.org/2000/svg", tag), attributes, []);
}

function fill(node, attributes, children) {
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children.filter((child) => child || child === 0));
  return node;
}

function short(id) { return `${id.slice(0, 5)}…${id.slice(-5)}`; }
function count(n) { return n.toLocaleString("en-US"); }
function round(amount) { return Number(amount).toLocaleString("en-US", { maximumFractionDigits: 2 }); }
function plural(n, noun) { return `${count(n)} ${noun}${n === 1 ? "" : "s"}`; }
function date(at) { return at ? new Date(at).toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "the start"; }
function day(n) { return new Date(n * DAY).toLocaleDateString("en-US", { day: "numeric", month: "short", timeZone: "UTC" }); }
function dateTime(at) {
  return `${new Date(at).toLocaleString("en-US", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" })} UTC`;
}
