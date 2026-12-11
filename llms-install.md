# Installing the PkmnPrices MCP server

Instructions for an AI agent setting this server up for a user.

1. Ask the user for their PkmnPrices API key. It starts with `pk_`. If they don't
   have one, they can create a free key at https://www.pkmnprices.com/dashboard
   (500 credits a day on the Free plan).
2. Check that Node.js 18 or later is installed (`node --version`). Nothing needs
   to be cloned or built: the server is published on npm as `@pkmnprices/mcp`
   and runs with `npx`.
3. Add this entry to the client's MCP settings, with the user's key in place of
   `pk_your_key`:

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

4. To check the setup, call `get_quota`. It costs no credits and returns the
   plan and the credits left today. A 401 error means the key is wrong.

If `PKMNPRICES_API_KEY` is missing, the server exits at start with a message
saying so.

Every tool is read-only. Most tools cost 1 credit per item returned; empty
results and errors cost nothing. Price history, sold comps, offers, population,
sealed products and non-English cards need the Pro plan or higher; on the Free
plan those tools return an error with an upgrade link.
