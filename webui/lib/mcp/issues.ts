import { applyFailed } from '../bridge/outcome.ts'
import {
  PLAN_MAX_AGE_MS,
  providerName,
  type Pair,
  type Plan,
  type Provider,
} from '../bridge/types.ts'
import { toDecide, toReview } from '../entries.ts'
import { formatCount, withoutNames } from '../format.ts'
import { downloadsMatter } from '../readiness.ts'
import type { DownloadAccount, PlaylistView } from '../store.ts'

/*
 * Everything that is wrong or waiting, as one flat list an agent can read out.
 * Each item says who can act on it: `agent` means a tool of this server can,
 * `user` means only the person can (a sign-in, a decision, an approval).
 */
export interface SystemIssue {
  kind:
    | 'downloader_offline'
    | 'download_signin_missing'
    | 'download_signin_expired'
    | 'download_signin_unavailable'
    | 'service_not_connected'
    | 'download_failed'
    | 'tracks_missing'
    | 'sync_check_failed'
    | 'sync_apply_failed'
    | 'rules_changed'
    | 'options_changed'
    | 'decisions_waiting'
    | 'changes_ready'
    | 'changes_outdated'
    | 'removals_by_hand'
  severity: 'error' | 'warning' | 'info'
  /** Who can do something about it. */
  actor: 'agent' | 'user'
  /** The playlist it is about: a pair id for a synced playlist, or the address of a download. */
  pair_id?: string
  url?: string
  playlist?: string
  message: string
  /** What to do next, in a sentence. */
  next: string
}

export interface IssueInput {
  playlists: PlaylistView[]
  downloaderAlive: boolean
  downloadAccount: DownloadAccount
  pairs: Pair[]
  plans: Plan[]
  connections: Record<Provider, boolean>
  /** Whether agents may record decisions and apply changes. Taken as true when left out. */
  writes?: boolean
  /** The time to hold the age of a check against. Now when left out. */
  now?: number
}

/**
 * The sentences the web UI shows a person, reworded for an agent: what the
 * person does with a button, the agent does with a tool.
 */
export const forAgent = (message: string): string =>
  message
    // What a plan holds is read, not checked again: a check would replace the plan.
    .replace(
      /(no longer (?:among the changes|listed)\.) Select Check now to see the current list\./g,
      '$1 Call get_decisions for the current list.',
    )
    .replace(/Select Check now/g, 'Call check_sync')
    .replace(/select Check now/g, 'call check_sync')
    .replace(/Reload the page\./g, 'Call list_playlists.')
    // What a new check proposes was not what the person approved.
    .replace(
      /(Call check_sync, then apply again\.)/g,
      '$1 The new plan needs the person’s approval again.',
    )
    // Only the person can remove a track in the service's own app.
    .replace(
      /Remove the listed tracks in ([^,.]+), then call check_sync/g,
      'Ask the person to remove the listed tracks in $1, then call check_sync',
    )
    .replace(/Remove them in Apple Music/g, 'Ask the person to remove them in Apple Music')
    .replace(
      /Remove the old track in Apple Music\./g,
      'Ask the person to remove the old track in Apple Music.',
    )
    .replace(
      /Remove the old track yourself in ([^,.]+)(, then call check_sync)?\./g,
      'Ask the person to remove the old track in $1$2. It is not listed again: tell the person now.',
    )
    // The web UI has a Search field; an agent passes the words to the tool.
    .replace(
      /Select Search to find it by name, or replace it in the service’s own app\./g,
      'Call find_replacements again with query set to the title and artist; ask the person for them.',
    )
    .replace(
      /Choose another recording, or search for one\./g,
      'Call get_decisions for the new plan_id and the recordings that are left, or call find_replacements with that plan_id.',
    )
    .replace(
      /(that recording, so the playlist was not changed\.)$/,
      '$1 No other recording is listed. Call get_decisions for the new plan_id, then find_replacements with it.',
    )
    // A target_id that is not one of the listed recordings.
    .replace(
      /Choose a replacement from the search results\./g,
      'target_id is not among candidates[].id of this problem. Call get_decisions.',
    )
    .replace(
      /Choose a recording from the search results\./g,
      'target_id is not among candidates[].id of this track. Call get_decisions.',
    )
    .replace(
      /Choose a recording before accepting it\./g,
      'This track has no matched recording to keep. Call decide with choose_recording, or skip_track.',
    )
    .replace(
      /Choose a recording for every unmatched track before applying\./g,
      'Some tracks to add have no matched recording. Each needs choose_recording or skip_track, approved by the person, before applying. Call get_decisions.',
    )
    .replace(
      /Some recordings are flagged by your library rules\. Choose another recording, select Keep this recording, or select Never add, before applying\./g,
      'Some recordings are flagged by the library rules. Each needs choose_recording, keep_recording or skip_track, approved by the person, before applying. Call get_decisions.',
    )
    // Only the person can connect a service, under Settings.
    .replace(
      /Connect (Apple Music|YouTube Music) first\./g,
      '$1 is not connected. Ask the person to connect it under Settings, Sync services.',
    )
    .replace(
      /Disconnect and reconnect it in Settings, and allow/g,
      'Ask the person to disconnect and reconnect it under Settings, Sync services, and to allow',
    )
    .replace(
      /Disconnect and reconnect YouTube Music\./g,
      'Ask the person to disconnect and reconnect YouTube Music under Settings, Sync services.',
    )
    .replace(
      /Check that the account has an active subscription, then reconnect\./g,
      'Ask the person to check that the account has an active subscription, then to reconnect Apple Music under Settings, Sync services.',
    )
    // Sentences that ask for something at the machine: its network, its files,
    // the settings of the decision model. Only the person can do those.
    .replace(PERSON_ONLY, '$1Tell the person: $2')
    // No tool changes the options of a sync.
    .replace(
      /or change this sync to additions only\./g,
      'or ask the person to change this sync to additions only in the web UI.',
    )

/**
 * The start of a sentence that only someone at the machine can follow. Each is
 * a sentence the web UI writes (lib/bridge/errors.ts, ai.ts, oauth.ts,
 * storage.ts). One already marked is left as it is.
 */
const PERSON_ONLY = new RegExp(
  `(^|[.:!] )(?<!Tell the person: )(${[
    'Check the internet connection of the machine',
    "Check the folder[’']s permissions",
    'Check the key and its permissions',
    'Check the URL, and that the machine',
    'Check the base URL',
    'Check the OAuth client settings',
    'Restore a valid backup',
    'Mount it writable',
    'Free some space',
    // The decision model is chosen under Settings, which no tool changes.
    'Try a different model',
    'Try a larger or newer model',
  ].join('|')})`,
  'g',
)

/** The service's daily allowance is spent. Reconnecting does not help; waiting does. */
const QUOTA = /daily request limit|daily search allowance|allowance is used up/i
/** The connection itself was refused or has lapsed, so the person has to connect again. */
const RECONNECT =
  /\breconnect\b|\bconnect (apple music|youtube music) first\b|session expired|is not connected/i

/** Something at the machine: its settings file, its folders or its disk. */
const AT_MACHINE =
  /GOOGLE_CLIENT_ID|folder[’']s permissions|Mount it writable|Free some space|valid backup/

/**
 * Who can act on a failed download. The sentences are the downloader's own
 * (daemon.py); a test compares the two lists. Trying again helps only when
 * nobody has to do something first.
 */
export function downloadFailure(error: string): { actor: 'agent' | 'user'; next: string } {
  // "2 of 403 tracks failed." is a number of tracks.
  error = withoutNames(error.replace(/^\d+ of \d+ tracks? failed\. /, ''))
  if (/limiting requests|\b429\b/i.test(error))
    return { actor: 'agent', next: 'Wait an hour, then call check_downloads for this url.' }
  if (/(?:account|downloader) is busy/i.test(error))
    return {
      actor: 'agent',
      next: 'Wait for the current operation to finish, then call check_downloads.',
    }
  if (/sign[ -]?in|\b401\b|unauthori[sz]ed/i.test(error))
    return {
      actor: 'user',
      next: 'Ask the person to sign in again under Settings, Apple Music sign-in for downloads. Never ask for a password or code.',
    }
  if (
    /installed gamdl|lists no (?:supported )?tracks|\b403\b|subscription|quality is unavailable|could not index|folder permissions|playlist file is incomplete|no playable files|private Apple session|could not find|not allowed to write|does not exist|disk is full|memory was full|audio quality/i.test(
      error,
    )
  )
    return {
      actor: 'user',
      next: 'Pass this on to the person. Trying again will not help until it is done; then call check_downloads for this url.',
    }
  if (/could not get its new name/i.test(error))
    return {
      actor: 'agent',
      next: 'The playlist it names failed too and is in this list. Solve that one first, then call check_downloads for this url.',
    }
  // The sentence does not say why, so trying again blindly could go on forever.
  if (/activity log/i.test(error))
    return {
      actor: 'agent',
      next: 'Call read_log with `contains` set to “error”: those lines name the playlist, the track and the reason. Tell the person the reason. Then call check_downloads for this url once.',
    }
  return {
    actor: 'agent',
    next: 'Call check_downloads for this url to try again, then get_status.',
  }
}

const NOT_FOUND = /could not find that playlist/i
/**
 * Why a check failed, for an agent. A playlist that is gone is not found by a
 * new check either, so the sentence that asks for one gives way to `instead`.
 */
export const checkError = (error: string, instead = checkFailure(error).next): string =>
  NOT_FOUND.test(error)
    ? `${error.replace(/ Select Check now.*$/, '')} ${instead}`.trim()
    : forAgent(error)

/** Who can act on a failed check, and how. */
export function checkFailure(error: string): { actor: 'agent' | 'user'; next: string } {
  if (QUOTA.test(error))
    // The step is the agent's own: wait, then check again.
    return {
      actor: 'agent',
      next: 'Wait for the allowance to reset at midnight Pacific time, then call check_sync.',
    }
  if (RECONNECT.test(error))
    return {
      actor: 'user',
      next: 'Ask the person to reconnect the service under Settings, Sync services.',
    }
  if (NOT_FOUND.test(error))
    // A deleted playlist answers the same at every check.
    return {
      actor: 'user',
      next: 'Ask the person whether both playlists still exist. If one was deleted, they remove this sync on its page. A new Apple Music playlist can need one track before it is found. Then call check_sync.',
    }
  if (AT_MACHINE.test(error))
    return {
      actor: 'user',
      next: 'Pass this on to the person. Trying again will not help until it is done; then call check_sync.',
    }
  return { actor: 'agent', next: 'Call check_sync for this synced playlist to try again.' }
}

/** The same for changes that failed to apply. The text can quote the names of tracks. */
function applyFailure(error: string): { actor: 'agent' | 'user'; next: string } {
  const reason = withoutNames(error)
  return QUOTA.test(reason) || RECONNECT.test(reason) || AT_MACHINE.test(reason)
    ? checkFailure(reason)
    : {
        actor: 'agent',
        next: 'Call check_sync for this synced playlist to read both playlists again, then get_decisions.',
      }
}

/**
 * For a plan that follows from a playlist that had tracks before and reads as
 * empty (see `Plan.emptied`). Empty where there is nothing to say.
 */
export function emptiedNote(plan?: Plan): string {
  if (plan?.state !== 'pending') return ''
  if (plan.emptied && plan.additions.length)
    return 'The playlist that is copied to had tracks at an earlier check and reads as empty now, so nothing is added automatically. Ask the person whether they emptied it. If they did not, do not apply, because its tracks could be added twice; call check_sync later.'
  // An entry a person replaced is to go whatever the other playlist holds.
  if (plan.sourceEmptied && plan.removals.some((track) => !track.replaced))
    return 'The playlist that is copied from had tracks at an earlier check and reads as empty now. Ask the person whether they emptied it. If they did not, the tracks listed for removal should stay: do not apply, and call check_sync later.'
  return ''
}

/** Removals of a pending plan that the service copied to cannot make (Apple Music). The person makes them. */
export const byHandCount = (plan?: Plan) =>
  plan?.state === 'pending' && plan.blocked ? plan.removals.length : 0

/**
 * How many problem tracks a pending plan holds when they are all it holds
 * for a decision: no track to add, and no removal a tool can make. Otherwise 0.
 */
export const problemsOnly = (plan?: Plan) =>
  plan?.state === 'pending' && !plan.additions.length && plan.removals.length === byHandCount(plan)
    ? plan.issues?.length || 0
    : 0

/**
 * The changes of a pending plan in a few words, the same wherever an agent
 * reads them. Removals the person has to make are counted apart: no tool and
 * no decision makes them.
 */
export function reviewSummary(plan?: Plan): string {
  const byHand = byHandCount(plan)
  const changes = toReview(plan) - byHand
  const decide = toDecide(plan)
  const problems = problemsOnly(plan)
  return [
    // Nothing to add or remove: "2 changes, 2 need a decision" would say less
    // than what they are.
    problems
      ? `${formatCount(problems, 'problem track')} ${problems === 1 ? 'needs' : 'need'} a decision`
      : changes
        ? `${formatCount(changes, 'change')}, ${decide === 0 ? 'none need' : decide === 1 ? '1 needs' : `${decide} need`} a decision`
        : '',
    byHand ? `${formatCount(byHand, 'removal')} for the person to make in Apple Music` : '',
  ]
    .filter(Boolean)
    .join(', and ')
}

export function findIssues(input: IssueInput): SystemIssue[] {
  const issues: SystemIssue[] = []
  const { downloadAccount } = input
  const needsSwitch = input.writes === false ? ' (needs the switch under Settings → Agents)' : ''
  if (!input.downloaderAlive && input.playlists.length > 0)
    issues.push({
      kind: 'downloader_offline',
      severity: 'error',
      actor: 'user',
      message: 'The downloader is not responding, so nothing is being downloaded.',
      next:
        process.env.DOPPLER_TRIAL === '1'
          ? 'Ask the person to start it with `./scripts/trial.sh up -d gamdl-downloader` in the test folder.'
          : 'Ask the person to start it with `docker compose up -d gamdl-downloader`. The read_log tool shows why it stopped.',
    })
  // Someone who only syncs downloads nothing, so a sign-in for it is not missed.
  const downloads = downloadsMatter(input.playlists.length, input.pairs.length)
  if (downloads && downloadAccount !== 'signed-in') {
    const expired = downloadAccount === 'expired'
    const inaccessible = downloadAccount === 'unavailable'
    issues.push({
      kind: inaccessible
        ? 'download_signin_unavailable'
        : expired
          ? 'download_signin_expired'
          : 'download_signin_missing',
      severity: 'error',
      actor: 'user',
      message: inaccessible
        ? 'Doppler cannot access the Apple Music session.'
        : expired
          ? 'The Apple Music sign-in for downloads has expired.'
          : 'Apple Music downloads need a new sign-in.',
      next: inaccessible
        ? 'Ask the person to check the owner and permissions of the config folder.'
        : 'Ask the person to sign in again under Settings, Apple Music sign-in for downloads. Never ask for a password or code.',
    })
  }
  if (input.pairs.length > 0)
    for (const provider of ['apple', 'youtube'] as const)
      if (!input.connections[provider])
        issues.push({
          kind: 'service_not_connected',
          severity: 'error',
          actor: 'user',
          message: `${providerName(provider)} is not connected, so synced playlists cannot be checked.`,
          next: `Ask the person to connect ${providerName(provider)} under Settings, Sync services.`,
        })

  for (const playlist of input.playlists) {
    // One account issue covers all paused playlists.
    if (
      downloadAccount !== 'signed-in' &&
      /sign in to Apple Music again|private Apple session/i.test(playlist.lastError || '')
    )
      continue
    const about = { url: playlist.url, playlist: playlist.name }
    // A partial download with a reason was cut short: what is missing then is
    // not missing at Apple.
    const cut = playlist.status === 'partial' && playlist.lastError
    if (playlist.status === 'failed' || cut) {
      issues.push({
        kind: 'download_failed',
        severity: cut ? 'warning' : 'error',
        ...downloadFailure(playlist.lastError ?? ''),
        ...about,
        message: `The last download of “${playlist.name}” ${cut ? 'is incomplete' : 'failed'}${playlist.lastError ? `: ${forAgent(playlist.lastError)}` : '.'}${cut && playlist.missingCount ? ` Apple Music does not offer ${playlist.missingCount} more.` : ''}`,
      })
    } else if (playlist.status === 'partial' && (playlist.missingCount ?? 0) > 0)
      issues.push({
        kind: 'tracks_missing',
        severity: 'info',
        actor: 'user',
        ...about,
        message: `${playlist.missingCount} of the tracks in “${playlist.name}” are not available from Apple Music.`,
        next: 'Nothing to do unless the person wants to replace those tracks in the playlist.',
      })
  }

  for (const pair of input.pairs) {
    const plan = input.plans.find((item) => item.pairId === pair.id)
    const about = { pair_id: pair.id, playlist: pair.name }
    if (applyFailed(pair, plan))
      issues.push({
        kind: 'sync_apply_failed',
        severity: 'error',
        ...applyFailure(plan?.error || ''),
        ...about,
        message: `Applying changes to “${pair.name}” failed: ${forAgent(plan?.error || '')}`,
      })
    else if (pair.error)
      issues.push({
        kind: 'sync_check_failed',
        severity: 'error',
        ...checkFailure(pair.error),
        ...about,
        message: `The last check of “${pair.name}” failed: ${checkError(pair.error, '')}`,
      })
    // The rules changed since the last check. Whatever a plan that was not
    // waiting says, the playlist needs a new check.
    else if (pair.stale && pair.checkedAt)
      issues.push({
        kind: pair.stale === 'options' ? 'options_changed' : 'rules_changed',
        severity: 'info',
        actor: 'agent',
        ...about,
        message: `The ${pair.stale === 'options' ? 'sync options' : 'library rules'} changed since “${pair.name}” was last checked, so what that check found no longer holds.`,
        next: 'Call check_sync for this synced playlist.',
      })
    if (plan?.state !== 'pending') continue
    const byHand = byHandCount(plan)
    // What apply_changes would write: removals the service cannot make are not among it.
    const changes = plan.additions.length + plan.removals.length - byHand
    const emptied = emptiedNote(plan) && ` ${emptiedNote(plan)}`
    const aged = (input.now ?? Date.now()) - Date.parse(plan.createdAt) > PLAN_MAX_AGE_MS
    if (toDecide(plan) > 0)
      issues.push({
        kind: 'decisions_waiting',
        severity: 'warning',
        actor: 'user',
        ...about,
        message: problemsOnly(plan)
          ? `In “${pair.name}”, ${reviewSummary(plan)}.${emptied}`
          : `“${pair.name}” has ${reviewSummary(plan)}.${emptied}`,
        next: `${aged ? 'These were checked more than 30 minutes ago: call check_sync first. Then show' : 'Show'} the person the list from get_decisions and ask what to do for each. Record only the choices they approve, with decide${needsSwitch}.`,
      })
    else if (changes > 0 && aged)
      // apply_changes refuses changes this old, as get_decisions says
      // (can_apply false). They are not ready: the next step is a new check.
      issues.push({
        kind: 'changes_outdated',
        severity: 'info',
        actor: 'agent',
        ...about,
        message: `“${pair.name}” has ${formatCount(changes, 'change')}, checked more than 30 minutes ago.`,
        next: 'Call check_sync, then show the person the new list.',
      })
    else if (changes > 0)
      issues.push({
        kind: 'changes_ready',
        severity: emptied ? 'warning' : 'info',
        actor: 'user',
        ...about,
        message: `“${pair.name}” has ${reviewSummary(plan)}.${emptied || ` ${changes === 1 ? 'It is' : 'They are'} ready to apply.`}`,
        next: `Call get_decisions, show the person what would be added and removed, and call apply_changes only after they approve${needsSwitch}.${byHand ? ' apply_changes does not make the removals marked by_hand; the person removes those tracks in Apple Music.' : ''}`,
      })
    else if (byHand > 0)
      issues.push({
        kind: 'removals_by_hand',
        severity: emptied ? 'warning' : 'info',
        actor: 'user',
        ...about,
        message: `“${pair.name}” has ${reviewSummary(plan)}. Apple Music does not let apps remove playlist tracks, so there is nothing to apply.${emptied}`,
        next: emptied
          ? 'Ask the person whether they emptied the playlist. Only if they did, ask them to remove the listed tracks in Apple Music. Then call check_sync.'
          : 'Ask the person to remove the listed tracks in Apple Music, then call check_sync.',
      })
  }
  return issues
}
