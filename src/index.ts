#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { PkmnPrices } from "@pkmnprices/sdk";
import { createServer } from "./server.js";

const apiKey = process.env.PKMNPRICES_API_KEY;
if (!apiKey) {
  console.error(
    "PKMNPRICES_API_KEY is not set. Create a key at https://www.pkmnprices.com/dashboard and pass it in the server's env."
  );
  process.exit(1);
}

const server = createServer(new PkmnPrices({ apiKey }));
await server.connect(new StdioServerTransport());
