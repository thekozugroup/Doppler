import { aiStatus, readAi } from '../bridge/ai.ts'
import {
  acceptMatch,
  applyPlan,
  findReplacements,
  keepIssue,
  previewPair,
  repairIssue,
  resolveMatch,
  skipMatch,
} from '../bridge/engine.ts'
import { explain } from '../bridge/errors.ts'
import { readCredentials, readState } from '../bridge/storage.ts'
import {
  additionReady,
  otherProvider,
  PLAN_MAX_AGE_MS,
  providerName,
  type Pair,
  type Plan,
  type Track,
} from '../bridge/types.ts'
import { canonicalKey } from '../apple-music.ts'
import { requestSync } from '../control.ts'
import { buildEntries, entryStatus } from '../entries.ts'
import { readTextTail } from '../fsx.ts'
import { DOWNLOADER_LOG } from '../paths.ts'
import { readSettings } from '../settings.ts'
import { buildPlaylistViews, heartbeatAlive, readCookieStatus, readHeartbeat } from '../store.ts'
import { readMcpConfig } from './config.ts'
import { findIssues } from './issues.ts'
import type { ToolDefinition, ToolResult } from './rpc.ts'

export const INSTRUCTIONS = [
  'Gamdl downloads Apple Music playlists and keeps playlists the same on Apple Music and YouTube Music.',
  'Start with get_status: it lists everything that is wrong or waiting, and says for each item whether you can act on it or only the person can.',
  'You may check and retry on your own: check_sync, check_downloads, find_replacements and read_log change nothing on the music services.',
  'decide and apply_changes change what will be, or is, in the person’s playlists. Before calling either, show the person the exact change and wait for their approval in the conversation. Never choose for them.',
  'Sign-ins cannot be fixed from here. When one is missing or expired, tell the person which one and where in Settings to renew it.',
].join(' ')

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const APPROVED = {
  type: 'boolean',
  const: true,
  description: 'Set to true only after the person approved this exact change in the conversation.',
}

export const TOOLS: ToolDefinition[] = [
  {
    name: 'get_status',
    title: 'System status',
    description:
      'Whether the downloader is running, whether each sign-in is valid and when it expires, and a list of every issue: failed downloads, failed checks, expired sign-ins, and playlists with tracks waiting for a decision. Each issue says who can act on it (`agent` or `user`) and what to do next.',
    inputSchema: obj({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'list_playlists',
    title: 'List playlists',
    description:
      'Every playlist with its status. A synced playlist has a pair_id; a downloaded one has a url; one that is both has both.',
    inputSchema: obj({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_decisions',
    title: 'Changes and decisions for a synced playlist',
    description:
      'What the last check of a synced playlist proposed: tracks to add (with the recordings to choose from and the original-release verdict), tracks to remove, and problem entries. Returns the plan_id that decide and apply_changes need. The plan_id changes whenever the plan does, so read this again after every decide.',
    inputSchema: obj({ pair_id: { type: 'string' } }, ['pair_id']),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'read_log',
    title: 'Read the downloader log',
    description: 'The last lines of the downloader log, to find out why a download failed.',
    inputSchema: obj({
      lines: { type: 'integer', minimum: 1, maximum: 400, description: 'Default 80.' },
      contains: { type: 'string', description: 'Only lines containing this text.' },
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'check_sync',
    title: 'Check a synced playlist now',
    description:
      'Reads both playlists of a pair again and works out what a sync would change. It writes nothing to either service. Use it to retry a failed check or refresh changes older than 30 minutes. It replaces the previous plan, so call get_decisions afterwards.',
    inputSchema: obj({ pair_id: { type: 'string' } }, ['pair_id']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'check_downloads',
    title: 'Check downloads now',
    description:
      'Asks the downloader to check one downloaded playlist (by url), or all of them, now instead of at the next scheduled time. Use it to retry a failed download.',
    inputSchema: obj({ url: { type: 'string', description: 'Omit to check every playlist.' } }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'find_replacements',
    title: 'Search for replacements',
    description:
      'Searches the service for other recordings that could replace a problem entry, and stores them on the plan as candidates. It changes no playlist. Uses search quota, so call it for entries the person wants to fix.',
    inputSchema: obj({ plan_id: { type: 'string' }, issue_id: { type: 'string' } }, [
      'plan_id',
      'issue_id',
    ]),
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'decide',
    title: 'Record a decision the person approved',
    description: [
      'Records one decision on a plan. Call only after the person approved it. Refused unless agents are allowed to make changes in Settings.',
      'choose_recording: use candidate target_id for the addition source_id.',
      'keep_recording: add the matched recording of source_id although it is flagged as not the original release. Remembered.',
      'skip_track: do not add source_id. Remembered.',
      'keep_entry: leave problem entry issue_id as it is. Remembered.',
      'replace_entry: replace problem entry issue_id with candidate target_id. This writes to the playlist at once.',
    ].join(' '),
    inputSchema: obj(
      {
        plan_id: { type: 'string' },
        decision: {
          type: 'string',
          enum: ['choose_recording', 'keep_recording', 'skip_track', 'keep_entry', 'replace_entry'],
        },
        source_id: { type: 'string', description: 'For decisions about an addition.' },
        issue_id: { type: 'string', description: 'For decisions about a problem entry.' },
        target_id: { type: 'string', description: 'The chosen candidate.' },
        approved_by_user: APPROVED,
      },
      ['plan_id', 'decision', 'approved_by_user'],
    ),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: 'apply_changes',
    title: 'Apply the changes the person approved',
    description:
      'Adds and removes the tracks of a plan on the following playlist. Call only after the person saw the list from get_decisions and approved it. Refused unless agents are allowed to make changes in Settings, while tracks are undecided, or when the plan is older than 30 minutes.',
    inputSchema: obj({ plan_id: { type: 'string' }, approved_by_user: APPROVED }, [
      'plan_id',
      'approved_by_user',
    ]),
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
]

const text = (value: unknown): ToolResult => ({
  content: [
    { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) },
  ],
})
const refused = (reason: string): ToolResult => ({ ...text(reason), isError: true })
const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

const track = (item?: Track) =>
  item && {
    id: item.id,
    title: item.title,
    artist: item.artist,
    album: item.album,
    release_date: item.releaseDate,
  }

/** A plan as an agent needs it: what would change, and what each decision is called. */
export function describePlan(pair: Pair, plan: Plan, now = Date.now()) {
  const undecided = plan.additions.filter((match) => !additionReady(match)).length
  const fresh = now - Date.parse(plan.createdAt) <= PLAN_MAX_AGE_MS
  const leading = providerName(pair.source)
  const following = providerName(otherProvider(pair.source))
  return {
    pair_id: pair.id,
    playlist: pair.name,
    plan_id: plan.id,
    leading_service: leading,
    following_service: following,
    checked_at: plan.createdAt,
    state: plan.state,
    can_apply:
      plan.state === 'pending' &&
      fresh &&
      !plan.blocked &&
      !undecided &&
      plan.additions.length + plan.removals.length > 0,
    cannot_apply_because:
      plan.state !== 'pending'
        ? 'These changes are out of date. Call check_sync.'
        : !fresh
          ? 'These changes are more than 30 minutes old. Call check_sync before applying.'
          : undecided
            ? `${undecided} of the additions still need a decision.`
            : plan.blocked || undefined,
    notes: [
      plan.removalsHeld
        ? 'Removals are held back: an unavailable entry on the leading playlist could not be identified.'
        : '',
      plan.verifierError ? `The verifier model was not used: ${plan.verifierError}` : '',
      plan.error || '',
    ].filter(Boolean),
    unchanged: plan.unchanged,
    additions: plan.additions.map((match) => ({
      source_id: match.source.id,
      track: track(match.source),
      add_to: following,
      matched_recording: track(match.target),
      candidates: match.candidates.map(track),
      verdict: match.verdict && {
        status: match.verdict.status,
        by: match.verdict.by,
        issues: match.verdict.issues,
        original_album: match.verdict.originalAlbum,
        original_year: match.verdict.originalYear,
        kept_by_person: match.verdict.accepted || undefined,
      },
      needs_decision: !additionReady(match),
      decisions: additionReady(match)
        ? ['skip_track', ...(match.candidates.length > 1 ? ['choose_recording'] : [])]
        : [
            ...(match.candidates.length ? ['choose_recording'] : []),
            ...(match.target ? ['keep_recording'] : []),
            'skip_track',
          ],
    })),
    removals: plan.removals.map((item) => ({ track: track(item), remove_from: following })),
    problems: (plan.issues || []).map((issue) => ({
      issue_id: issue.id,
      kind: issue.kind,
      service: providerName(issue.side === 'source' ? pair.source : otherProvider(pair.source)),
      position: issue.position + 1,
      was: track(issue.was),
      now: track(issue.now),
      verdict_issues: issue.verdict?.issues,
      searched: Boolean(issue.searched),
      candidates: issue.candidates.map(track),
      decisions: [
        'keep_entry',
        ...(issue.candidates.length ? ['replace_entry'] : []),
        ...(!issue.searched && (issue.was || issue.now) ? ['find_replacements (tool)'] : []),
      ],
    })),
  }
}

async function overview() {
  const settings = await readSettings()
  const [playlists, beat, cookies, state, credentials, ai] = await Promise.all([
    buildPlaylistViews(settings.playlistM3uDir),
    readHeartbeat(),
    readCookieStatus(),
    readState(),
    readCredentials(),
    readAi(),
  ])
  const connections = {
    apple: Boolean(credentials.apple),
    youtube: Boolean(credentials.youtube),
  }
  return { settings, playlists, beat, cookies, state, connections, ai, alive: heartbeatAlive(beat) }
}

async function pairAndPlan(pairId: string) {
  const state = await readState()
  const pair = state.pairs.find((item) => item.id === pairId)
  if (!pair) throw new Error('There is no synced playlist with that pair_id. Call list_playlists.')
  return { pair, plan: state.plans.find((item) => item.pairId === pair.id) }
}

async function afterChange(plan: Plan) {
  const state = await readState()
  const pair = state.pairs.find((item) => item.id === plan.pairId)
  return pair ? describePlan(pair, plan) : { plan_id: plan.id }
}

export async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (name) {
      case 'get_status': {
        const o = await overview()
        const mcp = await readMcpConfig()
        const issues = findIssues({
          playlists: o.playlists,
          downloaderAlive: o.alive,
          cookies: o.cookies,
          pairs: o.state.pairs,
          plans: o.state.plans,
          connections: o.connections,
        })
        return text({
          ok: !issues.some((issue) => issue.severity === 'error'),
          downloader: {
            running: o.alive,
            last_seen: o.beat.iso || null,
            state: o.beat.state || null,
            downloads_checked_every_seconds: o.settings.frequency,
          },
          sign_ins: {
            apple_music_downloads: {
              how: 'cookies.txt exported from a browser, uploaded under Settings',
              present: o.cookies.exists,
              expired: o.cookies.expired,
              expires: o.cookies.soonestExpiry,
              days_left: o.cookies.daysUntilExpiry,
            },
            apple_music_sync: { how: 'MusicKit authorization', connected: o.connections.apple },
            youtube_music_sync: { how: 'Google sign-in (OAuth)', connected: o.connections.youtube },
          },
          verifier_model: aiStatus(o.ai).enabled ? aiStatus(o.ai).model : null,
          agents_may_make_changes: mcp.writes,
          playlists: o.playlists.length + o.state.pairs.length,
          issues,
        })
      }
      case 'list_playlists': {
        const o = await overview()
        return text(
          buildEntries(o.playlists, o.state.pairs, o.state.plans).map((entry) => ({
            name: entry.name,
            pair_id: entry.pair?.id,
            url: entry.playlist?.url,
            synced: entry.pair
              ? `${providerName(entry.pair.source)} to ${providerName(otherProvider(entry.pair.source))}`
              : null,
            downloaded: Boolean(entry.playlist),
            tracks: entry.pair?.trackCount ?? entry.playlist?.songCount ?? null,
            status: entryStatus(entry, !o.alive).label,
            needs_attention: entryStatus(entry, !o.alive).attention,
            last_checked: entry.pair?.checkedAt ?? entry.playlist?.lastDownloaded ?? null,
          })),
        )
      }
      case 'get_decisions': {
        const { pair, plan } = await pairAndPlan(str(args.pair_id))
        if (!plan)
          return text({
            pair_id: pair.id,
            playlist: pair.name,
            plan_id: null,
            message: pair.error
              ? `The last check failed: ${pair.error}`
              : pair.checkedAt
                ? 'Nothing is waiting. The playlists were the same at the last check.'
                : 'This playlist has not been checked yet. Call check_sync.',
          })
        return text(describePlan(pair, plan))
      }
      case 'read_log': {
        const count = Number.isInteger(args.lines)
          ? Math.min(400, Math.max(1, args.lines as number))
          : 80
        const contains = str(args.contains).toLowerCase()
        // Read more than asked for when filtering, so a filter still finds lines.
        const tail = await readTextTail(DOWNLOADER_LOG, contains ? 2000 : count)
        if (tail === null) return text('The downloader has not written a log yet.')
        const lines = tail.split('\n').filter((line) => line.trim())
        const kept = contains
          ? lines.filter((line) => line.toLowerCase().includes(contains))
          : lines
        return text(kept.slice(-count).join('\n') || 'No log lines match.')
      }
      case 'check_sync': {
        const { pair } = await pairAndPlan(str(args.pair_id))
        return text(describePlan(pair, await previewPair(pair.id)))
      }
      case 'check_downloads': {
        const url = str(args.url)
        if (url) {
          const o = await overview()
          const known = o.playlists.find((item) => canonicalKey(item.url) === canonicalKey(url))
          if (!known) return refused('That url is not a downloaded playlist. Call list_playlists.')
          await requestSync([known.url])
          return text(
            o.alive
              ? `The downloader was asked to check “${known.name}” now. Call get_status in a minute.`
              : `The request for “${known.name}” was left for the downloader, which is not running.`,
          )
        }
        await requestSync()
        return text('The downloader was asked to check every playlist now.')
      }
      case 'find_replacements':
        return text(
          await afterChange(await findReplacements(str(args.plan_id), str(args.issue_id))),
        )
      case 'decide':
      case 'apply_changes': {
        if (args.approved_by_user !== true)
          return refused(
            'Not done. Show the person the exact change, and call this again with approved_by_user set to true once they approve.',
          )
        if (!(await readMcpConfig()).writes)
          return refused(
            'Not done. Agents are not allowed to make changes. The person can allow it under Settings, Agents, or make this change themselves on the playlist’s page.',
          )
        const planId = str(args.plan_id)
        if (name === 'apply_changes') {
          const result = await applyPlan(planId)
          return text({ applied: true, added: result.added, removed: result.removed })
        }
        const source = str(args.source_id)
        const issue = str(args.issue_id)
        const target = str(args.target_id)
        const need = (value: string, field: string) => {
          if (!value) throw new Error(`This decision needs ${field}.`)
          return value
        }
        switch (args.decision) {
          case 'choose_recording':
            return text(
              await afterChange(
                await resolveMatch(planId, need(source, 'source_id'), need(target, 'target_id')),
              ),
            )
          case 'keep_recording':
            return text(await afterChange(await acceptMatch(planId, need(source, 'source_id'))))
          case 'skip_track':
            return text(await afterChange(await skipMatch(planId, need(source, 'source_id'))))
          case 'keep_entry':
            return text(await afterChange(await keepIssue(planId, need(issue, 'issue_id'))))
          case 'replace_entry': {
            const result = await repairIssue(
              planId,
              need(issue, 'issue_id'),
              need(target, 'target_id'),
            )
            return text({
              replaced: true,
              remove_old_entry_by_hand: result.manualRemoval
                ? 'Apple Music does not let apps remove playlist tracks. Ask the person to remove the old entry in Apple Music.'
                : undefined,
            })
          }
          default:
            return refused('Unknown decision. See the tool description for the five decisions.')
        }
      }
      default:
        return refused(`Unknown tool: ${name}`)
    }
  } catch (error) {
    // The sentences the web UI shows a person serve an agent as well.
    return refused(
      explain(error, 'That did not work, and the server gave no reason. Call get_status.')
        .replace(/Select Check now/g, 'Call check_sync')
        .replace(/Reload the page\./g, 'Call list_playlists.'),
    )
  }
}
