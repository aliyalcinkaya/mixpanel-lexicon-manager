# Mixpanel Lexicon Manager

Local app for managing Mixpanel Lexicon at scale with safer bulk workflows and rollback.

## Features

- Event-style table with checkbox selection
- Top menu switch between `Events` and `User Properties` pages
- Bulk operations for:
  - add/remove tags
  - set hidden
  - set dropped
  - delete schemas
- Display name and description are edited row-by-row directly in the table (not bulk)
- Search + filters for hidden, dropped, and tag checklist selection
- Confirmation before mutating actions
- Loading indicators and success toasts for operations
- In-app `Read Me` modal with usage guide
- Automatic pre-action backups and one-click restore
- Shadcn-style React UI (Vite + Tailwind)

## 1. Configure

1. Copy `.env.example` to `.env`
2. Fill credentials from your Mixpanel service account

Required:

- `MIXPANEL_PROJECT_ID`
- `MIXPANEL_SERVICE_ACCOUNT_USERNAME`
- `MIXPANEL_SERVICE_ACCOUNT_SECRET`

Optional:

- `MIXPANEL_API_HOST` (`mixpanel.com` or `eu.mixpanel.com`)
- `PORT` (API server port, default `3020`)

## 2. Run (dev)

```bash
npm run dev
```

This starts:

- API server: `http://localhost:3020`
- Web app: `http://localhost:5173`

## 3. Build frontend

```bash
npm run build
```

Then run:

```bash
npm start
```

`npm start` serves the built frontend from `client/dist`.
If the build is missing, the server returns an instruction message.

## Backup and rollback

- Every mutation creates a full backup file in `backups/*.json` before applying changes.
- Manual backup is available in the UI.
- Restore overwrites current schemas with a selected backup and creates a safeguard backup first.

## API reference used

- https://developer.mixpanel.com/reference/lexicon-schemas-api

## Maintained by

Built by [Ali Yalcin Kaya](https://aliyalcinkaya.com) (founder of [Vendo](https://vendodata.com)). See the [Vendo Mixpanel Integration](https://vendodata.com/integrations/mixpanel) and [Vendo Open Source hub](https://vendodata.com/open-source).
