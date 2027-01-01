#!/usr/bin/env node
// Offline UI quality gate: accessibility, mobile meta, link safety, CSS basics
// and PWA manifest integrity across every served HTML page. Never contacts
// Supabase, providers, Render or customers.

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const pagesDir = path.join(root, "pages");
const pages = fs.readdirSync(pagesDir).filter((f) => f.endsWith(".html")).sort();
const tests = [];
function test(name, fn) {
  try { fn(); tests.push({ name, ok: true }); }
  catch (err) { tests.push({ name, ok: false, error: err.message }); }
}

// True when an input sits inside a <label>...</label> element.
function insideLabel(html, index) {
  const before = html.slice(0, index);
  const lastOpen = before.lastIndexOf("<label");
  if (lastOpen === -1) return false;
  const lastClose = before.lastIndexOf("</label>");
  return lastOpen > lastClose;
}

test("15 HTML pages present", () => assert(pages.length >= 15, `only ${pages.length} pages`));

for (const f of pages) {
  const h = fs.readFileSync(path.join(pagesDir, f), "utf8");
  test(`${f}: lang, viewport, title, theme-color`, () => {
    assert(/<html[^>]*\blang=/i.test(h), "missing lang");
    assert(/<meta\s+name=["']viewport["'][^>]*width=device-width/i.test(h), "missing mobile viewport");
    assert(/<title[^>]*>\s*\S[^<]*<\/title>/i.test(h), "missing title");
    assert(/<meta\s+name=["']theme-color["']/i.test(h), "missing theme-color");
  });
  test(`${f}: all aria/label references resolve to real IDs`, () => {
    const ids = new Set([...h.matchAll(/\bid=["']([^"']+)["']/gi)].map((m) => m[1]));
    for (const m of h.matchAll(/\baria-(?:labelledby|controls|describedby)=["']([^"']+)["']/gi)) {
      for (const ref of m[1].split(/\s+/)) {
        if (ref) assert(ids.has(ref), `${m[0]} points to missing #${ref}`);
      }
    }
    for (const m of h.matchAll(/<label[^>]*\bfor=["']([^"']+)["']/gi)) {
      assert(ids.has(m[1]), `label[for] points to missing #${m[1]}`);
    }
  });
  test(`${f}: no unsafe target=_blank links`, () => {
    for (const m of h.matchAll(/<a\b[^>]*target=["']_blank["'][^>]*>/gi)) {
      assert(/rel=["'][^"']*noopener/i.test(m[0]), "target=_blank without rel=noopener");
    }
  });
  test(`${f}: every visible input has a label`, () => {
    for (const m of h.matchAll(/<input\b([^>]*)>/gi)) {
      const attrs = m[1];
      if (/type=["'](hidden|submit|button)["']/i.test(attrs)) continue;
      const id = /\bid=["']([^"']+)["']/i.exec(attrs)?.[1];
      const forLabel = id && new RegExp(`<label[^>]*\\bfor=["']${id}["']`, "i").test(h);
      const aria = /aria-label=|aria-labelledby=/.test(attrs);
      assert(forLabel || aria || insideLabel(h, m.index),
        `input ${id || attrs.trim().slice(0, 60)} has no label`);
    }
  });
  test(`${f}: no unnamed buttons`, () => {
    for (const m of h.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
      const hasText = m[2].replace(/<[^>]*>/g, "").trim().length > 0;
      assert(hasText || /aria-label=|title=/.test(m[1]), "button has no accessible name");
    }
  });
}

test("CSS has focus-visible, reduced-motion and responsive rules", () => {
  for (const name of ["style.css", "site.css"]) {
    const c = fs.readFileSync(path.join(root, "public", name), "utf8");
    assert(/focus-visible/.test(c), `${name} missing focus-visible`);
    assert(/prefers-reduced-motion/.test(c), `${name} missing reduced-motion`);
    assert(/@media/.test(c), `${name} missing responsive media rules`);
  }
});

test("PWA manifest is valid and icons exist", () => {
  const m = JSON.parse(fs.readFileSync(path.join(root, "public", "manifest.webmanifest"), "utf8"));
  assert(m.name && m.start_url, "manifest missing name/start_url");
  assert(Array.isArray(m.icons) && m.icons.length >= 2, "manifest missing icons");
  for (const icon of m.icons) {
    const rel = icon.src.replace(/^\//, "");
    assert(fs.existsSync(path.join(root, "public", rel)), `missing icon ${icon.src}`);
  }
});

const failed = tests.filter((t) => !t.ok);
for (const t of failed) console.log(`FAIL  ${t.name} — ${t.error}`);
console.log(`UI polish: ${tests.length - failed.length}/${tests.length} passed`);
process.exit(failed.length === 0 ? 0 : 1);
