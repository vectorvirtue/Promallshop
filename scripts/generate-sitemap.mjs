/**
 * Generates public/sitemap.xml with every crawlable URL on promallshop.com:
 * - static pages
 * - shop category pages  /shop/<category_slug>
 * - subcategory pages    /shop/<category_slug>/<subcategory_slug>
 * - partner pages        /partners/<brand_slug>
 * - product pages        /product/<name-slug>-<id>.html
 *
 * Data is pulled live from the public APIs at generation time, so the sitemap
 * always reflects the current catalog. Run via `npm run sitemap` (also part of
 * `npm run build` before Vite copies public/ into dist/).
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = process.cwd();
const OUT = path.join(ROOT, 'public', 'sitemap.xml');
const SITE = 'https://promallshop.com';

const API_BASE =
  process.env.VITE_PUBLIC_API_URL || 'https://protrackapi.casdnet.com/promall/api';
const COMBINED_URL =
  process.env.VITE_PROMALL_COMBINED_URL ||
  'https://manager.promallshop.com/proxy/combined/promallshop/';

async function getJson(url) {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`${url} failed: ${res.status}`);
  return res.json();
}

/** Same slug logic as src/lib/slugs.ts generateProductSlug */
function productSlug(name, id) {
  const slug = String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${slug}-${id}`;
}

function slugifyRoute(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

async function fetchAll() {
  const [grouped, subgrouped, combined] = await Promise.all([
    getJson(`${API_BASE}/products/grouped`),
    getJson(`${API_BASE}/subcategories/grouped`),
    getJson(COMBINED_URL),
  ]);

  const categories = Array.isArray(grouped.data) ? grouped.data : [];
  const subGroups = Array.isArray(subgrouped.data) ? subgrouped.data : [];
  const brands = Array.isArray(combined.brands) ? combined.brands : [];

  return { categories, subGroups, brands };
}

function collectProducts(categories) {
  const seen = new Set();
  const products = [];
  for (const cat of categories) {
    for (const p of cat.products || []) {
      if (!p || !p.name || !p.id) continue;
      if (seen.has(p.id)) continue;
      if (Number(p.is_deleted) === 1) continue;
      if (Number(p.show_product) === 0 || Number(p.show_on_promall) === 0) continue;
      seen.add(p.id);
      products.push(p);
    }
  }
  return products;
}

function xmlEscape(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function toIsoDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

function urlEntry(loc, { changefreq = 'weekly', priority = 0.5, lastmod = null } = {}) {
  const lm = lastmod ? `\n    <lastmod>${lastmod}</lastmod>` : '';
  return `  <url>\n    <loc>${xmlEscape(loc)}</loc>${lm}\n    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
}

async function main() {
  console.log('Fetching catalog data...');
  const { categories, subGroups, brands } = await fetchAll();

  const entries = [];

  /* ── static pages ── */
  const staticPages = [
    ['/', 'daily', '1.0'],
    ['/shop', 'daily', '0.9'],
    ['/about-us', 'monthly', '0.6'],
    ['/contact', 'monthly', '0.6'],
    ['/faqs', 'monthly', '0.5'],
    ['/track-order', 'weekly', '0.5'],
    ['/become-an-affiliate', 'monthly', '0.6'],
    ['/events', 'weekly', '0.6'],
    ['/terms-of-use', 'yearly', '0.3'],
    ['/privacy-policy', 'yearly', '0.3'],
  ];
  for (const [route, freq, prio] of staticPages) {
    entries.push(urlEntry(`${SITE}${route}`, { changefreq: freq, priority: prio }));
  }

  /* ── shop categories ── */
  for (const cat of categories) {
    const slug = cat.category_slug || slugifyRoute(cat.category_name);
    if (!slug) continue;
    entries.push(
      urlEntry(`${SITE}/shop/${slug}`, {
        changefreq: 'daily',
        priority: '0.8',
      })
    );
  }

  /* ── subcategory pages ── */
  for (const group of subGroups) {
    const catSlug = group.category_slug || slugifyRoute(group.category_name);
    if (!catSlug) continue;
    for (const sub of group.subcategories || []) {
      if (Number(sub.active) === 0 || !sub.slug) continue;
      entries.push(
        urlEntry(`${SITE}/shop/${catSlug}/${sub.slug}`, {
          changefreq: 'weekly',
          priority: '0.7',
        })
      );
    }
  }

  /* ── partner pages ── */
  for (const brand of brands) {
    if (!brand.slug) continue;
    const slug = String(brand.slug).replace(/\/+$/, '');
    if (!slug || slug === '.' || slug === '..') continue;
    entries.push(
      urlEntry(`${SITE}/partners/${slug}`, {
        changefreq: 'monthly',
        priority: '0.6',
      })
    );
  }

  /* ── product pages ── */
  const products = collectProducts(categories);
  for (const p of products) {
    const slug = productSlug(p.name, p.id);
    const lastmod = toIsoDate(p.updated_at || p.last_updated || p.date_added);
    entries.push(
      urlEntry(`${SITE}/product/${slug}.html`, {
        changefreq: 'weekly',
        priority: '0.6',
        lastmod,
      })
    );
  }

  const seenLoc = new Set();
  const unique = entries.filter(e => {
    const loc = e.match(/<loc>(.*?)<\/loc>/)[1];
    if (seenLoc.has(loc)) return false;
    seenLoc.add(loc);
    return true;
  });

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${unique.join('\n')}\n</urlset>\n`;

  await writeFile(OUT, xml, 'utf8');

  const counts = {
    static: staticPages.length,
    categories: categories.length,
    subcategories: subGroups.reduce((n, g) => n + (g.subcategories || []).length, 0),
    partners: brands.length,
    products: products.length,
  };
  console.log(`Sitemap written to ${OUT}`);
  console.log(`Total URLs: ${unique.length}`, JSON.stringify(counts));
}

main().catch(error => {
  console.error('Sitemap generation failed:', error);
  process.exit(1);
});
