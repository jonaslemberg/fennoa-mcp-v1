# Privacy Policy

**Last updated:** 2026-12-27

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
Only `https` hosts on `fennoa.com` are accepted.

## Audit log

Every request that changes data in Fennoa is recorded in a file on your own machine, by default
`~/.config/fennoa/audit.jsonl`, readable only by your user account. A record holds the time, the
API user name, the endpoint, the fields that were sent and the outcome. It can therefore contain
personal data from your books, such as a customer's name and address. Long texts and uploaded
files are recorded as a size and checksum only, and the API key is never recorded. The file is not
sent anywhere. You can move it or switch it off with `FENNOA_AUDIT_LOG`, and delete it at any time.

## Third-party services

This server communicates exclusively with:

- **Fennoa** (`app.fennoa.com`) — your accounting data provider

Fennoa's own privacy policy applies to all data stored in your Fennoa account.

## Contact

For questions, open an issue in this repository.
