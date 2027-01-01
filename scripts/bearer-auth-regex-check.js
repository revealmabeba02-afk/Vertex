#!/usr/bin/env node
// Regression for the production auth outage: a double-escaped regex literal
// /^Bearer\\s+/ matches a literal backslash + 's', so every real Bearer token
// was rejected before Supabase validation.

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const server = fs.readFileSync(path.join(__dirname, "..", "server", "server.js"), "utf8");

assert(!server.includes(String.raw`/^Bearer\\s+`), "double-escaped Bearer regex remains");
assert(server.includes(String.raw`const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");`));
assert(server.includes(String.raw`if (!/^Bearer\s+(.+)$/i.test(req.headers.authorization || "")) return "anonymous";`));

const match = /^Bearer\s+(.+)$/i.exec("Bearer abc.def.ghi");
assert(match && match[1] === "abc.def.ghi");

console.log("Bearer auth regex check: 4/4 passed");
