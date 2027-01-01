/* The eclipse: its light is made of dots, and waves travel through them like a radar echo. */
const canvas = document.querySelector("#eclipse");
const ctx = canvas.getContext("2d");
const button = document.querySelector("#motion");
const STEP = 16;
const LEVELS = 12;
let dots = [];
let size;
let frame = 0;
let clock = 0;
let last = 0;
let visible = true;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
let pointer = null;
let echoes = [];
let playing = !calm;

/** Goes smoothly from 0 at `from` to 1 at `to`. */
function fade(value, from, to) {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

function layout() {
  const { width, height } = canvas.getBoundingClientRect();
  const ratio = Math.min(devicePixelRatio, 2);
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const small = width <= 800;
  const radius = small ? width * 0.72 : Math.min(height * 0.95, width * 0.5);
  const cx = small ? width * 0.72 : width * 0.82;
  const cy = small ? height - 190 + radius : height * 0.34 + radius;
  const reach = small ? 120 : height * 0.27;
  size = { width, height, radius, cx, cy, reach };

  dots = [];
  for (let y = STEP / 2; y < height; y += STEP) {
    for (let x = STEP / 2; x < width; x += STEP) {
      const away = Math.hypot(x - cx, y - cy) - radius;
      if (away < 2) continue;
      const side = Math.exp(-(((x - cx + radius * 0.1) / (radius * (small ? 1.1 : 0.78))) ** 2));
      // Dots stay out of the way of the text and the menu.
      const clear = small ? fade(y, height - 320, height - 220) : fade(x, width * 0.4, width * 0.6) * fade(y, 20, 150);
      const light = Math.exp(-away / reach) * side * clear;
      if (light > 0.004) dots.push({ x, y, away, light, angle: Math.atan2(y - cy, x - cx) });
    }
  }
}

function draw() {
  const { width, height, radius, cx, cy, reach } = size;
  ctx.clearRect(0, 0, width, height);
  const paths = Array.from({ length: LEVELS }, () => new Path2D());
  for (const { x, y, away, light, angle } of dots) {
    const wave = Math.sin(away / 38 - clock * 1.5 + Math.sin(angle * 3) * 0.7);
    let glow = light * (1 + 0.42 * wave);
    if (pointer) glow += 0.5 * Math.exp(-((x - pointer.x) ** 2 + (y - pointer.y) ** 2) / 9000) * Math.min(1, light * 6 + 0.25);
    for (const echo of echoes) {
      const ring = Math.hypot(x - echo.x, y - echo.y) - (clock - echo.at) * 230;
      if (Math.abs(ring) < 60) glow += Math.exp(-((ring / 20) ** 2)) * 0.75 * Math.max(0, 1 - (clock - echo.at) / 2);
    }
    glow = Math.min(1, glow);
    const r = Math.sqrt(glow) * STEP * 0.5;
    const path = paths[Math.min(LEVELS - 1, Math.floor(glow * LEVELS))];
    path.moveTo(x + r, y);
    path.arc(x, y, r, 0, Math.PI * 2);
  }
  paths.forEach((path, i) => {
    ctx.fillStyle = `rgb(253 218 36 / ${0.28 + (0.72 * (i + 1)) / LEVELS})`;
    ctx.fill(path);
  });

  // The dark body, with a bright edge that fades to both sides.
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = "#0b0b0b";
  ctx.fill();
  const edge = ctx.createRadialGradient(cx, cy - radius, 0, cx, cy - radius, radius * 1.15);
  edge.addColorStop(0, "#fff6c9");
  edge.addColorStop(0.5, "rgb(253 218 36 / 0.8)");
  edge.addColorStop(1, "rgb(253 218 36 / 0)");
  ctx.strokeStyle = edge;
  ctx.lineWidth = 2.5;
  ctx.shadowColor = "#fdda24";
  ctx.shadowBlur = reach * 0.12;
  ctx.stroke();
  ctx.shadowBlur = 0;
}

function tick(now) {
  frame = requestAnimationFrame(tick);
  if (now - last < 32) return; // about 30 frames a second is enough
  clock += Math.min(now - last, 100) / 1000;
  last = now;
  echoes = echoes.filter((echo) => clock - echo.at < 2);
  draw();
}

function update() {
  cancelAnimationFrame(frame);
  button.textContent = playing ? "Pause animation" : "Play animation";
  if (playing && visible) frame = requestAnimationFrame(tick);
}

button.hidden = false;
button.addEventListener("click", () => { playing = !playing; update(); });
new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; update(); }).observe(canvas);
new ResizeObserver(() => { layout(); draw(); }).observe(canvas);

const hero = document.querySelector("#hero");
hero.addEventListener("pointermove", (event) => {
  const box = canvas.getBoundingClientRect();
  pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
});
hero.addEventListener("pointerleave", () => { pointer = null; });
hero.addEventListener("click", (event) => {
  if (event.target.closest("a, button, input")) return;
  const box = canvas.getBoundingClientRect();
  echoes.push({ x: event.clientX - box.left, y: event.clientY - box.top, at: clock });
});

/* Helpers */
const number = new Intl.NumberFormat("en-US");
const when = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const longDay = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
const short = (id) => `${id.slice(0, 5)}…${id.slice(-5)}`;
const $ = (selector) => document.querySelector(selector);

function el(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** Calls `enter` each time the element comes into view, and `leave` when it goes out. */
function watch(node, enter, leave = () => {}) {
  new IntersectionObserver(([entry]) => (entry.isIntersecting ? enter() : leave()), { threshold: 0.25 }).observe(node);
}

function press(buttons, active) {
  for (const button of buttons) button.setAttribute("aria-pressed", String(button === active));
}

/* How each kind of payment works, step by step */
const icon = (name) => el("img", { src: `brand/eco/${name}`, alt: "" });
const WAYS = {
  x402: {
    service: ["Paid website", () => "402"],
    third: ["Facilitator", () => icon("openzeppelin.svg")],
    steps: [
      ["agent", "service", "GET", "The agent asks for a page"],
      ["service", "agent", "402", "The site answers: payment required"],
      ["agent", "service", "$0.002", "The agent signs a payment and asks again"],
      ["service", "third", "settle", "A facilitator sends it to Stellar and pays the network fee. That fee is how the explorer finds it"],
    ],
  },
  mpp: {
    service: ["MPP service", () => icon("rozo.png")],
    third: ["Explorer list", () => icon("mpp.svg")],
    steps: [
      ["agent", "service", "order", "The agent asks a service for something"],
      ["service", "agent", "price", "The service answers with a price and an account"],
      ["agent", "service", "USDC", "The agent pays with a plain transfer on Stellar"],
      ["service", "third", "match", "Nothing marks it as MPP. The explorer finds it because the service listed its account"],
    ],
  },
  channel: {
    service: ["Service", () => icon("mpp.svg")],
    third: ["Channel contract", () => icon("stellar.svg")],
    steps: [
      ["agent", "third", "deposit", "The agent locks funds in a contract of its own"],
      ["agent", "service", "signed", "It pays many times with signatures, without touching the network"],
      ["third", "service", "withdraw", "The service collects everything in one transaction"],
      ["third", "agent", "refund", "What was not used goes back. The explorer shows what was left behind"],
    ],
  },
};
const SPOTS = { agent: [16, 30], service: [84, 30], third: [50, 80] };
const stage = $("#stage");
const packet = $("#packet");
const tabs = document.querySelectorAll("[data-way]");
let way = "x402";
let step = 0;
let timer;
let stageVisible = false;

function showStep(index) {
  clearTimeout(timer);
  step = index;
  const [from, to, label] = WAYS[way].steps[step];
  [...$("#steps").children].forEach((item, i) => item.firstChild.setAttribute("aria-pressed", String(i === step)));
  for (const name of Object.keys(SPOTS)) $(`.node.${name}`).classList.toggle("on", name === to);
  packet.textContent = label;
  const at = ([x, y]) => ({ left: `${x}%`, top: `${y}%` });
  const [a, b] = [SPOTS[from], SPOTS[to]];
  const middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  Object.assign(packet.style, at(middle));
  for (const running of packet.getAnimations()) running.cancel();
  if (calm) return;
  packet.animate([{ ...at(a), opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 1, offset: 0.85 }, { ...at(b), opacity: 0 }],
    { duration: 1900, easing: "ease-in-out", fill: "forwards" });
  if (stageVisible && playing) timer = setTimeout(() => showStep((step + 1) % WAYS[way].steps.length), 2900);
}

function showWay(name) {
  way = name;
  press(tabs, [...tabs].find((tab) => tab.dataset.way === name));
  for (const part of ["service", "third"]) {
    const [title, picture] = WAYS[name][part];
    $(`#${part}-name`).textContent = title;
    $(`#${part}-icon`).replaceChildren(picture());
  }
  $("#steps").replaceChildren(...WAYS[name].steps.map(([, , , text], i) => {
    const button = el("button", { type: "button" }, text);
    button.addEventListener("click", () => showStep(i));
    return el("li", {}, button);
  }));
  showStep(0);
}
for (const tab of tabs) tab.addEventListener("click", () => showWay(tab.dataset.way));
showWay("x402");
watch(stage, () => { stageVisible = true; showStep(step); }, () => { stageVisible = false; clearTimeout(timer); });
button.addEventListener("click", () => showStep(step));

/* The entry a service adds to sources.json, written while you type */
const [nameField, accountField] = [$("#f-name"), $("#f-account")];
function writeEntry() {
  const name = nameField.value.trim() || "Your service";
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "your-service";
  const entry = { id: `mpp-${slug}`, protocol: "mpp", name, account: accountField.value.trim() || "G...", role: "recipient", evidence: "https://your-service.example" };
  $("#entry").textContent = JSON.stringify(entry, null, 2);
}
nameField.addEventListener("input", writeEntry);
accountField.addEventListener("input", writeEntry);
writeEntry();
$("#copy").addEventListener("click", async ({ target }) => {
  try {
    await navigator.clipboard.writeText($("#entry").textContent);
    target.textContent = "Copied";
  } catch {
    target.textContent = "Select the text to copy it";
  }
  setTimeout(() => { target.textContent = "Copy entry"; }, 2000);
});

/* Search: opens the page of an account, a transaction or a known name */
let sources = [];
function lookUp(text) {
  const q = text.trim();
  const named = q.length > 2 && sources.find((s) => s.name.toLowerCase().includes(q.toLowerCase()));
  if (/^[0-9a-f]{64}$/i.test(q)) location.href = `explorer.html#/mainnet/tx/${q.toLowerCase()}`;
  else if (/^[GC][A-Z2-7]{55}$/i.test(q)) location.href = `explorer.html#/mainnet/address/${q.toUpperCase()}`;
  else if (named) location.href = `explorer.html#/mainnet/address/${named.account}`;
  else $("#hint").textContent = "Nothing has that name. Paste a full account (G…), a channel (C…) or a transaction hash.";
}
$("#search").addEventListener("submit", (event) => { event.preventDefault(); lookUp(event.target.elements.q.value); });
for (const example of document.querySelectorAll("[data-try]")) example.addEventListener("click", () => lookUp(example.dataset.try));

/* Live figures. The page keeps the ones it was written with if the data cannot be read. */
async function read(name) {
  const response = await fetch(`data/mainnet/${name}.json`);
  if (!response.ok) throw new Error(`${name}: ${response.status}`);
  return response.json();
}

function countUp(node, total) {
  if (calm) { node.textContent = number.format(total); return; }
  const start = performance.now();
  (function next(now) {
    const t = Math.min(1, Math.max(0, now - start) / 1100);
    node.textContent = number.format(Math.round(total * (1 - (1 - t) ** 3)));
    if (t < 1) requestAnimationFrame(next);
  })(start);
}

/** Replays real payments on the edge of the eclipse, one at a time. */
function replay(payments, amount) {
  const ping = $("#ping");
  let i = 0;
  const show = () => {
    if (!playing || !visible || document.hidden || ping.matches(":hover, :focus")) return;
    const p = payments[i++ % payments.length];
    const small = size.width <= 800;
    const angle = (-90 + (Math.random() - 0.5) * (small ? 40 : 46)) * (Math.PI / 180);
    const x = Math.min(size.width - 110, Math.max(110, size.cx + Math.cos(angle) * (size.radius + 30)));
    const y = size.cy + Math.sin(angle) * (size.radius + 30);
    echoes.push({ x, y, at: clock });
    ping.hidden = false;
    ping.href = `explorer.html#/mainnet/tx/${p.tx}`;
    ping.textContent = `${amount(p)} by ${p.protocol === "mpp" ? "MPP" : "x402"}`;
    Object.assign(ping.style, { left: `${x}px`, top: `${y}px` });
    ping.animate([{ opacity: 0, transform: "translate(-50%, -50%) scale(.7)" }, { opacity: 1, transform: "translate(-50%, -50%) scale(1)" }], { duration: 260, easing: "ease-out" });
  };
  show();
  setInterval(show, 2600);
}

/** One dot a day, sized by how many payments it had. */
function calendar(payments) {
  const perDay = new Map();
  for (const p of payments) {
    const key = p.at.slice(0, 10);
    const day = perDay.get(key) ?? { x402: 0, mpp: 0 };
    day[p.protocol] += 1;
    perDay.set(key, day);
  }
  const total = (day) => day.x402 + day.mpp;
  const most = Math.max(...[...perDay.values()].map(total));
  const first = Date.parse(payments.at(-1).at.slice(0, 10));
  const end = Date.parse(payments[0].at.slice(0, 10));
  const box = $("#calendar");
  const cells = [];
  for (let t = first; t <= end; t += 86_400_000) {
    const day = perDay.get(new Date(t).toISOString().slice(0, 10)) ?? { x402: 0, mpp: 0 };
    const dot = el("i", {});
    dot.style.setProperty("--s", total(day) ? (0.24 + 0.76 * Math.sqrt(total(day) / most)).toFixed(3) : "0.12");
    dot.style.setProperty("--d", `${Math.floor(cells.length / 7) * 14}ms`);
    if (!total(day)) dot.className = "none";
    const cell = el("span", {}, dot);
    cell.text = `${longDay.format(t)}: ${number.format(day.x402)} x402 and ${number.format(day.mpp)} MPP payments`;
    cells.push(cell);
  }
  box.replaceChildren(...cells);
  box.addEventListener("pointerover", ({ target }) => {
    const cell = target.closest("span");
    if (cell?.text) $("#day").textContent = cell.text;
  });
  watch(box, () => box.classList.add("in"));
}

const feed = $("#feed");
try {
  const [summary, list] = await Promise.all([read("summary"), read("payments")]);
  const payments = (Array.isArray(list) ? list : list.payments).filter((p) => !p.selfPayment);
  const amount = (p) => `${p.amount} ${summary.tokens[p.token]?.symbol ?? "tokens"}`;
  sources = summary.sources;
  const counts = {
    all: payments.length,
    x402: summary.payments.x402.count,
    mpp: summary.payments.mpp.count,
    channels: summary.channels.total,
    unidentified: summary.unidentified.length,
  };
  for (const node of document.querySelectorAll("[data-count]")) {
    let done = false;
    watch(node, () => { if (!done) countUp(node, counts[node.dataset.count]); done = true; });
  }

  const filters = document.querySelectorAll("[data-show]");
  const list7 = (kind) => feed.replaceChildren(...payments.filter((p) => kind === "all" || p.protocol === kind).slice(0, 7).map((p, i) => {
    const row = el("li", {}, el("a", { href: `explorer.html#/mainnet/tx/${p.tx}` },
      el("span", {}, when.format(new Date(p.at))),
      `${short(p.payer)} paid ${short(p.recipient)}`,
      el("strong", {}, amount(p))));
    row.style.setProperty("--d", `${i * 45}ms`);
    return row;
  }));
  for (const filter of filters) filter.addEventListener("click", () => { press(filters, filter); list7(filter.dataset.show); });
  list7("all");

  $("#unknown").replaceChildren(...summary.unidentified.map((s) =>
    el("li", {}, el("a", { href: `explorer.html#/mainnet/address/${s.account}` }, short(s.account)),
      el("span", {}, `${number.format(s.payments)} payments, ${number.format(s.payers)} payers`))));

  calendar(payments);
  replay(payments.slice(0, 40), amount);
} catch (error) {
  console.error(error);
  feed.replaceChildren(el("li", {}, el("a", { href: "explorer.html#/mainnet" }, "The payments could not be loaded. Open the explorer.")));
}
