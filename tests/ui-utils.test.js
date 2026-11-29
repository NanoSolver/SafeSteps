"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { formatDistance, formatCoordinates } = require("../client/ui-utils");

test("frontend route distances use metres below one kilometre and rounded kilometres above", () => {
  assert.equal(formatDistance(999), "999 m");
  assert.equal(formatDistance(1250), "1.3 km");
});

test("frontend map coordinates are displayed to five decimal places", () => {
  assert.equal(formatCoordinates({ lat: 12.971612, lon: 77.594634 }), "12.97161, 77.59463");
});
