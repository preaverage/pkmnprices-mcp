import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { PkmnPricesError, type PkmnPrices } from "@pkmnprices/sdk";
import { z } from "zod";

export const VERSION = "0.1.2";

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
        "Daily market price history for a card, up to 365 days, by condition and variant. Pro plan and up.",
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
        "Individual sold eBay sales of a card, graded and ungraded, with grader, grade, price, currency and sale date. " +
        "Comps are single sales, not market prices. Pro plan and up.",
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
        "Current seller offers for a card on TCGplayer (USD) or Cardmarket (EUR), cheapest first by default. Pro plan and up. " +
        "For a link to the product page, use the tcgplayer_url or cardmarket_url from get_card instead.",
      inputSchema: {
        card_id: id("card"),
        marketplace: z.enum(["tcgplayer", "cardmarket"]),
        condition: z.string().optional().describe("Exact condition as the marketplace spells it."),
        min_price: minPrice,
        max_price: maxPrice,
        limit,
        cursor,
      },
      annotations: READ_ONLY,
    },
    ({ card_id, marketplace, limit: l, ...rest }) => {
      const params = clean({ ...rest, limit: l ?? DEFAULT_LIMIT });
      return run(() =>
        marketplace === "tcgplayer"
          ? client.cards.listings.tcgplayer(card_id, params)
          : client.cards.listings.cardmarket(card_id, params)
      );
    }
  );

  server.registerTool(
    "card_population",
    {
      title: "Graded population",
      description: "PSA, BGS, SGC and CGC population counts by grade for a card. Pro plan and up.",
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
      description: "One set by id, with its card count. Costs one credit.",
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
        "Find sealed products such as booster boxes and Elite Trainer Boxes by name or set. Call get_sealed with an id for prices. Pro plan and up." + LINKS,
      inputSchema: {
        name: z.string().optional().describe("Substring of the product name."),
        set_id: z.number().int().optional().describe("Only products from this set."),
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
      description: "One sealed product with its current TCGplayer and Cardmarket market prices. Pro plan and up." + LINKS,
      inputSchema: { sealed_id: id("sealed product"), currency },
      annotations: READ_ONLY,
    },
    ({ sealed_id, currency: c }) => run(async () => withLinks(await client.sealed.get(sealed_id, clean({ currency: c }))))
  );

  server.registerTool(
    "sealed_price_history",
    {
      title: "Sealed product price history",
      description: "Daily market price history for a sealed product, up to 365 days. Pro plan and up.",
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
