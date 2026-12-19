# Privacy Policy

**Last updated:** 2026-12-19

## Summary

This MCP server does not collect, store, or transmit any personal data to third parties.

## Data flow

All API calls made by this server go directly from your local machine to Fennoa's servers (`app.fennoa.com`) using your own API credentials. No data passes through any intermediate servers operated by the authors.

Tool results are returned to the MCP client you connected the server to (for example Claude Code or
Claude Desktop). From there they are processed by that client and its AI model provider, under their
terms. Results can contain personal data held in your books, such as customer names and addresses.

## Credentials

Your Fennoa API user and API key are stored locally in environment variables or a credentials file on your own machine. They are never logged, transmitted, or stored anywhere outside your local environment.

If you set `FENNOA_BASE_URL`, requests and credentials go to that host instead of `app.fennoa.com`.

## Third-party services

This server communicates exclusively with:

- **Fennoa** (`app.fennoa.com`) — your accounting data provider

Fennoa's own privacy policy applies to all data stored in your Fennoa account.

## Contact

For questions, open an issue in this repository.
