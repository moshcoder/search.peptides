import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { normalize, resolve } from 'node:path';
import { config } from '../config.js';
import { CHANGELOG } from '../changelog.js';
import { handle, TOOLS } from '../mcp.js';
import { RING_PLACEHOLDER, ringBar, visitorOnMoshpit } from '../ring.ts';
import { ringFooterCss } from '../ring-footer.ts';
import { DISCLOSURE, getPeptide, getVendor, listPeptides, parse, PRICE_NOTE, publicOffer, rulesReport, searchOffers, searchVendors, stats } from '../service.js';
import { payConfigured, settle, startSponsor, verifyWebhook } from '../sponsor.js';
import { open } from '../db.js';
import { version } from '../version.js';
import { RULES } from '../score.js';
import { AboutPage, ChangelogPage, Docs, ListingsPage, MessagePage, MethodologyPage, PeptidesPage, PrivacyPage, RulesPage, SponsorPage, syncedDay, TermsPage, VendorPage, VendorsPage } from './views/pages.jsx';

export const app = new Hono();
const PUBLIC = resolve(new URL('../../public', import.meta.url).pathname);
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, accept, mcp-protocol-version, mcp-session-id' };
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
};
// No 'unsafe-inline': scripts and styles are served from this site; the shared
// footer's CSS is served as /pfs-footer.css, from the same template as its markup.
const csp = () =>
  `default-src 'self'; script-src 'self' https://crawlproof.com https://cdn.jsdelivr.net; style-src 'self'; img-src 'self' data: https:; connect-src 'self' https://crawlproof.com; frame-src https://crawlproof.com; form-action 'self' https://coinpayportal.com https://pit.world; base-uri 'none'; frame-ancestors 'none'`;

app.use('*', compress());
// /pricing/ goes straight to the page that has the price, like /pricing below: one hop, not the slash redirect first.
app.get('/pricing/', (c) => c.redirect('/sponsor', 302));
// /p/glutathione/ is /p/glutathione: one URL per page, so a trailing slash redirects instead of 404ing.
app.use('*', async (c, next) => {
  const url = new URL(c.req.url);
  if ((c.req.method === 'GET' || c.req.method === 'HEAD') && url.pathname.length > 1 && url.pathname.endsWith('/') && !url.pathname.startsWith('/.well-known/'))
    return c.redirect(`${url.pathname.replace(/\/+$/, '') || '/'}${url.search}`, 301);
  await next();
});
app.use('*', async (c, next) => {
  await next();
  for (const [k, v] of Object.entries({ ...SECURITY, 'content-security-policy': csp() })) if (!c.res.headers.has(k)) c.res.headers.set(k, v);
  // Pages change when the register is re-read (hourly); five minutes in the browser is safe. Private: the
  // ring bar differs between a Moshpit visitor and a relay visitor, so no shared cache may keep one copy.
  if (c.req.method === 'GET' && c.res.status === 200 && c.res.headers.get('content-type')?.startsWith('text/html') && !c.res.headers.has('cache-control')) c.res.headers.set('cache-control', 'private, max-age=300');
  // HSTS only on the pit.world relay, a public name with a public certificate. The Moshpit name
  // itself gets none: a promise about a name the public DNS does not own (see the nginx vhost).
  if (c.req.header('x-moshpit-name') || /\.pit\.world(:\d+)?$/i.test(c.req.header('host') ?? '')) c.res.headers.set('strict-transport-security', 'max-age=31536000');
});

// The ring bar: direct links for a visitor on Moshpit DNS, relay links for everyone else.
const html = (c, node, status = 200) => {
  const direct = visitorOnMoshpit(config.moshpitName, c.req.header('host'), c.req.header('x-moshpit-name'));
  return c.html(`<!doctype html>${String(node).replace(RING_PLACEHOLDER, ringBar(config.moshpitName, direct))}`, status);
};
const json = (c, body, status = 200) => c.json(body, status, CORS);
const qs = (c) => new URL(c.req.url).searchParams;

app.get('/', (c) => {
  const input = parse(qs(c));
  return html(c, <ListingsPage result={searchOffers(input, { facets: true })} stats={stats()} text={input.text} />);
});
app.get('/p/:slug', (c) => {
  const peptide = getPeptide(c.req.param('slug'));
  if (!peptide) return html(c, <MessagePage title="No such peptide" message="That peptide is not in the register." />, 404);
  // The peptide facet on a peptide page means "switch peptide": send it to that peptide's own page,
  // so /p/a?peptide=b is never a duplicate of /p/a.
  const params = qs(c);
  const other = params.get('peptide');
  if (other !== null) {
    params.delete('peptide');
    params.delete('page');
    const rest = params.toString();
    return c.redirect(`${other && other !== peptide.slug ? `/p/${encodeURIComponent(other)}` : `/p/${peptide.slug}`}${rest ? `?${rest}` : ''}`, 301);
  }
  const input = parse(params);
  input.filters.peptide = peptide.slug;
  return html(c, <ListingsPage result={searchOffers(input, { facets: true })} stats={stats()} text="" peptide={peptide} base={`/p/${peptide.slug}`} related={relatedPeptides(peptide.slug)} />);
});
// Blends and variants that share this peptide's name: glutathione leads to glutathione-plus-nad-plus and back.
const relatedPeptides = (slug) => {
  const words = slug.split('-plus-');
  return listPeptides()
    .filter((p) => p.offers && p.slug !== slug && (p.slug.split('-plus-').some((w) => words.includes(w)) || p.slug.startsWith(`${slug}-`) || slug.startsWith(`${p.slug}-`)))
    .sort((a, b) => b.offers - a.offers)
    .slice(0, 12);
};
app.get('/vendors', (c) => {
  const input = parse(qs(c));
  return html(c, <VendorsPage result={searchVendors(input, { facets: true })} text={input.text} />);
});
app.get('/v/:slug', (c) => {
  const v = getVendor(c.req.param('slug'));
  return v ? html(c, <VendorPage v={v} />) : html(c, <MessagePage title="No such vendor" message="That vendor is not in the register." />, 404);
});
app.get('/peptides', (c) => html(c, <PeptidesPage peptides={listPeptides().filter((p) => p.offers || p.tests)} q={c.req.query('q')} />));
app.get('/docs', (c) => html(c, <Docs stats={stats()} />));
app.get('/about', (c) => html(c, <AboutPage stats={stats()} />));
app.get('/changelog', (c) => html(c, <ChangelogPage entries={CHANGELOG} />));
app.get('/methodology', (c) => html(c, <MethodologyPage stats={stats()} />));
app.get('/rules', (c) => html(c, <RulesPage report={rulesReport()} stats={stats()} changelog={CHANGELOG} />));
app.get('/privacy', (c) => html(c, <PrivacyPage />));
app.get('/terms', (c) => html(c, <TermsPage />));

/* ---------- sponsor (CoinPay) ---------- */

const sponsorVendors = () => open().query('SELECT slug, name FROM vendors ORDER BY name').all();
app.get('/sponsor', (c) => html(c, <SponsorPage vendors={sponsorVendors()} picked={c.req.query('vendor')} open={payConfigured()} cancelled={!!c.req.query('cancelled')} />));
// /pricing is the address people and crawlers try first: the price and the pay button are on /sponsor.
app.get('/pricing', (c) => c.redirect('/sponsor', 302));
app.post('/sponsor', async (c) => {
  const form = await c.req.parseBody();
  try {
    const { payUrl } = await startSponsor({ vendor: form.vendor, email: form.email });
    return c.redirect(payUrl, 303);
  } catch (err) {
    return html(c, <SponsorPage vendors={sponsorVendors()} picked={String(form.vendor ?? '')} open={payConfigured()} error={err.message} />, 400);
  }
});
app.get('/sponsor/thanks', (c) => html(c, <MessagePage title="Thank you" message="Your sponsorship starts as soon as the payment confirms: at once for PayPal, usually within a few minutes for a coin. The vendor is then pinned, labelled Sponsored." />));
app.post('/hooks/coinpay', async (c) => {
  const raw = await c.req.text();
  if (!verifyWebhook(raw, c.req.header('x-coinpay-signature') ?? c.req.header('coinpay-signature'))) return c.json({ error: 'bad signature' }, 401);
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ error: 'bad json' }, 400);
  }
  const r = settle(payload);
  console.log(`[coinpay] ${JSON.stringify(r)}`);
  return c.json(r);
});
app.post('/api/v1/sponsor', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  try {
    const { ref, sessionId, payUrl, methods } = await startSponsor(body);
    return json(c, { ref, checkout_session_id: sessionId, url: payUrl, pay_url: payUrl, methods, usd: config.sponsorUsd, days: config.sponsorDays });
  } catch (err) {
    return json(c, { error: err.message }, 400);
  }
});

/* ---------- API ---------- */

app.get('/api/v1/search', (c) => {
  const limit = Number(c.req.query('limit') ?? 50);
  return json(c, searchOffers(parse(qs(c)), { facets: true, limit: Number.isFinite(limit) ? limit : 50 }));
});
app.get('/api/v1/vendors', (c) => {
  const limit = Number(c.req.query('limit') ?? 100);
  return json(c, searchVendors(parse(qs(c)), { facets: true, limit: Number.isFinite(limit) ? limit : 100 }));
});
app.get('/api/v1/vendors/:slug', (c) => {
  const v = getVendor(c.req.param('slug'));
  return v ? json(c, v) : json(c, { error: 'no such vendor' }, 404);
});
app.get('/api/v1/peptides', (c) => json(c, { ...stats(), peptides: listPeptides() }));
app.get('/api/v1/peptides/:slug', (c) => {
  const p = getPeptide(c.req.param('slug'));
  return p ? json(c, p) : json(c, { error: 'no such peptide' }, 404);
});
app.get('/api/v1/stats', (c) => json(c, stats()));
// The verification score's rules, weights and the latest score changes across every vendor.
app.get('/api/v1/rules', (c) => {
  const limit = Number(c.req.query('limit') ?? 50);
  return json(c, { ...rulesReport(Math.min(Number.isFinite(limit) ? limit : 50, 500)), page: `${config.siteUrl}/rules` });
});
// The whole register in one document: nichedb.dev's `peptides` collection reads this daily.
app.get('/api/v1/export', (c) => {
  const vendors = searchVendors({ filters: {}, understood: [], text: '' }, { all: true }).vendors;
  const listings = searchOffers({ filters: {}, understood: [], text: '' }, { all: true }).offers;
  return json(c, { site: config.siteUrl, generated_at: new Date().toISOString(), disclosure: DISCLOSURE, note: PRICE_NOTE, stats: stats(), peptides: listPeptides(), vendors, listings });
});
// The updater daemon, when this process runs it (ROLES includes worker).
let daemon = null;
export const setDaemon = (d) => {
  daemon = d;
};
app.get('/api/v1/daemon', async (c) => (daemon ? json(c, await daemon.status()) : json(c, { running: false, note: 'this process does not run the daemon' })));
app.get('/health', async (c) => {
  const d = daemon ? await daemon.status() : null;
  return c.json({ ok: true, version, ...stats(), daemon: d && { running: d.running, stalled: d.tasks.filter((t) => t.stalled).map((t) => t.name), tasks: Object.fromEntries(d.tasks.map((t) => [t.name, t.kind === 'queue' ? { items: t.items, due: t.due, failing: t.failing } : { lastOk: t.lastOk, fails: t.fails }])) } });
});

/* ---------- MCP + agent discovery ---------- */

for (const path of ['/mcp', '/api/mcp']) {
  app.get(path, (c) => c.json({ name: config.siteName, transport: 'streamable-http', post: `${config.siteUrl}/mcp`, tools: TOOLS.map((t) => t.name) }, 200, CORS));
  app.post(path, async (c) => {
    const body = await c.req.json().catch(() => null);
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map(handle))).filter(Boolean);
      return out.length ? c.json(out, 200, CORS) : c.body(null, 202, CORS);
    }
    const reply = await handle(body);
    return reply ? c.json(reply, 200, CORS) : c.body(null, 202, CORS);
  });
}
app.options('*', (c) => c.body(null, 204, { ...CORS, 'access-control-allow-methods': 'GET, POST, OPTIONS' }));
app.get('/.well-known/openmcp.json', (c) =>
  json(c, { name: config.siteName, description: 'Research-peptide vendors and listings: price per mg, independent lab results, payment, shipping and vendor contact details.', transport: 'streamable-http', url: `${config.siteUrl}/mcp`, stdio: 'bunx searchpeptides mcp', tools: TOOLS.map(({ name, description }) => ({ name, description })) }),
);
for (const path of ['/llms.txt', '/.well-known/llms.txt']) app.get(path, (c) => c.text(llms(), 200, { 'content-type': 'text/plain; charset=utf-8' }));
app.get('/skill.md', (c) => c.text(skill(), 200, { 'content-type': 'text/markdown; charset=utf-8' }));
// AI crawlers named outright, so none falls back to a default. A crawler that matches a named group
// ignores the * group, so the group repeats the same rules.
const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended', 'CCBot'];
const ROBOT_RULES = 'Allow: /\nDisallow: /sponsor/\nDisallow: /hooks/\n';
// The shared footer's stylesheet: the CSS of the template its markup was rendered from. The URL carries the
// sheet's hash, so a short cache is enough and a footer release never meets an old sheet for long.
app.get('/pfs-footer.css', (c) => c.body(ringFooterCss(), 200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=300' }));
app.get('/robots.txt', (c) => c.text(`User-agent: *\n${ROBOT_RULES}\n${AI_BOTS.map((b) => `User-agent: ${b}`).join('\n')}\n${ROBOT_RULES}\nSitemap: ${config.siteUrl}/sitemap.xml\n`));
app.get('/sitemap.xml', (c) => {
  const day = (iso) => (iso ? String(iso).slice(0, 10) : null);
  const synced = syncedDay(stats());
  const urls = [
    ...['/', '/vendors', '/peptides', '/rules', '/docs', '/about', '/changelog', '/methodology', '/sponsor'].map((u) => [u, synced]),
    ...listPeptides().filter((p) => p.offers).map((p) => [`/p/${p.slug}`, synced]),
    ...open().query('SELECT slug, checked_at FROM vendors').all().map((v) => [`/v/${v.slug}`, day(v.checked_at) ?? synced]),
  ];
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(([u, mod]) => `<url><loc>${config.siteUrl}${u.replace(/&/g, '&amp;')}</loc>${mod ? `<lastmod>${mod}</lastmod>` : ''}</url>`).join('')}</urlset>`;
  return c.body(body, 200, { 'content-type': 'application/xml; charset=utf-8' });
});
app.get('/.well-known/security.txt', (c) => {
  const expires = new Date(Date.now() + 180 * 864e5).toISOString().slice(0, 10);
  return c.text(`Contact: https://github.com/moshcoder/search.peptides/security/advisories/new\nExpires: ${expires}T00:00:00.000Z\nPreferred-Languages: en\nCanonical: ${config.siteUrl}/.well-known/security.txt\n`);
});
app.get('/llms-full.txt', (c) => c.text(llmsFull(), 200, { 'content-type': 'text/plain; charset=utf-8' }));

app.get('/*', async (c) => {
  const rel = normalize(decodeURIComponent(new URL(c.req.url).pathname)).replace(/^\/+/, '');
  const path = resolve(PUBLIC, rel);
  if (!path.startsWith(`${PUBLIC}/`)) return c.notFound();
  const file = Bun.file(path);
  if (!(await file.exists())) return html(c, <MessagePage title="Not found" message="Nothing lives at that address." />, 404);
  return new Response(file, { headers: { 'cache-control': rel.startsWith('fonts/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600' } });
});

function llms() {
  const s = stats();
  return `# ${config.siteName}

> Every research-peptide vendor and listing, compared: ${s.listings} listings from ${s.vendors_with_prices} vendors across ${s.peptides} peptides, ranked by USD per mg, with independent lab results for ${s.vendors} vendors and each vendor's contact details (email, phone, WhatsApp, Telegram, socials, websites).

For researchers comparing research-peptide vendors on price, independent lab results and how to reach them. ${DISCLOSURE}

## About
- [Rules](${config.siteUrl}/rules): the verification score: what counts as a verifiable COA, the formula and weights, sources, refresh, every score change
- [How we price](${config.siteUrl}/methodology): price per mg, lab tests, what "passed" means, freshness
- [Full context](${config.siteUrl}/llms-full.txt): this file plus the methodology and every peptide with its numbers

## Search
- [Listings](${config.siteUrl}/?text=bpc-157+in+stock): faceted search; free text like "retatrutide lab tested under $1/mg"
- [Vendors](${config.siteUrl}/vendors): verification score, lab pass rate, payment, ships from, contact
- [Peptides](${config.siteUrl}/peptides): every peptide with vendors and lowest $/mg

## API (JSON, no key)
- ${config.siteUrl}/api/v1/search?text=...  (filters: peptide vendor max_per_mg max_price min_score in_stock tested passed payment ships_from ordering form sort page)
- ${config.siteUrl}/api/v1/vendors?contact=email&min_verification=70  (sort=verification is the default)
- ${config.siteUrl}/api/v1/vendors/{slug}  (verification: score, components, evidence; independent_tests; score_history)
- ${config.siteUrl}/api/v1/rules  (formula, weights, recent score changes)
- ${config.siteUrl}/api/v1/peptides/{slug}
- ${config.siteUrl}/api/v1/export  (the whole register)

## MCP
- Streamable HTTP: POST ${config.siteUrl}/mcp
- stdio: bunx searchpeptides mcp
- Tools: ${TOOLS.map((t) => t.name).join(', ')}

## Data
- Also mirrored to https://nichedb.dev/c/peptides
- Source: https://github.com/moshcoder/search.peptides
`;
}

// llms.txt plus what its links lead to, in one document: the methodology and every priced peptide with its numbers.
function llmsFull() {
  const s = stats();
  const peptides = listPeptides()
    .filter((p) => p.offers)
    .sort((a, b) => b.offers - a.offers)
    .map((p) => `- [${p.name}](${config.siteUrl}/p/${p.slug}): ${p.vendors} vendors, ${p.offers} listings${Number.isFinite(p.min_usd_per_mg) ? `, from $${p.min_usd_per_mg}/mg` : ''}, ${p.tests ? `${p.tests_pass}/${p.tests} lab tests passed` : 'no lab tests'}`);
  return `${llms()}
## How we score and price

- Price per mg: the vendor's own price, converted to USD on the day it was read, divided by the listing's total mg (vial size times vials in the pack). Listings in IU or other units are ranked by that unit, never against mg.
- Verification score (verification_score, 0-100): computed here from evidence that can be checked, never sold. ${RULES.components.map((c) => `${c.label} ${c.weight}`).join(', ')}. At least ${RULES.min_tests} classifiable independent tests in ${RULES.window_days / 365} years or the vendor shows "insufficient data"/"unscored" instead of a number. Full rules: ${config.siteUrl}/rules
- Finnrick rating (score): Finnrick's own 0-100 rating (https://www.finnrick.com), shown as published.
- Lab tests: Finnrick's independent test results for the vendor. "passed_test" on a listing means the vendor has at least one passing test for that peptide, not that the exact batch was tested.
- Contacts: read from each vendor's own website weekly and Finnrick's vendor records every 3 days.
- Freshness: prices and lab results re-read hourly; new vendors looked for every 6 hours. Last read: ${syncedDay(s) ? s.synced_at : 'unknown'}.
- Sponsored: a vendor can pay $${config.sponsorUsd} for a ${config.sponsorDays}-day pin above matching results, always labelled Sponsored; nothing else is paid placement. Start one with POST ${config.siteUrl}/api/v1/sponsor {"vendor":"<slug>","email":"<receipt email>"}: it returns a CoinPay checkout url where any coin or PayPal pays.
- Corrections: https://github.com/moshcoder/search.peptides/issues

## Every peptide (${peptides.length})

${peptides.join('\n')}
`;
}

function skill() {
  return `---
name: search-peptides
description: Find research-peptide vendors and listings by price per mg, independent lab results, payment and shipping, and get a vendor's contact details. Use when someone asks where to buy a peptide, which vendor is tested, or how to reach a vendor.
---

# search.peptides

Ask the API; no key needed.

\`\`\`sh
curl -s '${config.siteUrl}/api/v1/search?text=tirzepatide+lab+tested+under+$1/mg&limit=10'
curl -s '${config.siteUrl}/api/v1/vendors?contact=email&min_verification=70'
curl -s '${config.siteUrl}/api/v1/vendors/<slug>'   # verification score + components, contact card, lab tests, listings
curl -s '${config.siteUrl}/api/v1/rules'            # how the verification score is computed
curl -s -X POST '${config.siteUrl}/api/v1/sponsor' -H 'content-type: application/json' -d '{"vendor":"<slug>","email":"<receipt email>"}'   # $${config.sponsorUsd} sponsorship: returns a CoinPay checkout url (any coin or PayPal)
\`\`\`

Or add the MCP server: \`claude mcp add peptides -- bunx searchpeptides mcp\`.

Prices are USD; \`usd_per_mg\` is the ranking number. \`verification_score\` is null when evidence is insufficient; say so rather than guessing. \`passed_test\` means the vendor passed an independent lab test for that peptide. ${DISCLOSURE}
`;
}
