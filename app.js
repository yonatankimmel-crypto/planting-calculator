const PYODIDE_URL = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.js";
const IMAGE_TYPES = ["image/jpeg", "image/png"];
const LAYERS = { tree: "עצים", shrub: "שיחים", groundcover: "כיסוי קרקע" };
const ACCENT = "#2f6b4f";
const SNAP = 10;      // screen pixels: a click this close to the first vertex closes the zone
const SAME = 6;       // screen pixels: a click this close to the previous point is the same point
// Plant markers: eight colours, then the same colours in another shape.
const COLOURS = ["#d62728", "#1f77b4", "#ff7f0e", "#7b3fbf", "#e7298a", "#0fa3b1", "#b59a00", "#5a3a22"];
const SHAPES = ["circle", "square", "triangle", "diamond"];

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

/* ---------- plant markers ---------- */

let styles = new Map();   // plant id -> its number, in order of first use in this project

function styleOf(plant) {
  if (!styles.has(plant)) styles.set(plant, styles.size);
  const n = styles.get(plant);
  return { colour: COLOURS[n % COLOURS.length], shape: SHAPES[Math.floor(n / COLOURS.length) % SHAPES.length] };
}

/** Adds one marker to the current path. */
function marker(target, shape, x, y, r) {
  if (shape === "circle") {
    target.moveTo(x + r, y);
    target.arc(x, y, r, 0, 2 * Math.PI);
    return;
  }
  const corners = {
    square: [[-0.9, -0.9], [0.9, -0.9], [0.9, 0.9], [-0.9, 0.9]],
    triangle: [[0, -1.3], [1.2, 0.8], [-1.2, 0.8]],
    diamond: [[0, -1.3], [1.3, 0], [0, 1.3], [-1.3, 0]],
  }[shape];
  corners.forEach(([dx, dy], i) => target[i ? "lineTo" : "moveTo"](x + dx * r, y + dy * r));
  target.closePath();
}

/** All the markers of one plant, with a white rim. k is the size of one unit in image pixels. */
function markers(target, plant, points, k) {
  const { colour, shape } = styleOf(plant);
  target.beginPath();
  for (const { x, y } of points) marker(target, shape, x, y, 3.2 * k);
  target.lineJoin = "round";
  target.strokeStyle = "#fff";
  target.lineWidth = 2 * k;
  target.stroke();
  target.fillStyle = colour;
  target.fill();
}

function drawPlants(target, k) {
  if (!result) return;
  for (const zone of result.zones) {
    for (const [plant, points] of Map.groupBy(zone.points, (p) => p.plant)) markers(target, plant, points, k);
  }
}

/* ---------- drawing on the canvas ---------- */

// k is the size of one drawing unit in image pixels: a screen pixel on the page, larger in the export.

function path(target, points, closed) {
  target.beginPath();
  points.forEach(([x, y], i) => (i ? target.lineTo(x, y) : target.moveTo(x, y)));
  if (closed) target.closePath();
}

/** A line with a white rim, readable on any plan. */
function line(points, { color = ACCENT, closed = false, fill = null, dash = [], target = ctx, k = screenPixel() } = {}) {
  path(target, points, closed);
  if (fill) {
    target.fillStyle = fill;
    target.fill();
  }
  target.lineJoin = "round";
  target.setLineDash([]);
  target.strokeStyle = "#fff";
  target.lineWidth = 4 * k;
  target.stroke();
  target.setLineDash(dash.map((d) => d * k));
  target.strokeStyle = color;
  target.lineWidth = 2 * k;
  target.stroke();
  target.setLineDash([]);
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

function label(text, [x, y], target = ctx, k = screenPixel()) {
  target.font = `600 ${14 * k}px system-ui, sans-serif`;
  target.direction = "rtl";
  target.textAlign = "center";
  target.textBaseline = "middle";
  target.lineJoin = "round";
  target.strokeStyle = "#fff";
  target.lineWidth = 4 * k;
  target.strokeText(text, x, y);
  target.fillStyle = "#1f2421";
  target.fillText(text, x, y);
}

function middle(points) {
  return [0, 1].map((axis) => points.reduce((sum, p) => sum + p[axis], 0) / points.length);
}

const nameSpots = new WeakMap();   // the points of a zone -> Python's answer

/** Where to write the name of a zone. Until Python is ready, the middle of its points. */
function nameSpot(points) {
  if (calc && !nameSpots.has(points)) nameSpots.set(points, JSON.parse(calc.name_spot(JSON.stringify(points))));
  return nameSpots.get(points) ?? middle(points);
}

function drawMeasure(points, text) {
  line(points, { color: "#1f2421" });
  points.forEach((p) => dot(p, 4, "#1f2421"));
  if (text) {
    const [x, y] = middle(points);
    label(text, [x, y - 14 * screenPixel()]);
  }
}

const ZONE_FILL = "rgb(47 107 79 / 0.18)";

function draw() {
  if (!state.image) return;
  ctx.fillStyle = "#fff";   // a transparent image does not cover what was drawn before
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(state.image, 0, 0);
  for (const zone of state.zones) {
    line(zone.points, { closed: true, fill: ZONE_FILL });
    zone.points.forEach((p) => dot(p, 3));
  }
  drawPlants(ctx, screenPixel());
  for (const zone of state.zones) label(zone.name, nameSpot(zone.points));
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

/* ---------- calculation ---------- */

let calc = null;          // the Python module, once it is ready
let plants = null;        // the plant table, once Python has read it
let plantsCsv = "";
let pythonFailed = false;
let wanted = null;        // the project (as JSON) that the screen should show
let result = null;        // Python's answer for `wanted`, or null while there is none
let calcError = "";
let timer;

const LOAD_FAILED = "טעינת פייתון נכשלה. בדקו את החיבור לאינטרנט ורעננו את הדף.";

/** What Python needs to know. Names are left out: they do not change the result. */
function project() {
  const zones = state.zones.map(({ id, layer, points, mix }) => ({ id, name: "", layer, points, mix }));
  const planted = zones.some((zone) => zone.mix.length);
  return state.scale && planted ? JSON.stringify({ scale: state.scale, zones }) : null;
}

/** Drops the result as soon as it no longer matches the state, and asks for a new one. */
function refresh() {
  const next = project();
  if (next === wanted) return;
  wanted = next;
  result = null;
  calcError = "";
  clearTimeout(timer);
  if (wanted && calc) timer = setTimeout(calculate, 300);
}

async function calculate() {
  const request = wanted;
  // Let the browser paint "מחשב…" before Python blocks it. The second timer is for a hidden tab.
  await new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve));
    setTimeout(resolve, 100);
  });
  if (request !== wanted) return;
  try {
    result = JSON.parse(calc.calculate_json(request, plantsCsv));
  } catch (error) {
    const message = String(error.message).trim().split("\n").at(-1);
    if (message.startsWith("ValueError: ")) {
      calcError = message.slice("ValueError: ".length);
    } else {
      calcError = "החישוב נכשל.";
      console.error(error);
    }
  }
  render();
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

const rows = new WeakMap();   // zone -> its row in the list

function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

/** Writes text only when it changed, so screen readers are not told twice. */
function write(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

/** A comma is refused: "1,250" can mean 1250 or 1.25. */
const positive = (text) => {
  const value = Number(text.trim());
  return Number.isFinite(value) && value > 0 ? value : null;
};

const format = (value, digits = 0) => value.toLocaleString("he-IL", { maximumFractionDigits: digits });

/** The same marker as on the plan, as a small picture for the panel. */
function swatch(plant) {
  const picture = element("canvas", { width: 32, height: 32, className: "swatch" });
  picture.setAttribute("aria-hidden", "true");
  markers(picture.getContext("2d"), plant, [{ x: 16, y: 16 }], 3.2);
  return picture;
}

/** Equal parts of 100, the remainder to the first plant. */
function splitEqually(mix) {
  const part = Math.floor(100 / mix.length);
  mix.forEach((item, i) => (item.percent = i ? part : 100 - part * (mix.length - 1)));
}

function numberField(labelText, unit, value, name) {
  const input = element("input", { type: "text", inputMode: "decimal", dir: "ltr", size: 4, autocomplete: "off", value });
  input.setAttribute("aria-label", name);
  return [input, element("label", {}, `${labelText} `, input, ` ${unit}`)];
}

/** "מקור" with a link, "הערכה" (with the link too) or "נערך". */
function spacingTag(plant, kind) {
  if (kind === "edited") return ["נערך"];
  const link = element("a", { href: plant.source_url, target: "_blank", rel: "noopener", title: plant.source, textContent: "מקור" });
  if (kind === "source") return [link];
  const note = element("abbr", { title: "אין מרווח במקור, ולכן נלקח רוחב הצמח.", textContent: "הערכה" });
  return [note, " · ", link];
}

function mixEntry(zone, item, rebuild) {
  const plant = plants.find((p) => p.id === item.plant);
  const name = `${plant.name_he}, שטח ${zone.id}`;

  const remove = element("button", { type: "button", className: "small", textContent: "הסרה" });
  remove.setAttribute("aria-label", `הסרת ${name}`);
  remove.addEventListener("click", () => {
    zone.mix.splice(zone.mix.indexOf(item), 1);
    if (zone.mix.length) splitEqually(zone.mix);
    rebuild();
  });

  const [percent, percentLabel] = numberField("אחוז", "%", item.percent ?? "", `אחוז של ${name}`);
  percent.addEventListener("input", () => {
    item.percent = positive(percent.value);   // null: Python refuses it
    render();
  });

  const shown = () => (item.spacing === 0 ? "" : item.spacing ?? plant.spacing_m);
  const [spacing, spacingLabel] = numberField("מרווח", "מ׳", shown(), `מרווח של ${name}`);
  spacing.placeholder = plant.spacing_m;
  spacing.addEventListener("input", () => {
    // empty: the default from the table (null); not a number: 0, which Python refuses
    item.spacing = spacing.value.trim() ? positive(spacing.value) ?? 0 : null;
    render();
  });
  spacing.addEventListener("change", () => {
    if (item.spacing === null) spacing.value = plant.spacing_m;
  });

  const tag = element("span", { className: "tag" });
  const error = element("p", { className: "error" });
  error.setAttribute("role", "alert");
  const count = element("p", { className: "count" });

  const li = element("li", {},
    element("div", { className: "plant-name" }, swatch(plant.id), element("span", { textContent: plant.name_he }), remove),
    element("div", { className: "fields" }, percentLabel, spacingLabel, tag),
    error, count);

  let tagKind;
  return {
    li,
    update(row) {
      const kind = item.spacing === null ? plant.spacing_type : "edited";
      if (kind !== tagKind) tag.replaceChildren(...spacingTag(plant, (tagKind = kind)));
      const wrong = [];
      if (item.percent === null) wrong.push("אחוז");
      if (item.spacing === 0) wrong.push("מרווח");
      percent.setAttribute("aria-invalid", item.percent === null);
      spacing.setAttribute("aria-invalid", item.spacing === 0);
      write(error, wrong.length ? `${wrong.join(" ו")}: צריך מספר גדול מאפס, בלי פסיק.` : "");
      const counted = row?.rows.find((r) => r.plant === item.plant);
      const target = counted && Math.round(counted.target);
      write(count, !counted ? ""
        : `נכנסו ${format(counted.placed)}${target === counted.placed ? "" : ` מתוך יעד ${format(target)}`}`);
    },
  };
}

function zoneRow(zone) {
  const name = element("input", { type: "text", className: "zone-name", value: zone.name });
  name.setAttribute("aria-label", `שם שטח ${zone.id}`);
  name.addEventListener("input", () => {
    zone.name = name.value;
    renderSummary();
    draw();
  });

  const layer = element("select");
  layer.setAttribute("aria-label", `שכבה של שטח ${zone.id}`);
  for (const [value, text] of Object.entries(LAYERS)) layer.add(new Option(text, value));
  layer.value = zone.layer;
  layer.addEventListener("change", () => {
    if (zone.mix.length && !confirm("שינוי השכבה ימחק את הצמחים של השטח. להמשיך?")) {
      layer.value = zone.layer;
      return;
    }
    zone.layer = layer.value;
    zone.mix = [];   // plants belong to one layer
    render();
  });

  const remove = element("button", { type: "button", textContent: "מחיקה" });
  remove.setAttribute("aria-label", `מחיקת שטח ${zone.id}`);
  remove.addEventListener("click", () => {
    if (zone.mix.length && !confirm("למחוק את השטח ואת הצמחים שלו?")) return;
    state.zones.splice(state.zones.indexOf(zone), 1);
    render();
    $("draw").focus();
  });

  const list = element("ul", { className: "mix" });
  const add = element("select", { className: "add-plant" });
  add.setAttribute("aria-label", `הוספת צמח לשטח ${zone.id}`);
  add.addEventListener("change", () => {
    zone.mix.push({ plant: add.value, percent: 0, spacing: null });
    splitEqually(zone.mix);
    rebuild();
  });

  const message = element("p", { className: "message" });
  const area = element("p", { className: "area" });
  const narrow = element("p", { className: "warning" });

  let entries = [];
  let built = "";

  function rebuild() {
    built = "";
    render();
    (add.hidden ? layer : add).focus();
  }

  function update() {
    layer.value = zone.layer;
    const key = plants ? JSON.stringify([zone.layer, zone.mix.map((item) => item.plant)]) : "";
    if (key !== built) {
      built = key;
      entries = zone.mix.map((item) => mixEntry(zone, item, rebuild));
      list.replaceChildren(...entries.map((entry) => entry.li));
      const free = plants.filter((p) => p.layer === zone.layer && !zone.mix.some((item) => item.plant === p.id));
      add.replaceChildren(new Option("הוספת צמח…", ""), ...free.map((p) => new Option(p.name_he, p.id)));
      add.value = "";
      add.hidden = !free.length;
    }
    if (!plants) add.hidden = true;

    const row = result?.zones.find((r) => r.id === zone.id);
    for (const entry of entries) entry.update(row);

    const invalidField = zone.mix.some((item) => item.percent === null || item.spacing === 0);
    let text = "";
    if (pythonFailed) text = LOAD_FAILED;
    else if (!plants) text = "טוען פייתון…";
    else if (!zone.mix.length) text = "בחרו צמח";
    else if (wanted && !result && !calcError) text = "מחשב…";
    else if (row?.error && !invalidField) text = row.error;
    write(message, text);
    message.classList.toggle("error", pythonFailed || Boolean(row?.error));
    write(area, row?.area_m2 ? `שטח: ${format(row.area_m2, 1)} מ״ר` : "");
    write(narrow, row?.few ? "נכנסו הרבה פחות צמחים מהיעד, כדאי לבדוק"
      : row?.narrow ? "השטח צר ביחס למרווח, כדאי לבדוק" : "");
  }

  const li = element("li", {}, name, layer, remove, list, add, area, narrow, message);
  return { li, update };
}

function renderZones() {
  const list = $("zones");
  const items = state.zones.map((zone) => {
    if (!rows.has(zone)) rows.set(zone, zoneRow(zone));
    return rows.get(zone);
  });
  // Replaced only when zones are added or removed, so a field being typed in keeps the focus.
  if (list.children.length !== items.length || items.some((row, i) => list.children[i] !== row.li)) {
    list.replaceChildren(...items.map((row) => row.li));
  }
  for (const row of items) row.update();
}

/** The zones that the totals leave out, with the reason, or "". */
function missingZones() {
  if (!result) return "";
  const missing = state.zones
    .map((zone) => [zone, result.zones.find((r) => r.id === zone.id)])
    .filter(([zone, row]) => !zone.mix.length || row?.error)
    .map(([zone]) => `${zone.name || `שטח ${zone.id}`} (${zone.mix.length ? "יש שגיאה" : "אין צמחים"})`);
  return missing.length ? `לא נכללים בכמויות: ${missing.join(", ")}` : "";
}

let listedTotals = null;   // the result the summary table was built from

function renderSummary() {
  const totals = result?.totals ?? [];
  if (result !== listedTotals) {
    listedTotals = result;
    $("totals").tBodies[0].replaceChildren(...totals.map((total) =>
      element("tr", {},
        element("td", {}, element("div", { className: "plant-name" }, swatch(total.plant),
          element("span", {}, total.name_he, element("bdi", { className: "latin", textContent: total.name_lat })))),
        element("td", { textContent: format(total.count) }))));
  }
  $("totals").hidden = !totals.length;
  $("save-csv").disabled = $("save-png").disabled = !totals.length;

  let text = "";
  if (pythonFailed) text = LOAD_FAILED;
  else if (calcError) text = calcError;
  else if (wanted && !calc) text = "טוען פייתון…";
  else if (wanted && !result) text = "מחשב…";
  else if (!totals.length) text = "הכמויות יופיעו כאן אחרי קנה מידה, שטח וצמחים.";
  write($("summary-status"), text);
  $("summary-status").classList.toggle("error", pythonFailed || Boolean(calcError));
  write($("missing-zones"), totals.length ? missingZones() : "");
}

export function render() {
  const loaded = Boolean(state.image);
  $("empty").hidden = loaded;
  $("board").hidden = !loaded;
  $("scale-missing").hidden = loaded;
  $("zones-missing").hidden = loaded;
  $("zones-scale").hidden = !(state.zones.length && !state.scale);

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

  refresh();
  renderZones();
  renderSummary();
  draw();
}

/* ---------- export ---------- */

function download(blob, name) {
  const link = element("a", { href: URL.createObjectURL(blob), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** The plan at its original size, with the legend and quantities in a white band below it. */
function planPicture() {
  const { naturalWidth: width, naturalHeight: height } = state.image;
  const k = Math.min(Math.max(width, height) / 1000, width / 420);
  const columns = Math.max(1, Math.floor(width / (380 * k)));
  const perColumn = Math.ceil(result.totals.length / columns);
  const missing = missingZones();
  const picture = element("canvas", { width, height: height + Math.ceil((60 + 44 * perColumn + (missing ? 30 : 0)) * k) });
  const target = picture.getContext("2d");

  target.fillStyle = "#fff";
  target.fillRect(0, 0, picture.width, picture.height);
  target.drawImage(state.image, 0, 0);
  target.save();
  target.rect(0, 0, width, height);
  target.clip();
  for (const zone of state.zones) line(zone.points, { closed: true, fill: ZONE_FILL, target, k });
  drawPlants(target, k);
  for (const zone of state.zones) label(zone.name, nameSpot(zone.points), target, k);
  target.restore();

  const text = (value, x, y, font, { direction = "rtl", align = "right", max } = {}) => {
    target.font = `${font[0]} ${font[1] * k}px system-ui, sans-serif`;
    target.direction = direction;
    target.textAlign = align;
    target.textBaseline = "middle";
    target.fillStyle = "#1f2421";
    target.fillText(value, x, y, max);
  };
  const columnWidth = width / columns;
  text("מקרא וכמויות", width - 16 * k, height + 26 * k, [600, 18]);
  result.totals.forEach((total, i) => {
    const right = width - Math.floor(i / perColumn) * columnWidth - 16 * k;
    const left = right - columnWidth + 32 * k;
    const y = height + (60 + 44 * (i % perColumn)) * k;
    markers(target, total.plant, [{ x: right - 8 * k, y }], 1.8 * k);
    const max = right - left - 90 * k;
    text(total.name_he, right - 26 * k, y, [600, 16], { max });
    text(total.name_lat, right - 26 * k, y + 19 * k, [400, 13], { direction: "ltr", max });
    text(format(total.count), left, y, [600, 16], { align: "left" });
  });
  if (missing) text(missing, width - 16 * k, picture.height - 20 * k, [400, 14], { max: width - 32 * k });
  return picture;
}

$("save-csv").addEventListener("click", () => {
  const csv = calc.quantities_csv(JSON.stringify(result));
  download(new Blob([csv], { type: "text/csv;charset=utf-8" }), "quantities.csv");
});

$("save-png").addEventListener("click", () => {
  $("export-error").textContent = "";
  planPicture().toBlob((blob) => {
    if (blob) download(blob, "planting-plan.png");
    else $("export-error").textContent = "לא הצלחנו ליצור את התמונה. ייתכן שהתוכנית גדולה מדי.";
  }, "image/png");
});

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
  styles = new Map();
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
  const metres = positive($("metres").value);
  if (metres === null) {
    $("metres-error").textContent = "צריך מספר גדול מאפס, בלי פסיק.";
    $("metres").focus();
    return;
  }
  state.scale = { p1: draft[0], p2: draft[1], metres };
  setMode(null);
});

document.addEventListener("keydown", (event) => {
  if (mode !== "draw" || event.target.closest("input, select, button, a, summary")) return;
  const action = { Enter: finishZone, Backspace: undoPoint, Escape: () => setMode(null) }[event.key];
  if (!action) return;
  event.preventDefault();
  action();
});

new ResizeObserver(draw).observe(canvas);

// The plan stays in view while the panel scrolls, but only if all of it fits in the window.
const planColumn = canvas.closest(".plan");
const keepPlanInView = () => planColumn.classList.toggle("stick", planColumn.offsetHeight <= window.innerHeight);
new ResizeObserver(keepPlanInView).observe(planColumn);
window.addEventListener("resize", keepPlanInView);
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
  const response = await fetch("planting/calc.py", { cache: "no-cache" });
  if (!response.ok) throw new Error(`planting/calc.py: HTTP ${response.status}`);
  pyodide.FS.writeFile("calc.py", await response.text());
  return pyodide.pyimport("calc");
}

function showVersions() {
  const versions = calc.versions().toJs({ dict_converter: Object.fromEntries });
  $("versions").textContent = Object.entries(versions)
    .map(([name, version]) => `${name} ${version}`)
    .join(" · ");
  $("status").textContent = "פייתון מוכן.";
}

async function usePython(module) {
  const response = await fetch("data/plants.csv");
  if (!response.ok) throw new Error(`data/plants.csv: HTTP ${response.status}`);
  plantsCsv = await response.text();
  plants = JSON.parse(module.plants_json(plantsCsv));
  calc = module;
  showVersions();
  wanted = null;   // changes made while Python was loading are calculated now
  render();
}

function showLoadError(error) {
  pythonFailed = true;
  $("status").textContent = LOAD_FAILED;
  console.error(error);
  render();
}

startPython().then(usePython).catch(showLoadError);
