# PkmnPrices MCP server

An [MCP](https://modelcontextprotocol.io) server for the [PkmnPrices API](https://www.pkmnprices.com/docs). It lets Claude, Cursor and other MCP clients look up Pokemon TCG prices while you chat:

- current TCGplayer (USD) and Cardmarket (EUR) market prices by condition and variant
- sold eBay comps, graded and raw, with grader and grade
- live seller offers on TCGplayer and Cardmarket
- daily price history up to 365 days
- PSA, BGS, SGC and CGC population counts
- sealed products such as booster boxes and Elite Trainer Boxes

Cards in English, Japanese, German and Spanish.

## Get an API key

Create a free key at <https://www.pkmnprices.com/dashboard>. The Free plan gives 500 credits a day for English cards with USD prices. Price history, comps, offers, population, sealed products and the other languages need the Pro plan or higher; see <https://www.pkmnprices.com/pricing>.

## Install

The server runs with `npx` and reads the key from `PKMNPRICES_API_KEY`. It needs Node 18 or later.

### Claude Code

```bash
claude mcp add pkmnprices --env PKMNPRICES_API_KEY=pk_your_key -- npx -y @pkmnprices/mcp
```

### Claude Desktop, Cursor, Windsurf and other clients

Add this to the client's MCP config (`claude_desktop_config.json`, `.cursor/mcp.json` and so on):

```json
{
  "mcpServers": {
    "pkmnprices": {
      "command": "npx",
      "args": ["-y", "@pkmnprices/mcp"],
      "env": { "PKMNPRICES_API_KEY": "pk_your_key" }
    }
  }
}
```

## Tools

| Tool | What it returns | Plan |
|------|-----------------|------|
| `search_cards` | Cards matching a name, set, number, rarity or artist, with ids | Free |
| `get_card` | One card with its current prices and TCGplayer and Cardmarket links | Free (USD) |
| `search_sets` | Sets by name and language | Free |
| `get_set` | One set and its card count | Free |
| `get_quota` | Credits used and left today | Free |
| `card_price_history` | Daily prices for a card | Pro |
| `card_sold_comps` | Sold eBay sales of a card | Pro |
| `card_listings` | Live TCGplayer or Cardmarket offers; `has_image` keeps Cardmarket offers with a seller photo | Pro |
| `card_population` | Graded population by grade | Pro |
| `search_sealed` | Sealed products by name, set or barcode | Pro |
| `get_sealed` | One sealed product with its prices | Pro |
| `sealed_listings` | Live TCGplayer or Cardmarket offers for a sealed product; `has_image` works here too | Pro |
| `sealed_sold_comps` | Individual sold eBay sales of a sealed product | Pro |
| `sealed_price_history` | Daily prices for a sealed product | Pro |

Every tool is read-only.

## Credits

Each item in a list costs one credit and a single card or set costs one. Empty results and errors are free, and `get_quota` costs nothing. List tools return 10 rows unless the assistant asks for more, up to 100. The allowance resets at 00:00 UTC.

When a request needs a higher plan or the day's credits run out, the tool returns the API's error code and a link to the matching docs page, so the assistant can tell you what happened.

## Try it on Glama

[![PkmnPrices MCP server](https://glama.ai/mcp/servers/preaverage/pkmnprices-mcp/badges/score.svg)](https://glama.ai/mcp/servers/preaverage/pkmnprices-mcp)

The server's [Glama listing](https://glama.ai/mcp/servers/preaverage/pkmnprices-mcp) shows every tool and its quality score, and you can call the tools from [MCP Inspector](https://glama.ai/mcp/inspector) before installing anything.

## Example prompts

- "What's a Near Mint Charizard ex 199/165 from 151 worth on TCGplayer right now?"
- "Show the last 10 PSA 10 sales of Umbreon VMAX 215/203."
- "How has the Evolving Skies booster box price moved over the last 90 days?"
- "How many PSA 10s of Moonbreon exist?"

## Other ways to use the API

SDKs for [JavaScript/TypeScript](https://github.com/preaverage/pkmnprices-js), [Python](https://github.com/preaverage/pkmnprices-py) and [Go](https://github.com/preaverage/pkmnprices-go), and the full reference at <https://www.pkmnprices.com/docs>.

## License

MIT
