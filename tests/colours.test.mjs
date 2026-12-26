// Run: node --test tests/colours.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { COLOURS, colourOf } from "../colours.js";

const csv = readFileSync(new URL("../data/plants.csv", import.meta.url), "utf8");
const ids = new Set(csv.split(/\r?\n/).slice(1).map((row) => row.split(",")[0]));

test("a plant is drawn in the colour its source gives", () => {
  assert.equal(colourOf("tabebuia"), COLOURS.tabebuia.colour);
  assert.notEqual(colourOf("tabebuia"), colourOf("sophora"));
});

test("a plant with no colour yet still gets one", () => {
  assert.match(colourOf("added-later"), /^#[0-9a-f]{6}$/);
});

test("every colour belongs to a plant in the table and says what it shows", () => {
  assert.equal(Object.keys(COLOURS).length, ids.size - ids.has(""));
  for (const [id, { colour, basis }] of Object.entries(COLOURS)) {
    assert.ok(ids.has(id), id);
    assert.match(colour, /^#[0-9a-f]{6}$/, id);
    assert.match(basis, /^(פריחה|עלווה|פרי): /, id);
  }
});
