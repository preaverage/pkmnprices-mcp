import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { PkmnPricesError, type PkmnPrices } from "@pkmnprices/sdk";
import { z } from "zod";

export const VERSION = "0.1.6";

// Every item in a response's `data` array costs one credit, so list tools
// default to a small page. The model can ask for more when it needs them.
const DEFAULT_LIMIT = 10;

const limit = z
  .number()
  .int()
  .min(1)
  .max(100)
  .optional()
  .describe(`Rows to return, 1 to 100. Default ${DEFAULT_LIMIT}. Each row costs one credit.`);
const page = z.number().int().min(1).optional().describe("Page number, from 1.");
const cursor = z
  .string()
  .optional()
  .describe("The previous response's pagination.next_cursor, to read the next page.");
const currency = z
  .enum(["usd", "eur"])
  .optional()
  .describe("usd for TCGplayer prices, eur for Cardmarket prices (Pro plan and up). Omit for both.");
const period = z
  .string()
  .optional()
  .describe('Window in days, 1 to 365, written as "90d". Default "30d".');
const language = z
  .string()
  .optional()
  .describe("english, japanese, german or spanish. The Free plan returns English cards only.");
const minPrice = z.number().optional().describe("Lowest price to include.");
const maxPrice = z.number().optional().describe("Highest price to include.");
const sort = z
  .enum(["price_asc", "price_desc"])
  .optional()
  .describe("Sort by market price.");
const hasImage = z
  .boolean()
  .optional()
  .describe("Cardmarket only: true for offers with a photo from the seller, false for offers without one.");
const id = (what: string) => z.number().int().positive().describe(`The ${what} id from PkmnPrices.`);

// Drops undefined keys so the SDK never sends `?name=undefined`.
function clean<T extends Record<string, unknown>>(params: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== undefined)
  ) as Partial<T>;
}

function json(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function failure(err: unknown): CallToolResult {
  if (err instanceof PkmnPricesError) {
    const detail: Record<string, unknown> = {
      error: err.code,
      status: err.status,
      message: err.message,
    };
    if (err.docsUrl) detail.docs_url = err.docsUrl;
    if (err.resetsAt) detail.resets_at = err.resetsAt;
    if (err.upgradeUrl) detail.upgrade_url = err.upgradeUrl;
    return { isError: true, content: [{ type: "text", text: JSON.stringify(detail, null, 2) }] };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { isError: true, content: [{ type: "text", text: message }] };
}

async function run(call: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return json(await call());
  } catch (err) {
    return failure(err);
  }
}

// Dropping the filter instead would pass unfiltered offers off as filtered.
const PHOTOS_CARDMARKET_ONLY = new Error(
  "has_image works on Cardmarket only; TCGplayer offers carry no seller photos. Drop it or use marketplace cardmarket."
);

const READ_ONLY = { readOnlyHint: true, openWorldHint: true } as const;

// The API returns cardmarket_url but only an id for TCGplayer, and a model
// asked for a TCGplayer link would otherwise go to card_listings (Pro) for
// one. TCGplayer redirects /product/<id> to the product page, for cards and
// sealed products alike.
type Linkable = { tcg_player_id?: number | null; tcgplayer_url?: string | null };

function addLink<T extends Linkable>(item: T): T {
  if (item.tcgplayer_url !== undefined || item.tcg_player_id == null) return item;
  return { ...item, tcgplayer_url: `https://www.tcgplayer.com/product/${item.tcg_player_id}` };
}

function withLinks<T>(value: T): T {
  const v = value as unknown as { data?: Linkable[] } & Linkable;
  if (Array.isArray(v.data)) return { ...v, data: v.data.map(addLink) } as T;
  return addLink(v) as T;
}

const LINKS =
  " Includes tcgplayer_url and cardmarket_url product links when the product is on that marketplace; use them when asked for a link.";

export function createServer(client: PkmnPrices): McpServer {
  const server = new McpServer({ name: "pkmnprices", version: VERSION });

  server.registerTool(
    "search_cards",
    {
      title: "Search cards",
      description:
        "Find Pokemon TCG cards by name, set, card number, rarity or artist. Returns card ids and basic details without prices; call get_card with an id for prices." +
        LINKS +
        " To find a specific card, combine name with set_id or number (e.g. name \"Charizard ex\", number \"199\").",
      inputSchema: {
        name: z.string().optional().describe("Substring of the card name."),
        set_id: z.number().int().optional().describe("Only cards in this set. Find set ids with search_sets."),
        number: z.string().optional().describe('Card number in its set. Leading zeros are ignored, so "54" finds "054".'),
        rarity: z.string().optional().describe('Exact rarity, e.g. "Special Illustration Rare".'),
        artist: z.string().optional().describe("Substring of the illustrator's name."),
        language,
        currency,
        min_price: minPrice,
        max_price: maxPrice,
        sort,
        limit,
        page,
      },
      annotations: READ_ONLY,
    },
    ({ limit: l, ...rest }) =>
      run(async () => withLinks(await client.cards.list(clean({ ...rest, per_page: l ?? DEFAULT_LIMIT }))))
  );

  server.registerTool(
    "get_card",
    {
      title: "Get card prices",
      description:
        "One card with its current market prices: TCGplayer (USD) and Cardmarket (EUR) by condition and variant. Costs one credit. " +
        "Prices carry a currency field; never convert between USD and EUR." + LINKS,
      inputSchema: { card_id: id("card"), currency },
      annotations: READ_ONLY,
    },
    ({ card_id, currency: c }) => run(async () => withLinks(await client.cards.get(card_id, clean({ currency: c }))))
  );

  server.registerTool(
    "card_price_history",
    {
      title: "Card price history",
      description:
        "Daily market price history for a card, up to 365 days: one row per day, source, condition and variant, with avg, low and high in the row's currency. " +
        "Use it for trends over time; for today's price use get_card, and for what single copies sold for use card_sold_comps. " +
        "Costs one credit per row returned, so ask for the period you need. Pro plan and up.",
      inputSchema: {
        card_id: id("card"),
        period,
        currency,
        condition: z.string().optional().describe('Exact condition, e.g. "Near Mint".'),
        variant: z.string().optional().describe('Exact variant, e.g. "Holofoil".'),
        limit: z.number().int().min(1).max(365).optional().describe("Rows to return, 1 to 365. Default 30."),
      },
      annotations: READ_ONLY,
    },
    ({ card_id, ...rest }) => run(() => client.cards.priceHistory(card_id, clean(rest)))
  );

  server.registerTool(
    "card_sold_comps",
    {
      title: "Sold eBay comps for a card",
      description:
        "Individual sold eBay sales of a card, newest first: title, price, currency, sale type (auction, fixed price or accepted Best Offer), seller country, grader, grade, sold_at and the eBay listing URL. " +
        "Use it for what a graded or raw copy actually sold for; comps are single sales, so summarize them (median, range, dates) rather than quoting one. " +
        "For daily market prices use card_price_history; for copies for sale now use card_listings. " +
        "Costs one credit per sale returned; pass cursor from the previous response to page. Pro plan and up.",
      inputSchema: {
        card_id: id("card"),
        graded: z.boolean().optional().describe("true for graded slabs only, false for raw cards only."),
        grader: z.string().optional().describe("PSA, BGS, CGC, SGC and so on."),
        grade: z.string().optional().describe('e.g. "10" or "9.5".'),
        variant: z.string().optional().describe('Only this printing, e.g. "Holofoil".'),
        period,
        min_price: minPrice,
        max_price: maxPrice,
        limit,
        cursor,
      },
      annotations: READ_ONLY,
    },
    ({ card_id, limit: l, ...rest }) =>
      run(() => client.cards.listings.ebay(card_id, clean({ ...rest, limit: l ?? DEFAULT_LIMIT })))
  );

  server.registerTool(
    "card_listings",
    {
      title: "Live marketplace offers for a card",
      description:
        "Copies for sale right now on TCGplayer (USD) or Cardmarket (EUR), cheapest first: price, condition, language, quantity, seller and seller country, plus shipping on TCGplayer and the seller's comment and photo (image_url, image_thumbnail_url) on Cardmarket. " +
        "Use it for the cheapest available copy or what sellers ask; asks are not sales, so for sold prices use card_sold_comps. " +
        "TCGplayer custom listings, which often sell another printing or a graded copy, are left out. " +
        "For a link to the product page, use the tcgplayer_url or cardmarket_url from get_card instead. " +
        "Photos belong to the sellers: show one only with its offer, and expect a 404 once the offer is gone. " +
        "Costs one credit per offer returned; pass cursor from the previous response to page. Pro plan and up.",
      inputSchema: {
        card_id: id("card"),
        marketplace: z.enum(["tcgplayer", "cardmarket"]),
        condition: z.string().optional().describe("Exact condition as the marketplace spells it."),
        min_price: minPrice,
        max_price: maxPrice,
        has_image: hasImage,
        limit,
        cursor,
      },
      annotations: READ_ONLY,
    },
    ({ card_id, marketplace, has_image, limit: l, ...rest }) => {
      if (marketplace === "tcgplayer" && has_image !== undefined) return failure(PHOTOS_CARDMARKET_ONLY);
      const params = clean({ ...rest, limit: l ?? DEFAULT_LIMIT });
      return run(() =>
        marketplace === "tcgplayer"
          ? client.cards.listings.tcgplayer(card_id, params)
          : client.cards.listings.cardmarket(card_id, { ...params, ...clean({ has_image }) })
      );
    }
  );

  server.registerTool(
    "card_population",
    {
      title: "Graded population",
      description:
        "How many copies of a card PSA, BGS, SGC and CGC have graded, per variant: total population, counts per grader and per grade, gem rate, pristine and black label counts, and when the population last changed. " +
        "Use it for scarcity questions such as how many PSA 10s exist; it holds no prices, so pair it with card_sold_comps for what a grade sells for. " +
        "A card with no graded copies on record returns an empty variants list. Costs one credit. Pro plan and up.",
      inputSchema: {
        card_id: id("card"),
        variant: z.string().optional().describe('Only this variant, e.g. "Reverse Holofoil".'),
      },
      annotations: READ_ONLY,
    },
    ({ card_id, variant }) => run(() => client.cards.population(card_id, clean({ variant })))
  );

  server.registerTool(
    "search_sets",
    {
      title: "Search sets",
      description: "Find Pokemon TCG sets by name and language. Returns set ids to use with search_cards and search_sealed.",
      inputSchema: {
        name: z.string().optional().describe("Substring of the set name."),
        language,
        limit,
        page,
      },
      annotations: READ_ONLY,
    },
    ({ limit: l, ...rest }) =>
      run(() => client.sets.list(clean({ ...rest, per_page: l ?? DEFAULT_LIMIT })))
  );

  server.registerTool(
    "get_set",
    {
      title: "Get set",
      description: "One set by id: name, language and card count. Use it after search_sets when you need the set's details; to list its cards use search_cards with set_id. Costs one credit.",
      inputSchema: { set_id: id("set") },
      annotations: READ_ONLY,
    },
    ({ set_id }) => run(() => client.sets.get(set_id))
  );

  server.registerTool(
    "search_sealed",
    {
      title: "Search sealed products",
      description:
        "Find sealed products such as booster boxes and Elite Trainer Boxes by name, set or barcode. Call get_sealed with an id for prices. Pro plan and up." + LINKS,
      inputSchema: {
        name: z.string().optional().describe("Substring of the product name."),
        set_id: z.number().int().optional().describe("Only products from this set."),
        barcode: z
          .string()
          .optional()
          .describe("UPC or EAN from the box, as scanned; can match several products. Not with min_price, max_price or sort."),
        language,
        currency,
        min_price: minPrice,
        max_price: maxPrice,
        sort,
        limit,
        page,
      },
      annotations: READ_ONLY,
    },
    ({ limit: l, ...rest }) =>
      run(async () => withLinks(await client.sealed.list(clean({ ...rest, per_page: l ?? DEFAULT_LIMIT }))))
  );

  server.registerTool(
    "get_sealed",
    {
      title: "Get sealed product prices",
      description:
        "One sealed product (booster box, Elite Trainer Box, bundle and so on) by id: name, set, image, barcodes (GTIN-13) and its current market prices, TCGplayer in USD and Cardmarket in EUR, each row with its source and currency. " +
        "Find the id with search_sealed. Use it for what a product is worth today; for its trend over time use sealed_price_history, for boxes for sale now sealed_listings, and for sold boxes sealed_sold_comps. " +
        "Costs one credit; an unknown id returns a not-found error. Pro plan and up." + LINKS,
      inputSchema: { sealed_id: id("sealed product"), currency },
      annotations: READ_ONLY,
    },
    ({ sealed_id, currency: c }) => run(async () => withLinks(await client.sealed.get(sealed_id, clean({ currency: c }))))
  );

  server.registerTool(
    "sealed_listings",
    {
      title: "Live marketplace offers for a sealed product",
      description:
        "Sealed boxes for sale right now on TCGplayer (USD) or Cardmarket (EUR), cheapest first: price, condition, language, quantity, seller and seller country, plus shipping on TCGplayer and the seller's comment and photo (image_url, image_thumbnail_url) on Cardmarket. " +
        "Use it for the cheapest available box or what sellers ask; asks are not sales, so for sold prices use sealed_sold_comps. " +
        "Only offers for the sealed product itself come back: TCGplayer custom listings (opened boxes, loose contents) and Cardmarket offers marked opened are left out. " +
        "For a link to the product page, use the tcgplayer_url or cardmarket_url from get_sealed instead. " +
        "Photos belong to the sellers: show one only with its offer, and expect a 404 once the offer is gone. " +
        "Costs one credit per offer returned; pass cursor from the previous response to page. Pro plan and up.",
      inputSchema: {
        sealed_id: id("sealed product"),
        marketplace: z.enum(["tcgplayer", "cardmarket"]),
        min_price: minPrice,
        max_price: maxPrice,
        has_image: hasImage,
        limit,
        cursor,
      },
      annotations: READ_ONLY,
    },
    ({ sealed_id, marketplace, has_image, limit: l, ...rest }) => {
      if (marketplace === "tcgplayer" && has_image !== undefined) return failure(PHOTOS_CARDMARKET_ONLY);
      const params = clean({ ...rest, limit: l ?? DEFAULT_LIMIT });
      return run(() =>
        marketplace === "tcgplayer"
          ? client.sealed.listings.tcgplayer(sealed_id, params)
          : client.sealed.listings.cardmarket(sealed_id, { ...params, ...clean({ has_image }), opened: false })
      );
    }
  );

  server.registerTool(
    "sealed_sold_comps",
    {
      title: "Sold eBay comps for a sealed product",
      description:
        "Individual sold eBay sales of a sealed product, newest first: title, price in USD, seller country, sold_at and the eBay listing URL. " +
        "Use it for what a box actually sold for; comps are single sales, so summarize them (median, range, dates) rather than quoting one, and check titles for lots or opened boxes. " +
        "For daily market prices use sealed_price_history; for boxes for sale now use sealed_listings. " +
        "Costs one credit per sale returned; pass cursor from the previous response to page. Pro plan and up.",
      inputSchema: {
        sealed_id: id("sealed product"),
        period,
        min_price: minPrice,
        max_price: maxPrice,
        limit,
        cursor,
      },
      annotations: READ_ONLY,
    },
    ({ sealed_id, limit: l, ...rest }) =>
      run(() => client.sealed.listings.ebay(sealed_id, clean({ ...rest, limit: l ?? DEFAULT_LIMIT })))
  );

  server.registerTool(
    "sealed_price_history",
    {
      title: "Sealed product price history",
      description:
        "Daily market price history for a sealed product, up to 365 days: one row per day with source, avg, low and high in the row's currency. " +
        "Use it for trends over time; for today's price use get_sealed. Costs one credit per row returned, so ask for the period you need. Pro plan and up.",
      inputSchema: {
        sealed_id: id("sealed product"),
        period,
        currency,
        limit: z.number().int().min(1).max(365).optional().describe("Rows to return, 1 to 365. Default 30."),
      },
      annotations: READ_ONLY,
    },
    ({ sealed_id, ...rest }) => run(() => client.sealed.priceHistory(sealed_id, clean(rest)))
  );

  server.registerTool(
    "get_quota",
    {
      title: "Credits left today",
      description: "The plan, daily credit allowance, credits used and left today, and when the allowance resets (00:00 UTC). Costs nothing.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () => run(() => client.quota())
  );

  return server;
}
