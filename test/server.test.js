import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ForbiddenError } from "@pkmnprices/sdk";
import { createServer } from "../dist/server.js";

// A stand-in for the SDK client that records each call.
function fakeClient(overrides = {}) {
  const calls = [];
  const rec = (name, result) => (...args) => {
    calls.push([name, ...args]);
    return typeof result === "function" ? result(...args) : Promise.resolve(result);
  };
  const client = {
    cards: {
      list: rec("cards.list", { data: [{ id: 1, name: "Pikachu" }] }),
      get: rec("cards.get", { id: 1, prices: [] }),
      priceHistory: rec("cards.priceHistory", { data: [] }),
      population: rec("cards.population", {}),
      listings: {
        ebay: rec("listings.ebay", { data: [] }),
        tcgplayer: rec("listings.tcgplayer", { data: [] }),
        cardmarket: rec("listings.cardmarket", { data: [] }),
      },
    },
    sets: { list: rec("sets.list", { data: [] }), get: rec("sets.get", {}) },
    sealed: {
      list: rec("sealed.list", { data: [] }),
      get: rec("sealed.get", {}),
      priceHistory: rec("sealed.priceHistory", { data: [] }),
      listings: {
        ebay: rec("sealed.listings.ebay", { data: [] }),
        tcgplayer: rec("sealed.listings.tcgplayer", { data: [] }),
        cardmarket: rec("sealed.listings.cardmarket", { data: [] }),
      },
    },
    quota: rec("quota", { plan: "free" }),
    ...overrides,
  };
  return { client, calls };
}

async function connect(client) {
  const server = createServer(client);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), mcp.connect(b)]);
  return mcp;
}

test("lists every tool as read-only", async () => {
  const mcp = await connect(fakeClient().client);
  const { tools } = await mcp.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "card_listings",
    "card_population",
    "card_price_history",
    "card_sold_comps",
    "get_card",
    "get_quota",
    "get_sealed",
    "get_set",
    "sealed_listings",
    "sealed_price_history",
    "sealed_sold_comps",
    "search_cards",
    "search_sealed",
    "search_sets",
  ]);
  for (const t of tools) assert.equal(t.annotations?.readOnlyHint, true, t.name);
});

test("search_cards sends a small default page and no undefined params", async () => {
  const { client, calls } = fakeClient();
  const mcp = await connect(client);
  const res = await mcp.callTool({ name: "search_cards", arguments: { name: "Pikachu" } });
  assert.equal(res.isError, undefined);
  assert.deepEqual(calls, [["cards.list", { name: "Pikachu", per_page: 10 }]]);
  assert.match(res.content[0].text, /Pikachu/);
});

test("card and sealed results carry a TCGplayer product link", async () => {
  const { client } = fakeClient({
    cards: {
      list: () => Promise.resolve({ data: [{ id: 1, tcg_player_id: 451834 }, { id: 2, tcg_player_id: null }] }),
      get: () => Promise.resolve({ id: 1, tcg_player_id: 451834, cardmarket_url: "https://www.cardmarket.com/x" }),
    },
    sealed: { get: () => Promise.resolve({ id: 572, tcg_player_id: 593355 }) },
  });
  const mcp = await connect(client);
  const read = async (name, args) => JSON.parse((await mcp.callTool({ name, arguments: args })).content[0].text);

  const list = await read("search_cards", { name: "Lugia V" });
  assert.equal(list.data[0].tcgplayer_url, "https://www.tcgplayer.com/product/451834");
  assert.equal("tcgplayer_url" in list.data[1], false);

  const card = await read("get_card", { card_id: 1 });
  assert.equal(card.tcgplayer_url, "https://www.tcgplayer.com/product/451834");
  assert.equal(card.cardmarket_url, "https://www.cardmarket.com/x");

  const box = await read("get_sealed", { sealed_id: 572 });
  assert.equal(box.tcgplayer_url, "https://www.tcgplayer.com/product/593355");
});

test("search_sealed passes barcode through and get_sealed returns barcodes", async () => {
  const { client, calls } = fakeClient({
    sealed: {
      list: (...args) => {
        calls.push(["sealed.list", ...args]);
        return Promise.resolve({ data: [{ id: 7 }, { id: 8 }] });
      },
      get: () => Promise.resolve({ id: 7, barcodes: ["0820650853500"], prices: [] }),
    },
  });
  const mcp = await connect(client);
  const read = async (name, args) => JSON.parse((await mcp.callTool({ name, arguments: args })).content[0].text);

  const list = await read("search_sealed", { barcode: "820650-853500" });
  assert.deepEqual(calls, [["sealed.list", { barcode: "820650-853500", per_page: 10 }]]);
  assert.deepEqual(list.data.map((p) => p.id), [7, 8]);

  const box = await read("get_sealed", { sealed_id: 7 });
  assert.deepEqual(box.barcodes, ["0820650853500"]);
});

test("card_listings routes by marketplace", async () => {
  const { client, calls } = fakeClient();
  const mcp = await connect(client);
  await mcp.callTool({ name: "card_listings", arguments: { card_id: 5, marketplace: "cardmarket", limit: 3 } });
  assert.deepEqual(calls, [["listings.cardmarket", 5, { limit: 3 }]]);
});

test("sealed_listings routes by marketplace and leaves opened Cardmarket offers out", async () => {
  const { client, calls } = fakeClient();
  const mcp = await connect(client);
  await mcp.callTool({ name: "sealed_listings", arguments: { sealed_id: 572, marketplace: "tcgplayer" } });
  await mcp.callTool({ name: "sealed_listings", arguments: { sealed_id: 572, marketplace: "cardmarket", limit: 5 } });
  assert.deepEqual(calls, [
    ["sealed.listings.tcgplayer", 572, { limit: 10 }],
    ["sealed.listings.cardmarket", 572, { limit: 5, opened: false }],
  ]);
});

test("has_image reaches Cardmarket and is refused for TCGplayer", async () => {
  const { client, calls } = fakeClient();
  const mcp = await connect(client);
  const call = (name, args) => mcp.callTool({ name, arguments: args });
  await call("card_listings", { card_id: 5, marketplace: "cardmarket", has_image: true });
  await call("sealed_listings", { sealed_id: 572, marketplace: "cardmarket", has_image: false });
  const refused = [
    await call("card_listings", { card_id: 5, marketplace: "tcgplayer", has_image: true }),
    await call("sealed_listings", { sealed_id: 572, marketplace: "tcgplayer", has_image: true }),
  ];
  assert.deepEqual(calls, [
    ["listings.cardmarket", 5, { limit: 10, has_image: true }],
    ["sealed.listings.cardmarket", 572, { limit: 10, has_image: false, opened: false }],
  ]);
  for (const res of refused) {
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /Cardmarket only/);
  }
});

test("sealed_sold_comps reads eBay sales for the product", async () => {
  const { client, calls } = fakeClient();
  const mcp = await connect(client);
  await mcp.callTool({ name: "sealed_sold_comps", arguments: { sealed_id: 572, period: "90d" } });
  assert.deepEqual(calls, [["sealed.listings.ebay", 572, { period: "90d", limit: 10 }]]);
});

test("API errors come back as tool errors with the code and docs link", async () => {
  const err = new ForbiddenError({
    status: 403,
    code: "plan_required",
    message: "Price history needs the Pro plan.",
    docsUrl: "https://www.pkmnprices.com/pricing",
    rateLimit: {},
    retryAfterMs: null,
  });
  const { client } = fakeClient();
  client.cards.priceHistory = () => Promise.reject(err);
  const mcp = await connect(client);
  const res = await mcp.callTool({ name: "card_price_history", arguments: { card_id: 1 } });
  assert.equal(res.isError, true);
  const body = JSON.parse(res.content[0].text);
  assert.equal(body.error, "plan_required");
  assert.equal(body.status, 403);
  assert.equal(body.docs_url, "https://www.pkmnprices.com/pricing");
});

test("rejects a missing required argument before calling the API", async () => {
  const { client, calls } = fakeClient();
  const mcp = await connect(client);
  const res = await mcp.callTool({ name: "get_card", arguments: {} });
  assert.equal(res.isError, true);
  assert.equal(calls.length, 0);
});

test("reports the package version", async () => {
  const { readFile } = await import("node:fs/promises");
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const server = JSON.parse(await readFile(new URL("../server.json", import.meta.url), "utf8"));
  const mcp = await connect(fakeClient().client);
  assert.equal(mcp.getServerVersion().version, pkg.version);
  assert.equal(server.version, pkg.version);
  assert.equal(server.packages[0].version, pkg.version);
});
