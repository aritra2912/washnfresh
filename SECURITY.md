# Security Policy

## Reporting a vulnerability

If you find a security or privacy issue in WashnFresh, please do **not** open a public issue with exploit details or customer data. Instead, open a private security advisory on GitHub (**Security → Advisories → Report a vulnerability**) so it can be fixed before disclosure.

## Guidance for shop owners hosting WashnFresh

- **Protect `STAFF_ACCESS_KEY`**: Always use a long, random value stored as a Cloudflare secret (`npx wrangler secret put STAFF_ACCESS_KEY`). Never commit it to Git or put it in `wrangler.toml`.
- **Lost or stolen staff phone**: Rotate the key immediately with `npx wrangler secret put STAFF_ACCESS_KEY`. All existing staff sessions are invalidated at once.
- **Never commit customer data**: Keep `.dev.vars`, `.env`, `.wrangler/`, CSV exports, and database backups out of version control.
- **Privacy compliance**: Each shop owner is responsible for the customer data in their own deployment and for complying with local privacy laws.
