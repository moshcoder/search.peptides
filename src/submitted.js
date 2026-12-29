import { readFileSync } from 'node:fs';
import { locationCountry, slugify } from './core/normalize.js';
import { open } from './db.js';
import { crawlable, saveContacts } from './enrich.js';

/**
 * Vendors listed on request: a shop that asked to be added (an issue on the repository,
 * as /about says) and that neither the price register nor Finnrick's vendor list carries.
 * data/vendors.json is the whole list and is reviewed like code. An entry is a name, the
 * shop's own website and where the request was made; nothing else is taken on the shop's
 * word. Its row has origin 'submitted' and starts unscored: prices come from its own shop
 * feed (shop-prices), contacts from its own pages (site-contacts) and a verification score
 * only from independent tests, exactly as for every other vendor.
 *
 * A submitted row yields to the automatic sources. When the register or Finnrick carries
 * the same slug or the same website, that row is the vendor and the submitted one goes.
 * Taking an entry out of the file takes the vendor off the site.
 */
const LIST = new URL('../data/vendors.json', import.meta.url);
const ORIGIN = 'submitted';

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
};

/** The file's entries, checked. Pure; throws on the first entry that is not usable. */
export function submittedRows(list) {
  if (!Array.isArray(list)) throw new Error('data/vendors.json must be an array');
  const slugs = new Set();
  const hosts = new Set();
  return list.map((e, i) => {
    const at = `data/vendors.json entry ${i + 1}${e?.slug ? ` (${e.slug})` : ''}`;
    const slug = String(e?.slug ?? '');
    const name = String(e?.name ?? '').trim();
    const website = String(e?.website ?? '').trim();
    if (!slug || slug !== slugify(slug)) throw new Error(`${at}: slug must be lowercase letters, digits and dashes`);
    if (!name) throw new Error(`${at}: name is missing`);
    // The shop's own site: a marketplace page or a social profile cannot be read for prices or contacts.
    if (!/^https?:\/\//.test(website) || !crawlable({ website })) throw new Error(`${at}: website must be the shop's own http(s) address`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(e?.added ?? ''))) throw new Error(`${at}: added must be a YYYY-MM-DD date`);
    if (e.ref !== undefined && !/^https:\/\//.test(String(e.ref))) throw new Error(`${at}: ref must be an https link to the request`);
    const host = hostOf(website);
    if (slugs.has(slug)) throw new Error(`${at}: slug is listed twice`);
    if (hosts.has(host)) throw new Error(`${at}: ${host} is listed twice`);
    slugs.add(slug);
    hosts.add(host);
    const location = e.location ? String(e.location).trim() : null;
    return {
      slug,
      name,
      website,
      location,
      country: locationCountry(location),
      notes: `Listed on ${e.added} at the shop’s request${e.ref ? ` (${e.ref})` : ''}. It was in neither the price register nor Finnrick’s vendor list.`,
      checked_at: `${e.added}T00:00:00.000Z`,
    };
  });
}

/**
 * Make the vendors table agree with the list. Returns what changed:
 * { listed, added, updated, yielded: [{ slug, to }], removed }.
 */
export function saveSubmitted(rows) {
  const db = open();
  const all = db.query('SELECT slug, name, website, shop_url, location, notes, origin FROM vendors').all();
  const bySlug = new Map(all.map((v) => [v.slug, v]));
  const owner = new Map();
  for (const v of all) {
    if (v.origin === ORIGIN) continue;
    for (const u of [v.website, v.shop_url]) {
      const h = hostOf(u);
      if (h && !owner.has(h)) owner.set(h, v.slug);
    }
  }
  const add = db.query(`INSERT INTO vendors (slug, name, website, location, country, notes, origin, checked_at) VALUES (?, ?, ?, ?, ?, ?, '${ORIGIN}', ?)`);
  // A location the file does not give is left to whatever has filled it in since.
  const set = db.query(`UPDATE vendors SET name = ?, website = ?, location = coalesce(?, location), country = coalesce(?, country), notes = ? WHERE slug = ? AND origin = '${ORIGIN}'`);
  const drop = [
    db.query(`DELETE FROM vendors WHERE slug = ? AND origin = '${ORIGIN}'`),
    db.query("DELETE FROM offers WHERE vendor = ? AND origin = 'shop'"),
    db.query('DELETE FROM vendor_contacts WHERE vendor = ?'),
    db.query('DELETE FROM vendor_scores WHERE vendor = ?'),
  ];
  const out = { listed: rows.length, added: [], updated: [], yielded: [], removed: [] };
  const keep = new Set();
  db.transaction(() => {
    for (const r of rows) {
      const have = bySlug.get(r.slug);
      const to = have && have.origin !== ORIGIN ? have.slug : owner.get(hostOf(r.website));
      if (to) {
        out.yielded.push({ slug: r.slug, to });
        continue;
      }
      keep.add(r.slug);
      const site = [{ kind: 'website', value: r.website }];
      if (!have) {
        add.run(r.slug, r.name, r.website, r.location, r.country, r.notes, r.checked_at);
        // The site link shows at once, whether or not the shop lets the contact reader in.
        saveContacts(r.slug, ORIGIN, site);
        out.added.push(r.slug);
      } else if (have.name !== r.name || have.website !== r.website || have.notes !== r.notes || (r.location && have.location !== r.location)) {
        set.run(r.name, r.website, r.location, r.country, r.notes, r.slug);
        if (have.website !== r.website) saveContacts(r.slug, ORIGIN, site);
        out.updated.push(r.slug);
      }
    }
    for (const v of all) {
      if (v.origin !== ORIGIN || keep.has(v.slug)) continue;
      for (const q of drop) q.run(v.slug);
      out.removed.push(v.slug);
    }
  })();
  return out;
}

/**
 * Read the list and apply it: at boot and after every register sync. A file that cannot
 * be read changes nothing (the vendors already listed stay) and says why.
 */
export function applySubmitted(file = LIST) {
  try {
    const r = saveSubmitted(submittedRows(JSON.parse(readFileSync(file, 'utf8'))));
    const did = [
      r.added.length ? `added ${r.added.join(', ')}` : '',
      r.updated.length ? `updated ${r.updated.join(', ')}` : '',
      r.removed.length ? `removed ${r.removed.join(', ')}` : '',
      ...r.yielded.map((y) => `${y.slug} is carried as ${y.to}`),
    ].filter(Boolean);
    if (did.length) console.log(`[submitted] ${did.join('; ')}`);
    return r;
  } catch (err) {
    console.error(`[submitted] ${err.message}`);
    return null;
  }
}
