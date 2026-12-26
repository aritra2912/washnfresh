# Contributing

Thank you for contributing to WashnFresh!

## Scope

This project intentionally stays small and focused on a single car wash shop:
- Public status and wait page (`/`)
- Online slot booking (`/book`) and private booking page (`/b/{secret}`)
- Staff queue (`/staff`), slot setup (`/staff/slots`), and settings (`/staff/settings`)
- Click-to-chat WhatsApp ready alerts behind `src/notifier.ts`

Please open an issue before proposing features outside the v1 scope.

## Local development

1. Install dependencies:
   ```sh
   npm install
   ```
2. Create `.dev.vars` from `.dev.vars.example` with a random `STAFF_ACCESS_KEY`.
3. Apply local migrations and fake seed data:
   ```sh
   npm run db:migrate:local
   npm run db:seed:local
   ```
4. Start the dev server:
   ```sh
   npm run dev
   ```

## Checks before submitting a PR

```sh
npm run typecheck
npm test
```

## Translations

All interface text lives in `src/i18n/en.ts`. Add new strings there instead of hardcoding text inside routes or views.

## Privacy & security

- Never commit `.dev.vars`, real customer data, or database exports.
- Keep all SQL queries inside `src/db/index.ts` and use parameterised statements.
