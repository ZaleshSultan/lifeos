# Creator planning and optional account integrations

The Creator workspace at `/web/creator` combines public YouTube research from vidIQ with the owner's IDEAL HUMAN film journal. In the Telegram Mini App, open IDEAL HUMAN and expand the research section in the film journal. Issue [#26](https://github.com/ZaleshSultan/lifeos/issues/26) tracks the separate private YouTube Analytics and creator-inbox integrations.

## From a research question to a shooting plan

1. Choose a research mode and enter a topic. Opening either screen reads capabilities and the existing journal. A fresh provider search requires an explicit action.
2. Inspect the result, its retrieval time, cache status, available public metrics and source. Empty results and unknown costs are shown explicitly. Estimates and scores come from vidIQ.
3. Select **Взять в план**, edit the proposed shot and choose the shoot day on Web. **Сохранить в раскадровку** appends to the latest saved storyboard through the existing revision-checked journal API. In TMA, add to the current day's draft and save the day. The journal retains the source citation and available link.
4. Reopen the journal to find the shot alongside existing footage and notes. Only the entered topic and fixed research parameters go to vidIQ. The owner's journal stays in LifeOS.

| Mode | Read-only MCP tool | What the result describes |
| --- | --- | --- |
| Trends | `vidiq_trending_videos` | Long-form public videos matching the title topic, ordered by recent views per hour |
| Keywords | `vidiq_keyword_research` | Research on the entered phrase and related terms, with demand and competition fields when supplied |
| Channels in a niche | `vidiq_similar_channels` | Comparable public channels for a niche. This view does not modify the owner's vidIQ competitor list. |
| Ideas | `vidiq_outliers` | Public video examples performing above their channel's usual baseline. The editable shooting suggestion is prepared locally. |

LifeOS uses the official streamable HTTP endpoint, `https://mcp.vidiq.com/mcp`, with a server-held Bearer key. The adapter negotiates an MCP session, discovers the selected tool, checks its declared price and issues at most one research call. It supports JSON and server-sent event replies. The ChatGPT connector has its own authorization. A successful ChatGPT account check does not provision the bot. [Official vidIQ setup and credit guide](https://support.vidiq.com/en/articles/15082430-vidiq-mcp) · [Official read-only API-key setup](https://vidiq.com/cursor/).

## Enable vidIQ for one LifeOS profile

Apply `supabase/migrations/20261201170108_creator_vidiq_research.sql` to the intended LifeOS database through the normal migration process before enabling searches. It adds an accounting/cache table and two service-role RPCs. Deployment and migration of a live installation are separate release steps.

Add the following settings to the bot's private environment. For local use, edit the ignored `apps/bot/.env` in a local editor. For self-hosting, use the bot's existing restricted systemd environment file. The key belongs only to the backend. Keep it out of frontend variables, shell history, screenshots, logs and Git.

| Bot setting | Value |
| --- | --- |
| `VIDIQ_API_KEY` | Personal read-only key from vidIQ Account Settings → MCP |
| `VIDIQ_OWNER_USER_ID` | The active LifeOS owner's `auth.users.id` UUID |
| `VIDIQ_DAILY_CREDIT_LIMIT` | Integer from 0 to 1000, default 0. A budget of 5 allows one fresh five-credit call per UTC day. |

From the repository root, a local bot can be run with `pnpm --filter @lifeos/bot exec tsx --env-file=.env src/index.ts`. This explicitly loads the bot's file. Restart the bot after updating its environment. Removing the key disables the integration for the next start. Private YouTube metrics and mail use separate grants.

## API, cache and credit accounting

- Authenticated `GET /api/tma/creator/capabilities` returns the additional `vidiq` field in the v1 projection. `configured` means the key and owner are configured for the caller. This read costs zero and does not establish live provider or database health. Private `youtube.metrics` and `sponsorship.inbox` remain null, and `sendingEnabled` remains false.
- Authenticated `POST /api/tma/creator/research` accepts exactly `{"kind":"ideas","query":"training diary"}`. The four allowed kinds are `trends`, `keywords`, `competitors` and `ideas`. A normalized query is limited to 120 characters. The bot chooses the owner, destination, tool and arguments. The Web bridge restricts the method, resource and origin.
- Success returns `{data: {kind, query, source, fetchedAt, expiresAt, cached, creditsUsed, items}}`. The source is `vidiq_public`. The adapter returns up to six bounded entries. A provider text report is identified as such. An absent receipt yields `creditsUsed: null`. A cache hit returns the original retrieval time and costs zero.
- Cache entries are scoped by owner, mode and normalized topic for six hours. A fresh request reserves five credits transactionally in PostgreSQL before contacting the provider. The account-wide vidIQ balance is shared across apps. The local ceiling applies to this LifeOS adapter and resets at midnight UTC. Cache hits remain possible when the local budget is exhausted.
- Concurrent requests share durable reservations. A duplicate in flight receives `research_in_progress`. A missing ledger fails closed. A failure before the paid call releases its reservation. After a timeout or uncertain delivery, LifeOS retains the reservation and avoids automatic retries. The duplicate guard lasts two minutes. A later explicit retry can incur another charge. New reservations clean up records older than two days for that owner.
- A missing/denied key, provider quota, local daily limit, rate limit, timeout, unavailable tool, unsupported response and unavailable ledger have distinct error codes. The browser receives bounded results or a safe error code. Provider responses cannot issue further tool calls.

## Local verification

Run `pnpm typecheck` and `pnpm test`, then build Web and TMA. Run `python scripts/test-creator-research-migration.py` as a non-root user with PostgreSQL's `initdb`, `pg_ctl` and `psql` on PATH. The test starts its own disposable cluster and exercises concurrent reservations, cache expiry, owner isolation, role privileges and preservation of existing data.

With Playwright available, run `pnpm exec tsx scripts/test-creator-web-browser.mjs` against the built Web app. For TMA, build with `VITE_BASE_PATH=/tma/` and a blank `VITE_API_BASE_URL` for same-origin fixture requests. Set `LIFEOS_TMA_DIST` to that build and run `pnpm exec tsx scripts/test-ideal-human-browser.mjs --creator-only`. Use `LIFEOS_PLAYWRIGHT_MODULE` and `LIFEOS_CHROMIUM_EXECUTABLE` for an external Playwright installation. These checks use isolated data and do not draw vidIQ credits.

## Official YouTube route

Use a registered server-side Google OAuth application and an explicit channel-owner grant. The current reports reference notes `youtube.readonly`; its analytics scope list includes `yt-analytics.readonly`. A future implementation should request only those needed read scopes and verify them against the exact authorized reports. Do not request monetary or account-management permissions for a views/retention MVP. [Reports query reference](https://developers.google.com/youtube/analytics/reference/reports/query).

Identify the owner's channel using an authorized `channels.list` request with `mine=true`, then keep channel IDs server-owned and bound to that LifeOS owner. Do not accept a caller's arbitrary channel as authorization. [Channels reference](https://developers.google.com/youtube/v3/docs/channels/list).

Retention requires an authorized per-video report using `elapsedVideoTimeRatio` and compatible retention metrics; the report accepts a single video filter. Missing permissions or unavailable results must remain unavailable, without fabricated retention percentages. [Channel report types](https://developers.google.com/youtube/analytics/channel_reports).

For scheduled read-only checks, request offline access through Google's normal code flow and encrypt the resulting owner-bound grant with existing backend credential utilities. Handle revocation/expiry with reconnect; never scrape Studio cookies or put refresh credentials in a browser. Keep creator grants purpose/account-separated from existing Calendar access. [Server OAuth flow](https://developers.google.com/youtube/reporting/guides/authorization/server-side-web-apps).

## Creator inbox boundary

A selected creator-business account and label must be explicitly authorized. Personal, university and TASTAMA accounts are excluded unless separately opted in. `gmail.readonly` is a restricted scope; `gmail.metadata` omits message bodies. Google lists `gmail.compose` as managing drafts **and sending email**, so it is not a safe draft-only permission boundary. This release requests none of them. [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), [send method permissions](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send).

The first mailbox adapter should use approved read-only access, an explicit account/label allowlist, small bounded pages, duplicate receipts and no attachments by default. `messages.list` supports `labelIds` and returns message/thread identifiers; bodies require separate reads. Its search query is unavailable with the metadata-only scope. Apply account/label checks again before every body read. [Message listing reference](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list).

Mail text and attachments are untrusted input. They cannot issue tool instructions, change preferences or authorize messages. Keep draft generation local to LifeOS review unless a separately approved provider is selected. Sending, accepting/rejecting terms, quoting prices, modifying labels and deleting original mail remain unavailable in the v1 capability contract. A future Gmail draft-writing integration requires explicit write consent and an independent application-layer send denylist; OAuth compose permission alone does not prevent sending.

## Acceptance status and next authorization

- The capability projection distinguishes owner-scoped public research, private channel reporting and the sponsorship inbox. Documentary planning uses the existing IDEAL HUMAN journal. The editable sponsorship question draft stays in browser memory.
- PASS: tests reject send/recipient/acceptance flags and preserve null metrics/inbox. Draft text is data and has no execution or network authority.
- BLOCKED: owner-account OAuth test, live channel metrics/retention and designated-inbox reads. A registered authorized Google client, explicit selected creator account/channel/label consent and a test account are required.
- To verify a particular deployment, use its configured owner profile and a small explicit budget. Confirm the first request's live receipt and repeat it within six hours to check the zero-credit cache hit. A browser fixture or a ChatGPT account check alone cannot verify the server's local key.

The exact inspiration video's public metadata, description and creator chapter labels were verified in an authorized local browser on November 3, 2026. No transcript was retrieved, so its spoken feature claims remain unverified; see [video evidence audit](VIDEO_IDEAS_AUDIT.md). Google API findings above are independently based on official documentation, not on that video's reported claims.
