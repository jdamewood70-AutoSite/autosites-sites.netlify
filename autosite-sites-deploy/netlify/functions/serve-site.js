// netlify/functions/serve-site.js  (UNIFIED — subdomain + path + query)
// ───────────────────────────────────────────────────────────────────────────
// Serves a live customer site from the `sites` table. Resolves the slug from,
// in priority order:
//   1. ?slug=als-toy-barn             (explicit)
//   2. /site/als-toy-barn              (path — the fallback URL)
//   3. als-toy-barn.autosite.website   (SUBDOMAIN — the pretty URL, via Host header)
//
// DEPLOYMENT — this same file runs in TWO places:
//   • On the DEDICATED customer-sites site (claims *.autosite.website), reached
//     by a catch-all rewrite in THAT site's netlify.toml:
//        [[redirects]] from="/*" to="/.netlify/functions/serve-site" status=200 force=true
//     There it reads the slug from the Host header (the subdomain).
//   • On the main autosite-system site, reached by the /site/* redirect, where
//     it reads the slug from the path — the working fallback URL. (Leave that
//     site's netlify.toml as-is; do NOT add the force catch-all there.)
//
// Reserved subdomains (start, dashboard, www, …) never resolve to a slug, so
// the apex/builder/dashboard hosts can't be mistaken for a customer.
//
// Env vars (set on BOTH sites): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
// Optional: SITES_BASE_DOMAIN (defaults to autosite.website)
// ───────────────────────────────────────────────────────────────────────────

const SB_URL = process.env.SUPABASE_URL;
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BASE_DOMAIN = (process.env.SITES_BASE_DOMAIN || 'autosite.website').toLowerCase();

// Subdomains that are NOT customer sites — never resolve these to a slug.
const RESERVED = new Set([
  'www', 'start', 'dashboard', 'app', 'api', 'mail', 'ftp', 'ns1', 'ns2',
  'autoconfig', 'autodiscover', 'cpanel', 'webmail', 'admin', 'staging',
]);

function clean(s) {
  return String(s || '').trim().replace(/^\/+|\/+$/g, '').toLowerCase();
}

function readSlug(event) {
  const qs = event.queryStringParameters || {};

  // 1) explicit query param
  const q = String(qs.slug || '').trim();
  if (q) return { slug: clean(q), from: 'query' };

  // 2) /site/{slug} path
  const p = String(event.path || event.rawUrl || '');
  const pm = p.match(/\/site\/([^/?#]+)/);
  if (pm) {
    let v = pm[1];
    try { v = decodeURIComponent(v); } catch (e) {}
    return { slug: clean(v), from: 'path' };
  }

  // 3) {slug}.autosite.website subdomain (Host header)
  const host = String((event.headers && (event.headers.host || event.headers.Host)) || '')
    .toLowerCase().split(':')[0];
  if (host.endsWith('.' + BASE_DOMAIN) && host !== BASE_DOMAIN) {
    const sub = host.slice(0, host.length - BASE_DOMAIN.length - 1); // strip ".autosite.website"
    const label = sub.split('.')[0]; // left-most label only
    if (label && !RESERVED.has(label)) return { slug: clean(label), from: 'host' };
  }

  return { slug: '', from: 'none' };
}

function page(status, html, noCache) {
  return {
    statusCode: status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': noCache ? 'no-store' : 'public, max-age=60',
    },
    body: html,
  };
}

function notFound(slug) {
  return page(404, `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Site not found</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#1c1a17;color:#faf8f4;
display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center}
.b{max-width:420px;padding:24px}.g{color:#c9a84c}</style></head>
<body><div class="b"><h1 class="g">Not live yet</h1>
<p>This site${slug ? ' (' + slug.replace(/[<>&"]/g, '') + ')' : ''} isn't published yet.
If you just checked out, give it a moment and refresh.</p></div></body></html>`, true);
}

exports.handler = async (event) => {
  const { slug, from } = readSlug(event);
  console.log('serve-site: slug=' + JSON.stringify(slug) + ' from=' + from
    + ' host=' + ((event.headers && (event.headers.host || event.headers.Host)) || '') + ' path=' + (event.path || ''));

  if (!slug) return notFound('');

  try {
    const res = await fetch(
      SB_URL + '/rest/v1/sites?slug=eq.' + encodeURIComponent(slug) + '&select=html&limit=1',
      { headers: { 'apikey': SB_KEY, 'Authorization': 'Bearer ' + SB_KEY } }
    );
    const rows = await res.json().catch(() => []);
    const row = Array.isArray(rows) && rows[0] ? rows[0] : null;

    if (!row || !row.html) {
      console.log('serve-site: no html for slug', slug);
      return notFound(slug);
    }
    return page(200, row.html);
  } catch (err) {
    console.error('serve-site error for slug', slug, '-', (err && err.message) || err);
    return page(500, '<!DOCTYPE html><html><body style="font-family:sans-serif;padding:40px">'
      + 'Temporary error loading this site. Please refresh.</body></html>', true);
  }
};
