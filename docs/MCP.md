# Agents and MCP

[Quick start](../README.md) · [Web access](CONFIGURATION.md#web-access) · [Security](../SECURITY.md)

An agent can read status, retry a check and show you recordings that need a
decision. **Settings → Agents** shows the MCP address and the permission
switch. Leave writes off unless you want the agent to act on your decisions.

## Connect a client

1. Set `WEBUI_AUTH_TOKEN` in your private `.env`, or configure a web UI
   username and password. Set `MCP_AUTH_TOKEN` to a different random value.
   Generate each token locally with `openssl rand -hex 32`.
2. Run `docker compose up -d webui`. Copy the address from **Settings → Agents**.
3. Choose an HTTP MCP server in your client. Name it `doppler`. Set its URL
   to `http://localhost:3000/api/mcp` on this host or to your HTTPS address
   ending in `/api/mcp`. Use the client's secret store to send
   `Authorization: Bearer <MCP_AUTH_TOKEN>`. Replace the placeholder privately.
   Never include a key in a URL, a shared project file or a chat.
4. Check that `initialize` returns **Doppler** in `serverInfo.title`.
   Call `get_status` to check connections and current problems.

The separate token works only on `/api/mcp`. It cannot open Settings or
change write permissions. With `MCP_AUTH_TOKEN` unset, MCP keeps the web
UI's authentication, including full web access for a shared token.
With no login, anyone who can reach the app can use it. Keep access local.

## What an agent can do

| Tools | Purpose | Owner approval |
| --- | --- | --- |
| `get_status`, `list_playlists` | Find current issues and affected playlists | Read only |
| `read_log` | Read the last 80 lines or search the current log. `lines` accepts 1–400 | Read only |
| `get_rules`, `get_decisions` | Show rules and changes awaiting review | Read only |
| `check_sync`, `check_downloads` | Refresh a plan or request local downloads | No changes to either music service |
| `find_replacements`, `search_recordings`, `search_service` | Look up candidates. Searches spend quota | No changes to either music service |
| `decide` | Keep, replace, skip or choose a recording | Required |
| `apply_changes` | Write the reviewed changes to the destination | Required |
| `set_rules` | Change specific library rules | Required |

For the last three tools, show the owner the exact proposed changes and
wait for explicit approval. The owner must enable **Let agents make changes
you approved**. Each call must include `approved_by_user: true`. This flag
is the agent's assertion. The server cannot read the approval conversation.
Keep the switch off for an untrusted client.

**A replacement can write immediately.** With `decide` and the decision
`replace_entry`, the change takes effect during that call, even on the
source playlist. Get approval for the recording and the affected playlist
before calling it. Check the result before making another change.

## Sign-in problems

Read `get_status.sign_ins.apple_music_downloads.state`. The values are
`required`, `signed-in`, `expired` and `unavailable`. The corresponding
issues are `download_signin_missing`, `download_signin_expired` and
`download_signin_unavailable`. The owner signs in again under **Settings →
Apple Music sign-in for downloads** or checks config permissions. A saved
session is checked by Apple on the next download. Its expiry date is unknown.

The sign-in window requires an authenticated browser session. MCP cannot
open a sign-in, submit a code or sign out. MusicKit and Google connections
are reported separately. An agent cannot renew them. Never ask the owner
for a password, code or session file.

## Reviewing changes

1. Use `check_sync` and `get_decisions` for the current `pair_id`. Review
   every flagged recording. Use the original album release unless the
   owner's library rules permit another version.
2. Search before suggesting a replacement. The agent limit is 12 searches
   per hour across the three search tools. A YouTube search costs 100
   units. A replacement search without a query may make two searches.
3. Get a fresh `plan_id` after a search, decision or check. A plan expires
   after 30 minutes. Changed library rules or sync options require a new
   check. A failed or interrupted apply also needs a new check.
4. Check `can_apply` and `cannot_apply_because` before requesting approval.
   On a partial result, review `changes_left`, `problems_left` and `next`.
   Never repeat a write without checking what already happened.

Apple Music removals are manual. Tell the owner which old entry to
remove when `by_hand` or `remove_old_entry_by_hand` is returned. A replacement
on the source may be reported only once. The same recording can satisfy
two entries without adding it twice. See [sync limits](CROSS_PLATFORM_SYNC.md#supported-changes-and-limits).

## Protocol

Use JSON-RPC 2.0 over HTTP POST with `Content-Type: application/json`.
Supported MCP revisions are `2025-11-25`, `2025-06-18`, `2025-03-26` and
`2024-11-05`. Requests are limited to 100,000 bytes and 20 messages per
batch. Read `tools/list` for argument and output schemas. Object results
are returned as both text and `structuredContent`. `read_log` returns text.
HTTP 429 includes a `Retry-After` header.
