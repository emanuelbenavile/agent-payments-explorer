const side = document.querySelector(".side");
const narrow = matchMedia("(max-width: 860px)");
const fold = () => { side.open = !narrow.matches; };
narrow.addEventListener("change", fold);
fold();
side.addEventListener("click", (event) => {
  if (narrow.matches && event.target.closest("a")) side.open = false;
});

/* Marks the section being read in the contents. */
const sections = [...document.querySelectorAll("main section")];
function mark() {
  const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
  const current = atEnd ? sections.at(-1) : sections.findLast((s) => s.getBoundingClientRect().top < 160) ?? sections[0];
  for (const link of side.querySelectorAll("a")) {
    if (link.hash === `#${current.id}`) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
}
addEventListener("scroll", mark, { passive: true });
mark();

for (const button of document.querySelectorAll(".copy")) {
  button.addEventListener("click", async () => {
    const text = button.nextElementSibling.textContent;
    button.textContent = await navigator.clipboard.writeText(text).then(() => "Copied", () => "Select to copy");
    setTimeout(() => { button.textContent = "Copy"; }, 2000);
  });
}

/* Shows the newest entry of a data file. Long lists are cut so the shape is easy to read. */
const sample = document.querySelector("#sample");
const pick = document.querySelectorAll("[data-file]");
const shorten = (key, value) => (Array.isArray(value) && key !== "" && value.length > 1 ? [value[0], `and ${value.length - 1} more`] : value);
let wanted;
async function show(file) {
  wanted = file;
  for (const button of pick) button.setAttribute("aria-pressed", String(button.dataset.file === file));
  let text;
  try {
    const response = await fetch(`data/mainnet/${file}.json`);
    if (!response.ok) throw new Error(String(response.status));
    const data = await response.json();
    text = Array.isArray(data)
      ? `// First of ${data.length.toLocaleString("en-US")}\n${JSON.stringify(data[0], shorten, 2)}`
      : JSON.stringify(data, shorten, 2);
  } catch {
    text = "The file could not be loaded. Open it from the table above.";
  }
  if (wanted === file) sample.textContent = text;
}
for (const button of pick) button.addEventListener("click", () => show(button.dataset.file));
show("payments");
