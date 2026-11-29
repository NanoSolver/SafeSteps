"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { escapeHtml } = require("../client/html-utils");

test("frontend HTML escaping neutralizes text and attribute metacharacters", () => {
  assert.equal(escapeHtml(`<img src=x onerror='alert("x")'>&`),
    "&lt;img src=x onerror=&#39;alert(&quot;x&quot;)&#39;&gt;&amp;");
  assert.equal(escapeHtml(null), "null");
});
