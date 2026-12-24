# Gym application

React, TypeScript, and Vite frontend backed by the PHP/MariaDB API in
`backend/`. The frontend talks only to same-origin `/api` endpoints; there is
no other backend.

For the PHP/MariaDB cPanel release, see the
[fresh installation guide](docs/CPANEL-DEPLOYMENT-STEP-BY-STEP.md) and the
[code-only update workflow](docs/CPANEL-UPDATES.md). Backend setup, database
migrations, and local PHP development are documented in
[backend/README.md](backend/README.md).

## Frontend development

```bash
npm install
GYM_PHP_DEV_URL=http://127.0.0.1:8082 npm run dev
```

`GYM_PHP_DEV_URL` points the Vite dev server's `/api` proxy at a running PHP
server (see `backend/README.md` for how to start one against a disposable
MariaDB database).

## Checks

```bash
npm test
npm run build
npm run lint
```

## Packaging a release

```bash
npm run package:php
```

This builds the frontend and assembles the shared-hosting release under
`releases/`. Use `npm run package:update` for a code-only update package.
