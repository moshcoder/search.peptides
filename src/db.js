import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';

/**
 * One SQLite file. vendors, offers (one row per product size a vendor lists),
 * lab tests and per-peptide ratings come from the sync; vendor_contacts from enrich.js
 * (a sync never touches it); sponsors and meta are ours. A vendor's origin is 'register',
 * 'finnrick' (src/discover.js) or 'submitted' (listed on request, src/submitted.js).
 */
let db = null;

export function open(path = config.dbPath) {
  if (db) return db;
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  db = new Database(path, { create: true });
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

export function close() {
  db?.close();
  db = null;
}

function migrate(d) {
  d.exec(`
    CREATE TABLE IF NOT EXISTS vendors (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      website TEXT,
      shop_url TEXT,
      location TEXT,
      country TEXT,
      score INTEGER,
      rank INTEGER,
      tests INTEGER NOT NULL DEFAULT 0,
      tests_pass INTEGER NOT NULL DEFAULT 0,
      tests_fail INTEGER NOT NULL DEFAULT 0,
      latest_test TEXT,
      cost_per_mg REAL,
      ordering TEXT,
      ordering_evidence TEXT,
      payments TEXT NOT NULL DEFAULT '[]',
      payments_raw TEXT NOT NULL DEFAULT '[]',
      ships_from TEXT NOT NULL DEFAULT '[]',
      ships_to TEXT,
      shipping TEXT NOT NULL DEFAULT '[]',
      min_order TEXT,
      discounts TEXT NOT NULL DEFAULT '[]',
      coupons TEXT NOT NULL DEFAULT '[]',
      contacts TEXT NOT NULL DEFAULT '[]',
      terms_source TEXT,
      notes TEXT,
      offers INTEGER NOT NULL DEFAULT 0,
      peptides INTEGER NOT NULL DEFAULT 0,
      min_usd_per_mg REAL,
      checked_at TEXT,
      origin TEXT NOT NULL DEFAULT 'register',
      status TEXT
    );
    CREATE TABLE IF NOT EXISTS offers (
      id INTEGER PRIMARY KEY,
      vendor TEXT NOT NULL,
      peptide TEXT NOT NULL,
      peptide_slug TEXT NOT NULL,
      name TEXT,
      form TEXT,
      unit TEXT,
      amount REAL,
      pack_qty INTEGER,
      price REAL,
      currency TEXT,
      price_usd REAL,
      total_mg REAL,
      usd_per_mg REAL,
      usd_per_unit REAL,
      in_stock INTEGER,
      url TEXT,
      blend TEXT
    );
    CREATE INDEX IF NOT EXISTS offers_vendor ON offers(vendor);
    CREATE INDEX IF NOT EXISTS offers_peptide ON offers(peptide_slug);
    CREATE TABLE IF NOT EXISTS lab_tests (
      vendor TEXT NOT NULL,
      peptide TEXT NOT NULL,
      peptide_slug TEXT NOT NULL,
      tested_on TEXT,
      result TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS lab_tests_vendor ON lab_tests(vendor);
    CREATE INDEX IF NOT EXISTS lab_tests_peptide ON lab_tests(peptide_slug);
    CREATE TABLE IF NOT EXISTS ratings (
      vendor TEXT NOT NULL,
      peptide TEXT NOT NULL,
      peptide_slug TEXT NOT NULL,
      rating INTEGER,
      n_tests INTEGER,
      cost_per_mg REAL
    );
    CREATE INDEX IF NOT EXISTS ratings_peptide ON ratings(peptide_slug);
    CREATE TABLE IF NOT EXISTS sponsors (
      ref TEXT PRIMARY KEY,
      vendor TEXT NOT NULL,
      email TEXT,
      usd REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      paid_at TEXT,
      until TEXT
    );
    CREATE TABLE IF NOT EXISTS vendor_contacts (
      vendor TEXT NOT NULL,
      kind TEXT NOT NULL,
      value TEXT NOT NULL,
      source TEXT,
      found_at TEXT NOT NULL,
      PRIMARY KEY (vendor, kind, value)
    );
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    -- The verification score's evidence (src/finnrick.js) and the score itself (src/score.js).
    CREATE TABLE IF NOT EXISTS finnrick_tests (
      record_id TEXT PRIMARY KEY,
      vendor TEXT NOT NULL,
      peptide TEXT,
      peptide_slug TEXT,
      tested_on TEXT,
      classifiable INTEGER NOT NULL DEFAULT 0,
      passed INTEGER,
      reasons TEXT NOT NULL DEFAULT '[]',
      purity TEXT,
      deviation TEXT,
      identity TEXT,
      test_type TEXT,
      batch TEXT,
      lab_name TEXT,
      lab_code TEXT,
      coa INTEGER NOT NULL DEFAULT 0,
      sent_by TEXT,
      label TEXT,
      seen_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS finnrick_tests_vendor ON finnrick_tests(vendor, tested_on);
    CREATE TABLE IF NOT EXISTS finnrick_ratings (
      vendor TEXT PRIMARY KEY,
      rating REAL,
      observed REAL,
      classifiable INTEGER,
      pass INTEGER,
      fail INTEGER,
      rank INTEGER,
      classifier TEXT,
      scored_on TEXT,
      seen_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vendor_scores (
      vendor TEXT PRIMARY KEY,
      score INTEGER,
      status TEXT NOT NULL,
      rules_version INTEGER NOT NULL,
      components TEXT NOT NULL,
      computed_at TEXT NOT NULL,
      verified_at TEXT,
      changed_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS score_log (
      id INTEGER PRIMARY KEY,
      vendor TEXT NOT NULL,
      at TEXT NOT NULL,
      old_score INTEGER,
      new_score INTEGER,
      old_status TEXT,
      new_status TEXT NOT NULL,
      rules_version INTEGER NOT NULL,
      why TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS score_log_vendor ON score_log(vendor, at);
    CREATE INDEX IF NOT EXISTS score_log_at ON score_log(at);
  `);
  // Columns added after the first release: a database made before them gets them here.
  const have = new Set(d.query('PRAGMA table_info(vendors)').all().map((c) => c.name));
  if (!have.has('origin')) d.exec("ALTER TABLE vendors ADD COLUMN origin TEXT NOT NULL DEFAULT 'register'");
  if (!have.has('status')) d.exec('ALTER TABLE vendors ADD COLUMN status TEXT');
  // Listings come from the register or, since 2026-10-19, straight from the vendor's own shop (src/shops.js).
  const offerCols = new Set(d.query('PRAGMA table_info(offers)').all().map((c) => c.name));
  if (!offerCols.has('origin')) d.exec("ALTER TABLE offers ADD COLUMN origin TEXT NOT NULL DEFAULT 'register'");
  if (!offerCols.has('checked_at')) d.exec('ALTER TABLE offers ADD COLUMN checked_at TEXT');
  d.exec('CREATE INDEX IF NOT EXISTS offers_origin ON offers(vendor, origin)');
  // Since 2026-10-21 a sponsorship is a CoinPay hosted checkout session; the webhook settles by its id.
  const sponsorCols = new Set(d.query('PRAGMA table_info(sponsors)').all().map((c) => c.name));
  if (!sponsorCols.has('checkout_session_id')) d.exec('ALTER TABLE sponsors ADD COLUMN checkout_session_id TEXT');
  if (!sponsorCols.has('payment_id')) d.exec('ALTER TABLE sponsors ADD COLUMN payment_id TEXT');
  d.exec('CREATE UNIQUE INDEX IF NOT EXISTS sponsors_session ON sponsors(checkout_session_id) WHERE checkout_session_id IS NOT NULL');
  // Contacts from the first crawler carry a bare source; they came from vendors' own sites, so they join that set.
  d.exec("UPDATE vendor_contacts SET source = 'site:' || coalesce(source, '') WHERE source IS NULL OR (source NOT LIKE 'site%' AND source NOT LIKE 'finnrick%' AND source NOT LIKE 'submitted%')");
}

export function getMeta(key) {
  return open().query('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null;
}
export function setMeta(key, value) {
  open()
    .query('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}
