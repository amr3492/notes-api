# Notes API

A small REST API for personal notes: JWT auth, tags, full-text-style search, pinning, archiving and pagination. Express + SQLite (Node's built-in `node:sqlite`, Node >= 22). API only, no web UI.

## Run
    npm install
    npm test
    JWT_SECRET=change-me npm start     # http://localhost:3000

Environment: `JWT_SECRET` (required outside local development), `PORT` (default 3000), `DB_FILE` (default `notes.db`).

## Endpoints
| Method | Path | Notes |
| --- | --- | --- |
| POST | /api/auth/register | `{email, name, password (min 8)}` returns `{token, user}` |
| POST | /api/auth/login | `{email, password}` returns `{token, user}` (rate limited) |
| GET | /api/auth/me | current user |
| GET | /api/notes | query: `q`, `tag`, `archived=true`, `page`, `limit` (max 50). Pinned first |
| POST | /api/notes | `{title, body?, pinned?, tags?}` |
| GET | /api/notes/:id | |
| PATCH | /api/notes/:id | any of `title, body, pinned, archived, tags` |
| DELETE | /api/notes/:id | 204 |
| GET | /api/tags | your tags with counts |

Send `Authorization: Bearer <token>` on everything except register and login. Users only ever see their own notes (other users' ids return 404).

## Example
    curl -s localhost:3000/api/auth/register -H 'content-type: application/json' \
      -d '{"email":"me@example.com","name":"Me","password":"password123"}'
    curl -s localhost:3000/api/notes -H "authorization: Bearer $TOKEN" \
      -H 'content-type: application/json' -d '{"title":"Hello","tags":["demo"]}'

## Structure
    src/db.js     SQLite schema (users, notes, tags)
    src/app.js    Express app: validation, auth middleware, routes, rate limit
    src/index.js  Server entry
    test/         7 integration tests (node:test) against an in-memory database

## Design notes
Passwords hashed with bcrypt; tokens expire after 7 days; all queries are parameterized; request bodies limited to 100 KB.
