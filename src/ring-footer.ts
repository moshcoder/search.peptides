/**
 * The << Profullstack >> webring row and the built.indie badge, from @profullstack/footer.
 * Rendered into the HTML on the server: the ring verifier and built.indie's backlink check
 * read the page and never run script.
 *
 * Pages render synchronously, so the footer is kept as a string: the bundled template at
 * boot, then the @latest template from the CDN, refreshed every 15 minutes (a footer
 * release reaches us with no redeploy). A failed refresh keeps the last good copy.
 *
 * Our CSP allows no inline styles, so the markup is rendered without its <style> and the
 * same template's CSS is served from this site as /pfs-footer.css. The two are always
 * taken from one template and swapped together: a hand copy of the rules in styles.css
 * went stale as soon as a release added markup (badge strips, the directory track) and
 * the footer rendered as an unstyled wall of links.
 */
import { bundledTemplate, latestTemplate, renderFooter, sanitizeCss, siteListings } from '@profullstack/footer'

const OPTIONS = {
  site: 'https://search.peptides.pit.world/',
  name: 'Search Peptides',
  owner: { name: 'Search Peptides', url: 'https://search.peptides.pit.world/' },
  since: 2026,
  css: false,
  links: [
    { label: 'About', href: '/about' },
    { label: 'Contact', href: '/about#contact' },
    { label: 'Scoring rules', href: '/rules' },
    { label: 'How we price', href: '/methodology' },
    { label: 'Sponsor pricing', href: '/sponsor' },
    { label: 'Changelog', href: '/changelog' },
    { label: 'API · CLI · MCP', href: '/docs' },
    { label: 'llms.txt', href: '/llms.txt' },
    { label: 'Privacy', href: '/privacy' },
    { label: 'Terms', href: '/terms' },
    { label: 'Report a correction', href: 'https://github.com/moshcoder/search.peptides/issues' },
    { label: 'Source', href: 'https://github.com/moshcoder/search.peptides' },
  ],
  tagline: 'Independent lab testing and certificate of analysis findings; research information only.',
}

type Template = Parameters<typeof renderFooter>[0]
const render = (template: Template, listings?: unknown) => ({
  // The newsletter form carries an inline script our CSP refuses. Without it the form is a plain
  // POST to pit.world (allowed in form-action), which answers with its own "check your inbox" page.
  html: renderFooter(template, { ...OPTIONS, listings } as Parameters<typeof renderFooter>[1]).replace(/<script\b[\s\S]*?<\/script>/gi, ''),
  css: sanitizeCss(template.css),
})

let html = ''
let css = ''
let cssVersion = ''

/** The footer markup, never empty. */
export function ringFooter(): string {
  return html
}

/** The stylesheet that goes with that markup, served as /pfs-footer.css. */
export function ringFooterCss(): string {
  return css
}

/** Changes with the stylesheet, for its URL: new markup is never paired with a cached old sheet. */
export function ringFooterCssVersion(): string {
  return cssVersion
}

// The footer with its strip of launch directories is ~125 KB of markup (~10 KB compressed).
const MAX_HTML = 256_000
const MAX_CSS = 64_000

/** Accept a rendered footer and its stylesheet together, only when the footer still links the ring. */
export function setRingFooter(next: unknown, nextCss: unknown): boolean {
  if (typeof next !== 'string' || !next.includes('/ring/profullstack') || next.length > MAX_HTML) return false
  if (typeof nextCss !== 'string' || !nextCss.includes('.pfs-footer') || nextCss.length > MAX_CSS) return false
  html = next
  css = nextCss
  cssVersion = Bun.hash(nextCss).toString(36)
  return true
}

{
  const boot = render(bundledTemplate)
  setRingFooter(boot.html, boot.css)
}

export function startRingFooterRefresh(everyMs = 15 * 60_000): () => void {
  const run = () =>
    void Promise.all([latestTemplate(), siteListings(OPTIONS.site)]).then(([template, listings]) => {
      const next = render(template, listings)
      setRingFooter(next.html, next.css)
    }, () => {})
  run()
  const timer = setInterval(run, everyMs)
  ;(timer as { unref?: () => void }).unref?.()
  return () => clearInterval(timer)
}
