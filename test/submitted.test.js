import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { open } from '../src/db.js';
import { finnrickRows, saveDiscovered } from '../src/discover.js';
import { saveContacts } from '../src/enrich.js';
import { getVendor, invalidate } from '../src/service.js';
import { applySubmitted, saveSubmitted, submittedRows } from '../src/submitted.js';
import { loadSnapshotIfEmpty, transform, write } from '../src/sync.js';

const ENTRY = { slug: 'acme-research', name: 'Acme Research', website: 'https://www.acme-research.example/', added: '2026-12-29', ref: 'https://github.com/moshcoder/search.peptides/issues/1' };
const row = (slug) => open().query('SELECT name, website, origin, location, country, tests, notes, checked_at FROM vendors WHERE slug = ?').get(slug);
const contacts = (slug) => open().query('SELECT kind, value, source FROM vendor_contacts WHERE vendor = ? ORDER BY kind, value').all(slug);
const REGISTER = { vendors: [{ slug: 'reg-one', name: 'Register One', website: 'https://reg-one.example/' }], products: [] };

// The test files share one in-memory database: start from the snapshot register and leave nothing of ours behind.
const reset = () => {
  open().exec("DELETE FROM vendors WHERE origin = 'submitted'; DELETE FROM vendors WHERE slug IN ('acme-research', 'acme-elsewhere', 'reg-one'); DELETE FROM vendor_contacts WHERE vendor IN ('acme-research', 'acme-elsewhere'); DELETE FROM offers WHERE vendor = 'acme-research';");
  loadSnapshotIfEmpty();
  invalidate();
};
beforeEach(reset);
afterAll(reset);

describe('the list of vendors listed on request', () => {
  test('the file in the repository is usable, and carries Fine Research Peptides', () => {
    const rows = submittedRows(JSON.parse(readFileSync(new URL('../data/vendors.json', import.meta.url), 'utf8')));
    const v = rows.find((r) => r.slug === 'fine-research-peptides');
    expect(v.name).toBe('Fine Research Peptides');
    expect(v.website).toBe('https://fineresearchpeptides.com/');
    expect(v.notes).toContain('issues/42');
  });

  test('an entry is a slug, a name, the shop’s own site and a date; anything else is refused', () => {
    expect(submittedRows([ENTRY])[0]).toEqual({
      slug: 'acme-research',
      name: 'Acme Research',
      website: 'https://www.acme-research.example/',
      location: null,
      country: null,
      notes: 'Listed on 2026-12-29 at the shop’s request (https://github.com/moshcoder/search.peptides/issues/1). It was in neither the price register nor Finnrick’s vendor list.',
      checked_at: '2026-12-29T00:00:00.000Z',
    });
    expect(submittedRows([{ ...ENTRY, location: 'Austin, United States' }])[0].country).toBe('US');
    expect(() => submittedRows({})).toThrow(/array/);
    expect(() => submittedRows([{ ...ENTRY, slug: 'Acme Research' }])).toThrow(/slug/);
    expect(() => submittedRows([{ ...ENTRY, name: ' ' }])).toThrow(/name/);
    expect(() => submittedRows([{ ...ENTRY, website: 'acme-research.example' }])).toThrow(/website/);
    // A marketplace page or a social profile is not a shop we can read.
    expect(() => submittedRows([{ ...ENTRY, website: 'https://www.alibaba.com/acme' }])).toThrow(/website/);
    expect(() => submittedRows([{ ...ENTRY, website: 'https://t.me/acme' }])).toThrow(/website/);
    expect(() => submittedRows([{ ...ENTRY, added: 'today' }])).toThrow(/added/);
    expect(() => submittedRows([{ ...ENTRY, ref: 'issue 1' }])).toThrow(/ref/);
    expect(() => submittedRows([ENTRY, ENTRY])).toThrow(/twice/);
    expect(() => submittedRows([ENTRY, { ...ENTRY, slug: 'acme-two', website: 'https://acme-research.example/shop' }])).toThrow(/twice/);
  });
});

describe('listing a vendor on request', () => {
  test('it is added unscored with its site, once, and shows on every surface', () => {
    const rows = submittedRows([ENTRY]);
    expect(saveSubmitted(rows)).toEqual({ listed: 1, added: ['acme-research'], updated: [], yielded: [], removed: [] });
    expect(row('acme-research')).toEqual({ name: 'Acme Research', website: 'https://www.acme-research.example/', origin: 'submitted', location: null, country: null, tests: 0, notes: rows[0].notes, checked_at: '2026-12-29T00:00:00.000Z' });
    expect(contacts('acme-research')).toEqual([{ kind: 'website', value: 'https://www.acme-research.example', source: 'submitted' }]);
    // Applying the same list again changes nothing.
    expect(saveSubmitted(rows)).toEqual({ listed: 1, added: [], updated: [], yielded: [], removed: [] });
    invalidate();
    const v = getVendor('acme-research');
    expect(v.origin).toBe('submitted');
    expect(v.verification_score).toBeNull();
    expect(v.verification.status).toBe('unscored');
    // No Finnrick page exists for it, so none is linked.
    expect(v.verification.evidence).toBeNull();
    expect(v.offers).toBe(0);
    expect(v.contact.websites).toEqual(['https://www.acme-research.example']);
  });

  test('a register sync keeps it; the file changing updates it; leaving the file removes it', () => {
    saveSubmitted(submittedRows([ENTRY]));
    write(transform(REGISTER), { force: true });
    expect(row('acme-research').origin).toBe('submitted');

    // What the readers found since stays: a location and the contacts from the shop's own pages.
    open().query("UPDATE vendors SET location = 'Austin, TX', country = 'US' WHERE slug = 'acme-research'").run();
    saveContacts('acme-research', 'site', [{ kind: 'email', value: 'hello@acme-research.example', source: 'https://www.acme-research.example/contact' }]);
    expect(saveSubmitted(submittedRows([{ ...ENTRY, name: 'Acme Research Labs' }])).updated).toEqual(['acme-research']);
    expect(row('acme-research')).toMatchObject({ name: 'Acme Research Labs', location: 'Austin, TX', country: 'US', origin: 'submitted' });
    expect(contacts('acme-research').map((c) => c.kind)).toEqual(['email', 'website']);

    open().query("INSERT INTO offers (id, vendor, peptide, peptide_slug, origin) VALUES (990001, 'acme-research', 'BPC-157', 'bpc-157', 'shop')").run();
    expect(saveSubmitted([]).removed).toEqual(['acme-research']);
    expect(row('acme-research')).toBeNull();
    expect(contacts('acme-research')).toEqual([]);
    expect(open().query("SELECT count(*) n FROM offers WHERE vendor = 'acme-research'").get().n).toBe(0);
  });

  test('it yields to a vendor the register or Finnrick carries under the same slug or website', () => {
    // Same website, another slug: the automatic row is the vendor.
    open().query("INSERT INTO vendors (slug, name, website, origin) VALUES ('acme-elsewhere', 'ACME', 'https://acme-research.example/shop', 'finnrick')").run();
    expect(saveSubmitted(submittedRows([ENTRY]))).toEqual({ listed: 1, added: [], updated: [], yielded: [{ slug: 'acme-research', to: 'acme-elsewhere' }], removed: [] });
    expect(row('acme-research')).toBeNull();

    // Listed first, carried later: the submitted row goes.
    open().query("DELETE FROM vendors WHERE slug = 'acme-elsewhere'").run();
    saveSubmitted(submittedRows([ENTRY]));
    open().query("INSERT INTO vendors (slug, name, shop_url, origin) VALUES ('acme-elsewhere', 'ACME', 'https://www.acme-research.example', 'register')").run();
    expect(saveSubmitted(submittedRows([ENTRY]))).toMatchObject({ yielded: [{ slug: 'acme-research', to: 'acme-elsewhere' }], removed: ['acme-research'] });
    expect(row('acme-research')).toBeNull();

    // Same slug: a register row is never touched.
    const known = open().query("SELECT slug, name FROM vendors WHERE origin = 'register' LIMIT 1").get();
    const r = saveSubmitted(submittedRows([{ ...ENTRY, slug: known.slug, website: 'https://somewhere-else.example/' }]));
    expect(r.yielded).toEqual([{ slug: known.slug, to: known.slug }]);
    expect(r.removed).toEqual([]);
    expect(row(known.slug)).toMatchObject({ name: known.name, origin: 'register' });
  });

  test('when Finnrick starts to list it, the row becomes Finnrick’s and keeps its name and site', () => {
    saveSubmitted(submittedRows([ENTRY]));
    const added = saveDiscovered(finnrickRows({ items: [{ slug: 'acme-research', name: 'ACME RESEARCH LLC', contact_url: 'https://other.example/', contact_kind: 'website', location: 'China', test_count: 4, status: 'Trading' }] }));
    expect(added).toBe(0);
    expect(row('acme-research')).toMatchObject({ name: 'Acme Research', website: 'https://www.acme-research.example/', origin: 'finnrick', location: 'China', country: 'CN', tests: 4 });
    expect(saveSubmitted(submittedRows([ENTRY]))).toMatchObject({ added: [], yielded: [{ slug: 'acme-research', to: 'acme-research' }], removed: [] });
    expect(row('acme-research').origin).toBe('finnrick');
  });

  test('a file that cannot be read changes nothing', () => {
    saveSubmitted(submittedRows([ENTRY]));
    const said = console.error;
    console.error = () => {};
    try {
      expect(applySubmitted(new URL('./no-such-file.json', import.meta.url))).toBeNull();
    } finally {
      console.error = said;
    }
    expect(row('acme-research').origin).toBe('submitted');
  });
});
