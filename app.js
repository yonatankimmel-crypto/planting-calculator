const PYODIDE_URL = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.js";
const IMAGE_TYPES = ["image/jpeg", "image/png"];
const LAYERS = { tree: "עצים", shrub: "שיחים", groundcover: "כיסוי קרקע" };
const ACCENT = "#2f6b4f";
const SNAP = 10;      // screen pixels: a click this close to the first vertex closes the zone
const SAME = 6;       // screen pixels: a click this close to the previous point is the same point

const $ = (id) => document.getElementById(id);
const canvas = $("canvas");
const ctx = canvas.getContext("2d");

export const state = { image: null, scale: null, zones: [] };

let mode = null;       // null | "scale" | "draw"
let draft = [];        // the points of the zone or measure line in progress
let pointer = null;    // mouse position, for the rubber line
let nextId = 1;

export function toImage(event) {
  const box = canvas.getBoundingClientRect();
  const clamp = (value, max) => Math.round(Math.min(Math.max(value, 0), max) * 10) / 10;
  return [
    clamp((event.clientX - box.left) * canvas.width / box.width, canvas.width),
    clamp((event.clientY - box.top) * canvas.height / box.height, canvas.height),
  ];
}

/** Image pixels in one screen pixel, so lines and text look the same for any image size. */
function screenPixel() {
  const width = canvas.getBoundingClientRect().width;
  return width ? canvas.width / width : 1;
}

function near(a, b, screenPixels) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= screenPixels * screenPixel();
}

/* ---------- drawing on the canvas ---------- */

function path(points, closed) {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  if (closed) ctx.closePath();
}

/** A line with a white rim, readable on any plan. */
function line(points, { color = ACCENT, closed = false, fill = null, dash = [] } = {}) {
  const k = screenPixel();
  path(points, closed);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  ctx.lineJoin = "round";
  ctx.setLineDash([]);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 4 * k;
  ctx.stroke();
  ctx.setLineDash(dash.map((d) => d * k));
  ctx.strokeStyle = color;
  ctx.lineWidth = 2 * k;
  ctx.stroke();
  ctx.setLineDash([]);
}

function dot([x, y], radius, color = ACCENT) {
  const k = screenPixel();
  ctx.beginPath();
  ctx.arc(x, y, radius * k, 0, 2 * Math.PI);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2 * k;
  ctx.stroke();
}

function label(text, [x, y]) {
  const k = screenPixel();
  ctx.font = `600 ${14 * k}px system-ui, sans-serif`;
  ctx.direction = "rtl";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 4 * k;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = "#1f2421";
  ctx.fillText(text, x, y);
}

function middle(points) {
  return [0, 1].map((axis) => points.reduce((sum, p) => sum + p[axis], 0) / points.length);
}

function drawMeasure(points, text) {
  line(points, { color: "#1f2421" });
  points.forEach((p) => dot(p, 4, "#1f2421"));
  if (text) {
    const [x, y] = middle(points);
    label(text, [x, y - 14 * screenPixel()]);
  }
}

function draw() {
  if (!state.image) return;
  ctx.drawImage(state.image, 0, 0);
  for (const zone of state.zones) {
    line(zone.points, { closed: true, fill: "rgb(47 107 79 / 0.18)" });
    zone.points.forEach((p) => dot(p, 3));
  }
  for (const zone of state.zones) label(zone.name, middle(zone.points));
  if (state.scale) {
    drawMeasure([state.scale.p1, state.scale.p2], `${state.scale.metres} מ׳`);
  }
  if (!draft.length) return;
  const preview = pointer && !(mode === "scale" && draft.length === 2) ? [...draft, pointer] : draft;
  if (mode === "scale") {
    drawMeasure(preview);
  } else {
    line(preview, { dash: [6, 4] });
    draft.forEach((p) => dot(p, 4));
    if (draft.length >= 3) dot(draft[0], 7);
  }
}

/* ---------- panel ---------- */

function hintText() {
  if (mode === "scale") {
    if (draft.length === 0) return "לחצו על הנקודה הראשונה של מרחק ידוע.";
    if (draft.length === 1) return "לחצו על הנקודה השנייה.";
    return "כתבו את המרחק במטרים בשלב 2.";
  }
  if (mode === "draw") {
    return draft.length < 3
      ? "לחצו על התוכנית להוספת נקודות, לפחות 3."
      : "לסיום: לחיצה על הנקודה הראשונה, Enter או ״סיום״.";
  }
  if (!state.scale) return "עכשיו מודדים קנה מידה (שלב 2).";
  if (!state.zones.length) return "עכשיו מציירים שטח (שלב 3).";
  return "";
}

let listedZones = "";

function zoneRow(zone) {
  const row = document.createElement("li");

  const name = document.createElement("input");
  name.type = "text";
  name.value = zone.name;
  name.setAttribute("aria-label", `שם שטח ${zone.id}`);
  name.addEventListener("input", () => {
    zone.name = name.value;
    draw();
  });

  const layer = document.createElement("select");
  layer.setAttribute("aria-label", `שכבה של שטח ${zone.id}`);
  for (const [value, text] of Object.entries(LAYERS)) layer.add(new Option(text, value));
  layer.value = zone.layer;
  layer.addEventListener("change", () => {
    zone.layer = layer.value;
    zone.mix = [];   // plants belong to one layer
  });

  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "מחיקה";
  remove.setAttribute("aria-label", `מחיקת שטח ${zone.id}`);
  remove.addEventListener("click", () => {
    state.zones.splice(state.zones.indexOf(zone), 1);
    render();
    $("draw").focus();
  });

  row.append(name, layer, remove);
  return row;
}

function renderZones() {
  const ids = state.zones.map((zone) => zone.id).join();
  if (ids === listedZones) return;
  listedZones = ids;
  $("zones").replaceChildren(...state.zones.map((zone) => zoneRow(zone)));
}

export function render() {
  const loaded = Boolean(state.image);
  $("empty").hidden = loaded;
  $("board").hidden = !loaded;
  $("scale-missing").hidden = loaded;
  $("zones-missing").hidden = loaded;

  $("measure").disabled = !loaded || mode !== null;
  $("measure").textContent = state.scale ? "מדידה מחדש" : "מדידת קנה מידה";
  $("scale-value").textContent = state.scale ? `המרחק שנמדד: ${state.scale.metres} מ׳` : "";
  $("metres-form").hidden = !(mode === "scale" && draft.length === 2);
  $("cancel-measure").hidden = mode !== "scale";

  $("draw").disabled = !loaded || mode !== null;
  $("draw-actions").hidden = mode !== "draw";
  $("finish").disabled = draft.length < 3;
  $("undo").disabled = draft.length === 0;
  $("hint").textContent = hintText();
  canvas.classList.toggle("picking", mode !== null);

  renderZones();
  draw();
}

/* ---------- actions ---------- */

function setMode(next) {
  mode = next;
  if (!next && document.activeElement === canvas) canvas.blur();
  draft = [];
  pointer = null;
  $("metres").value = "";
  $("metres-error").textContent = "";
  render();
  if (next) {
    canvas.focus({ preventScroll: true });
    canvas.scrollIntoView({ block: "nearest" });
  }
}

function finishZone() {
  if (mode !== "draw" || draft.length < 3) return;
  const id = nextId++;
  const layer = state.zones.at(-1)?.layer ?? "shrub";
  state.zones.push({ id, name: `שטח ${id}`, layer, points: draft, mix: [] });
  setMode(null);
}

function undoPoint() {
  draft.pop();
  render();
}

function addPoint(point) {
  if (mode === "draw") {
    if (draft.length && near(point, draft[0], SNAP)) return finishZone();
    if (draft.length && near(point, draft.at(-1), SAME)) return;
  } else if (mode !== "scale" || draft.length === 2 || (draft.length && near(point, draft[0], SAME))) {
    return;
  }
  draft.push(point);
  render();
  if (mode === "scale" && draft.length === 2) $("metres").focus();
}

let latestFile = 0;

async function openImage(file) {
  const request = ++latestFile;
  $("file-error").textContent = "";
  if (!IMAGE_TYPES.includes(file.type)) {
    $("file-error").textContent = "אפשר להעלות רק JPG או PNG. קובץ PDF צריך לייצא קודם כתמונה.";
    return;
  }
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
  } catch {
    URL.revokeObjectURL(image.src);
    $("file-error").textContent = "לא הצלחנו לקרוא את התמונה. נסו קובץ אחר.";
    return;
  }
  const keepOld = request !== latestFile
    || (state.zones.length && !confirm("תמונה חדשה תמחק את השטחים ואת קנה המידה. להמשיך?"));
  if (keepOld) {
    URL.revokeObjectURL(image.src);
    return;
  }
  if (state.image) URL.revokeObjectURL(state.image.src);
  state.image = image;
  state.scale = null;
  state.zones = [];
  nextId = 1;
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  $("file-name").textContent = file.name;
  setMode(null);
}

$("file").addEventListener("change", (event) => {
  const [file] = event.target.files;
  if (file) openImage(file);
  event.target.value = "";   // so the same file can be chosen again
});

canvas.addEventListener("click", (event) => {
  if (mode) addPoint(toImage(event));
});

canvas.addEventListener("pointermove", (event) => {
  if (!mode || event.pointerType === "touch") return;
  pointer = toImage(event);
  draw();
});

canvas.addEventListener("pointerleave", () => {
  pointer = null;
  draw();
});

$("measure").addEventListener("click", () => setMode("scale"));
$("cancel-measure").addEventListener("click", () => setMode(null));
$("draw").addEventListener("click", () => setMode("draw"));
$("finish").addEventListener("click", finishZone);
$("cancel-draw").addEventListener("click", () => setMode(null));
$("undo").addEventListener("click", () => {
  undoPoint();
  canvas.focus({ preventScroll: true });
});

$("metres-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const metres = Number($("metres").value.trim().replace(",", "."));
  if (!(Number.isFinite(metres) && metres > 0)) {
    $("metres-error").textContent = "צריך מספר גדול מאפס.";
    $("metres").focus();
    return;
  }
  state.scale = { p1: draft[0], p2: draft[1], metres };
  setMode(null);
});

document.addEventListener("keydown", (event) => {
  if (mode !== "draw" || event.target.closest("input, select, button")) return;
  const action = { Enter: finishZone, Backspace: undoPoint, Escape: () => setMode(null) }[event.key];
  if (!action) return;
  event.preventDefault();
  action();
});

new ResizeObserver(draw).observe(canvas);
render();

/* ---------- Python ---------- */

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`could not load ${src}`));
    document.head.append(script);
  });
}

// Loaded from here and not awaited by the module, so drawing works while Python loads or fails.
async function startPython() {
  await loadScript(PYODIDE_URL);
  const pyodide = await loadPyodide();
  await pyodide.loadPackage(["shapely", "numpy", "pandas"]);
  const response = await fetch("planting/calc.py");
  if (!response.ok) throw new Error(`planting/calc.py: HTTP ${response.status}`);
  pyodide.FS.writeFile("calc.py", await response.text());
  return pyodide.pyimport("calc");
}

function showVersions(calc) {
  const versions = calc.versions().toJs({ dict_converter: Object.fromEntries });
  $("versions").textContent = Object.entries(versions)
    .map(([name, version]) => `${name} ${version}`)
    .join(" · ");
  $("status").textContent = "פייתון מוכן.";
}

function showLoadError(error) {
  $("status").textContent = "טעינת פייתון נכשלה. בדקו את החיבור לאינטרנט ורעננו את הדף.";
  console.error(error);
}

startPython().then(showVersions).catch(showLoadError);
