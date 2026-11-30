export type CatalogProduct = {
  id: string;
  name: string;
  unit: string;
  currentPrice: { toString(): string } | number | string;
};

/**
 * Match a customer's item name to a catalog product (exact, contains, token overlap).
 */
export function matchCatalogProduct(
  itemName: string,
  products: CatalogProduct[],
): CatalogProduct | null {
  const needle = itemName.trim().toLowerCase();
  if (!needle || products.length === 0) return null;

  const normalized = products.map((p) => ({
    product: p,
    key: p.name.trim().toLowerCase(),
  }));

  const exact = normalized.find((p) => p.key === needle);
  if (exact) return exact.product;

  const contains = normalized.find(
    (p) => p.key.includes(needle) || needle.includes(p.key),
  );
  if (contains) return contains.product;

  const tokens = needle.split(/\s+/).filter((t) => t.length > 2);
  if (tokens.length === 0) return null;

  let best: { product: CatalogProduct; score: number } | null = null;
  for (const { product, key } of normalized) {
    const score = tokens.filter((t) => key.includes(t)).length;
    if (score > 0 && (!best || score > best.score)) {
      best = { product, score };
    }
  }
  return best?.product ?? null;
}

/** Letter triples of a name ("rice" → " ri", "ric", "ice", "ce "), for fuzzy comparison. */
function trigrams(text: string): Set<string> {
  const clean = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  const grams = new Set<string>();
  for (let i = 0; i < clean.length - 2; i++) grams.add(clean.slice(i, i + 3));
  return grams;
}

/**
 * The catalog product whose name looks most like `itemName`, for suggesting
 * an alternative when we don't sell what the customer asked for. Compares
 * spelling (letter triples), so "tomatoe" → "Fresh Tomatoes" and
 * "ugu" → "Ugu Leaves". Returns null when nothing is reasonably close.
 */
export function closestCatalogProduct(
  itemName: string,
  products: CatalogProduct[],
  minScore = 0.5,
): CatalogProduct | null {
  const needle = trigrams(itemName);
  if (needle.size === 0) return null;

  let best: { product: CatalogProduct; score: number } | null = null;
  for (const product of products) {
    const words = product.name.toLowerCase().split(/\s+/);
    // Score against the whole name and each word, so a short ask like
    // "ugu" isn't drowned out by a long product name.
    const score = Math.max(
      ...[product.name, ...words].map((candidate) => {
        const grams = trigrams(candidate);
        let shared = 0;
        for (const g of needle) if (grams.has(g)) shared++;
        return (2 * shared) / (needle.size + grams.size);
      }),
    );
    if (score >= minScore && (!best || score > best.score)) {
      best = { product, score };
    }
  }
  return best?.product ?? null;
}
