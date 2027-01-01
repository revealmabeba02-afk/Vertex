# Customer Phase-2 tree status

This directory contains a partial rebuild of the customer-facing pages.

**Current production scanner/auth/landing UI is served from the root
[`../pages`](../pages) + [`../public`](../public) tree**, not from this directory.

As of 2027-01-01, the only page from this tree explicitly routed by
`server/server.js` is:

- `customer/pages/pay.html` → `GET /pay`

The root `/`, `/login`, `/signup` and `/app` routes are registered earlier from
`pages/`, so duplicate routes in this directory do not handle traffic. Before
editing a customer page, confirm which route is live in `server/server.js`.
