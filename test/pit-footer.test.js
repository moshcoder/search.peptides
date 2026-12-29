import { expect, test } from 'bun:test';
import { app } from '../src/web/app.jsx';

test('the universal footer is the only footer; no ad at the footer', async () => {
  const res = await app.request('/docs');
  const html = await res.text();
  expect(res.headers.get('content-security-policy')).toContain("style-src 'self'");
  expect(html.match(/<footer/g)?.length).toBe(1);
  expect(html).toContain('class="pfs-footer"');
  expect(html).not.toContain('data-pit-footer');
  expect(html.slice(html.indexOf('<footer'))).not.toContain('data-cp-ad');
});

test('the shared footer carries the ring and publisher badges without inline CSS', async () => {
  const html = await (await app.request('/docs')).text();
  const ring = html.indexOf('class="pfs-footer"');
  expect(ring).toBeGreaterThan(html.indexOf('class="wrap foot"'));
  expect(html).toContain('https://rssamplifier.com/ring/profullstack/next?from=https%3A%2F%2Fsearch.peptides.pit.world%2F');
  expect(html).toContain('href="https://built.indie.pit.world/for?site=https://search.peptides.pit.world/"');
  expect(html).toContain('href="https://pwamart.com/for?site=https://search.peptides.pit.world/"');
  // Only this site's "Featured on" badges are shown; the template carries every fleet site's.
  expect(html).not.toContain('data-pfs-for=');
  // The newsletter form posts to pit.world without the inline script the CSP would refuse.
  const footer = html.slice(ring, html.indexOf('</footer>', ring));
  expect(footer).toContain('<form class="pfs-footer__sub" action="https://pit.world/subscribe" method="post">');
  expect(footer).not.toContain('<script');
  expect((await app.request('/docs')).headers.get('content-security-policy')).toContain("form-action 'self' https://coinpayportal.com https://pit.world;");
  expect(html.slice(ring, html.indexOf('</footer>', ring))).not.toContain('<style');
  expect(html).not.toContain('data-pit-footer');
});

test('the footer’s stylesheet is the CSS of the template its markup came from, served by this site', async () => {
  const { ringFooter, ringFooterCss, ringFooterCssVersion, setRingFooter } = await import('../src/ring-footer.ts');
  const { bundledTemplate, sanitizeCss } = await import('@profullstack/footer');
  const html = await (await app.request('/docs')).text();
  expect(html).toContain(`<link rel="stylesheet" href="/pfs-footer.css?v=${ringFooterCssVersion()}"/>`);
  const res = await app.request('/pfs-footer.css');
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('text/css; charset=utf-8');
  const css = await res.text();
  expect(css).toBe(sanitizeCss(bundledTemplate.css));
  // Every part of the footer the template draws has rules: the hand copy this replaces had none for the strips.
  for (const cls of new Set(html.slice(html.indexOf('<footer')).match(/pfs-footer__(strip|track|badges|links|ring|copy)/g))) expect(css).toContain(`.${cls}`);
  expect(css).not.toMatch(/@import|<|url\(\s*["']?http:/);

  // Markup and stylesheet are swapped together or not at all, and the URL changes with the sheet.
  const before = [ringFooter(), ringFooterCss(), ringFooterCssVersion()];
  expect(setRingFooter('<footer class="pfs-footer">no ring</footer>', '.pfs-footer{color:red}')).toBe(false);
  expect(setRingFooter(before[0], 'body{color:red}')).toBe(false);
  expect(setRingFooter(before[0], undefined)).toBe(false);
  expect([ringFooter(), ringFooterCss(), ringFooterCssVersion()]).toEqual(before);
  expect(setRingFooter(before[0], `${before[1]}.pfs-footer__new{display:block}`)).toBe(true);
  expect(ringFooterCssVersion()).not.toBe(before[2]);
  expect(await (await app.request('/pfs-footer.css')).text()).toContain('.pfs-footer__new');
  expect(setRingFooter(before[0], before[1])).toBe(true);
});
