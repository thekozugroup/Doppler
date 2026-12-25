'use client'

import * as React from 'react'

import { Reason, useLoadAgain, useReadBack } from '@/components/reason'
import Link from 'next/link'
import { toast } from 'sonner'

import { RowError } from '@/components/row-error'
import { SettingGroup, SettingSwitch } from '@/components/setting-row'
import { ConnectionPanel } from '@/components/sync/connection-panel'
import { RulesPanel } from '@/components/sync/rules-panel'
import { VerifierPanel } from '@/components/sync/verifier-panel'
import { TryAgain } from '@/components/try-again'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { refreshBridge, useBridge } from '@/hooks/use-bridge'
import { useStatus } from '@/hooks/use-status'
import { actionError, errorMessage, outcomeUnknown, request, whileRetrying } from '@/lib/api'
import { describeRules } from '@/lib/bridge/rules'
import { providerName, type Provider } from '@/lib/bridge/types'
import { restoreLostFocus } from '@/lib/focus'
import { formatCount } from '@/lib/format'
import { notifyError, notifySuccess } from '@/lib/notify'
import { downloadsNeeded } from '@/lib/readiness'
import { cn } from '@/lib/utils'

/** Why connecting YouTube Music did not finish, by the code the sign-in callback sends. */
const CONNECTION_ERRORS: Record<string, string> = {
  cancelled: 'Google sign-in was cancelled. YouTube Music is not connected.',
  'no-code': 'Google did not return an authorization code. Try connecting again.',
  expired: 'The Google sign-in took too long and expired. Connect YouTube Music again.',
  failed: 'YouTube Music sign-in did not finish. Try connecting again.',
}

function searchesLeft({ limit, used }: { limit: number; used: number }): string {
  const left = Math.floor((limit - used) / 100)
  return left > 0 ? `about ${formatCount(left, 'search', 'searches')}` : 'no searches'
}

function Row({
  name,
  tone,
  state,
  children,
}: {
  name: string
  tone: string
  state: string
  children: React.ReactNode
}) {
  return (
    <div className="connection">
      <div className="min-w-0 flex-1">
        <p className="text-subhead" translate="no">
          {name}
        </p>
        <p className={cn('status mt-0.5 flex w-full min-w-0', tone)}>
          <span className="min-w-0 wrap-anywhere">{state}</span>
        </p>
      </div>
      {children}
    </div>
  )
}

/** Ends this browser's session. Shown only to a browser that signed in with the access token. */
function SignOutRow() {
  const [pending, setPending] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const signOut = async () => {
    setPending(true)
    setFailed(false)
    try {
      const response = await fetch('/sign-in/out', { method: 'POST' })
      if (!response.ok) throw new Error()
      window.location.assign('/sign-in')
    } catch {
      // Still signed in: saying otherwise would be wrong on a shared computer.
      setPending(false)
      setFailed(true)
    }
  }
  return (
    <>
      <Row name="This browser" tone="status-ok" state="Signed in to Doppler">
        <Button variant="ghost" size="sm" pending={pending} onClick={() => void signOut()}>
          {pending ? 'Signing out…' : 'Sign out'}
        </Button>
      </Row>
      {failed ? (
        <p role="alert" className="form-error pb-3.5">
          You are still signed in, because the web UI did not answer. Try again.
        </p>
      ) : null}
    </>
  )
}

/** Whether the downloader is working and signed in. */
export function StatusGroup({ signedIn = false }: { signedIn?: boolean }) {
  const { data, error, unreachable } = useStatus()
  const bridge = useBridge()
  const needed = downloadsNeeded(data?.playlists.length ?? 0, bridge)
  const running = data?.summary.running ?? 0
  return (
    <SettingGroup title="Status">
      {!data && !error ? (
        <Skeleton className="my-3 h-24" />
      ) : (
        <>
          <Row
            name="Downloader"
            tone={
              error || !data?.downloader.alive
                ? !error && needed === false
                  ? ''
                  : 'status-bad'
                : running > 0
                  ? 'status-busy'
                  : 'status-ok'
            }
            state={
              error
                ? unreachable
                  ? 'Web UI unreachable'
                  : 'Status unavailable'
                : !data?.downloader.alive
                  ? needed === false
                    ? 'Not running · only needed for downloads'
                    : 'Offline'
                  : running > 0
                    ? `Downloading ${formatCount(running, 'playlist')}`
                    : 'Running'
            }
          >
            <Button asChild variant="ghost" size="sm">
              <Link href="/activity">Open Activity</Link>
            </Button>
          </Row>
          {data ? (
            <Row
              name="Apple Music sign-in for downloads"
              tone={data.downloadAccount === 'signed-in' ? 'status-ok' : needed ? 'status-bad' : ''}
              state={
                data.downloadAccount === 'signed-in'
                  ? 'Session saved'
                  : data.downloadAccount === 'expired'
                    ? 'Expired. Sign in again.'
                    : data.downloadAccount === 'unavailable'
                      ? 'Check config folder permissions'
                      : needed === false
                        ? 'Only needed for downloads'
                        : 'Sign in again to download music'
              }
            >
              <Button
                asChild
                variant={
                  data.downloadAccount === 'signed-in' || needed === false ? 'ghost' : 'secondary'
                }
                size="sm"
              >
                <a href="/account" target="_blank" rel="noopener noreferrer">
                  {data.downloadAccount === 'signed-in' ? 'Manage sign-in' : 'Sign in'}
                  <span className="sr-only">
                    {' '}
                    to Apple Music for downloads (opens a new window)
                  </span>
                </a>
              </Button>
            </Row>
          ) : null}
          {signedIn ? <SignOutRow /> : null}
        </>
      )}
    </SettingGroup>
  )
}

type Panel = { kind: 'connect'; provider: Provider } | { kind: 'verifier' } | { kind: 'rules' }

/** The accounts playlist sync uses, then the library rules and the decision model. */
export function ServicesGroup({
  quiet = false,
}: {
  /** The page already shows that it could not be loaded, so a group with nothing to show is left out. */
  quiet?: boolean
}) {
  const { snapshot, error } = useBridge(true)
  const [panel, setPanel] = React.useState<Panel | null>(null)

  React.useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    // The callback sends a code, never a sentence, so a link cannot put words on this page.
    const failed = query.get('connectionError')
    if (failed) notifyError(CONNECTION_ERRORS[failed] || CONNECTION_ERRORS.failed)
    else if (query.get('connected')) toast.success('YouTube Music is connected.')
    if (failed || query.get('connected')) window.history.replaceState(null, '', '/settings')
  }, [])

  const saved = (text: string) => {
    setPanel(null)
    notifySuccess(text)
    void refreshBridge().then(restoreLostFocus)
  }

  if (quiet && !snapshot && error) return null
  return (
    <>
      <SettingGroup
        id="services"
        title="Sync services"
        description="The accounts playlist sync uses."
      >
        {!snapshot && error ? (
          <div role="alert" className="py-3.5">
            <p className="form-error">{error}</p>
            <TryAgain size="sm" className="mt-3" load={refreshBridge} />
          </div>
        ) : !snapshot ? (
          <Skeleton className="my-3 h-36" />
        ) : (
          <>
            {error ? (
              <RowError role="alert" className="py-2">
                Not updating. {whileRetrying(error)}
              </RowError>
            ) : null}
            {(['apple', 'youtube'] as const).map((provider) => {
              const connected = snapshot.connections[provider]
              return (
                <Row
                  key={provider}
                  name={providerName(provider)}
                  tone={connected ? 'status-ok' : ''}
                  state={
                    !connected
                      ? 'Not connected'
                      : provider === 'youtube' && snapshot.youtubeQuota.used > 0
                        ? // One search costs 100 of Google's daily units, so the count says how many are left.
                          `Connected · ${searchesLeft(snapshot.youtubeQuota)} left today`
                        : 'Connected'
                  }
                >
                  <Button
                    variant={connected ? 'ghost' : 'secondary'}
                    size="sm"
                    aria-label={`${connected ? 'Disconnect' : 'Connect'} ${providerName(provider)}`}
                    onClick={() => setPanel({ kind: 'connect', provider })}
                  >
                    {connected ? 'Disconnect' : 'Connect'}
                  </Button>
                </Row>
              )
            })}
            {/* The next step, until a first sync exists. */}
            {snapshot.connections.apple &&
            snapshot.connections.youtube &&
            !snapshot.pairs.length ? (
              <p className="form-help py-3.5">
                Both services are connected.{' '}
                <Link href="/?sync" className="text-link">
                  Choose two playlists to sync
                </Link>
              </p>
            ) : null}
          </>
        )}
      </SettingGroup>
      {snapshot ? (
        <SettingGroup
          id="rules"
          title="Rules"
          description="The library rules say which recordings are flagged. The decision model is optional and applies them where the built-in checks cannot."
        >
          <Row name="Library rules" tone="" state={describeRules(snapshot.rules)}>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Edit library rules"
              onClick={() => setPanel({ kind: 'rules' })}
            >
              Edit
            </Button>
          </Row>
          <Row
            name="Decision model"
            tone={snapshot.ai.enabled ? 'status-ok' : ''}
            state={snapshot.ai.enabled ? `On · ${snapshot.ai.model}` : 'Off'}
          >
            <Button
              variant={snapshot.ai.baseUrl ? 'ghost' : 'secondary'}
              size="sm"
              aria-label={`${snapshot.ai.baseUrl ? 'Edit' : 'Set up'} decision model`}
              onClick={() => setPanel({ kind: 'verifier' })}
            >
              {snapshot.ai.baseUrl ? 'Edit' : 'Set up'}
            </Button>
          </Row>
        </SettingGroup>
      ) : null}

      {panel?.kind === 'connect' && snapshot ? (
        <ConnectionPanel
          provider={panel.provider}
          connected={snapshot.connections[panel.provider]}
          youtubeConfigured={snapshot.youtubeConfigured}
          onClose={() => setPanel(null)}
          onChanged={saved}
        />
      ) : null}
      {panel?.kind === 'verifier' && snapshot ? (
        <VerifierPanel
          status={snapshot.ai}
          presets={snapshot.presets}
          onClose={() => setPanel(null)}
          onSaved={(enabled) =>
            saved(
              enabled
                ? 'Decision model saved. It is used from the next check.'
                : 'Decision model saved. It is off, so checks use the built-in checks only.',
            )
          }
        />
      ) : null}
      {panel?.kind === 'rules' && snapshot ? (
        <RulesPanel
          rules={snapshot.rules}
          modelOn={snapshot.ai.enabled}
          onClose={() => setPanel(null)}
          onSaved={() => saved('Rules saved. They apply from the next check of each playlist.')}
        />
      ) : null}
    </>
  )
}

interface AgentSettings {
  writes: boolean
  access: 'agent' | 'shared' | 'basic' | 'open' | 'invalid'
}

export interface AgentStore {
  state: AgentSettings | null
  setState(next: AgentSettings): void
  loadError: string
  load(): Promise<void>
}

/**
 * The agent settings, read once when the page opens. The page holds them, not
 * the group, so it can wait for the answer before it draws anything.
 */
export function useAgentSettings(): AgentStore {
  const [state, setState] = React.useState<AgentSettings | null>(null)
  const [loadError, setLoadError] = React.useState('')
  // Whether one request was answered. A later answer to an earlier one says nothing new.
  const read = React.useRef(false)
  const load = React.useCallback(async () => {
    try {
      const loaded = await request<AgentSettings>('/api/mcp/settings')
      if (read.current) return
      read.current = true
      setState(loaded)
      setLoadError('')
    } catch (err) {
      if (read.current) return
      setLoadError(errorMessage(err, 'The agent settings could not be loaded. Try again.'))
    }
  }, [])
  React.useEffect(() => {
    void load()
  }, [load])
  useLoadAgain(load, loadError)
  return { state, setState, loadError, load }
}

/**
 * Whether the three groups at the top of Settings have their first answer, or
 * the reason there is none. Until then the page keeps its placeholder: the
 * groups would otherwise be drawn one answer at a time, each moving the rest.
 */
export function useGroupsReady(agents: AgentStore): boolean {
  const status = useStatus()
  const bridge = useBridge(true)
  return (
    Boolean(status.data || status.error) &&
    Boolean(bridge.snapshot || bridge.error) &&
    Boolean(agents.state || agents.loadError)
  )
}

/** An address cut after each slash of its path: a line may break between two parts. The origin stays whole. */
function addressParts(address: string): string[] {
  const scheme = address.indexOf('://')
  const path = scheme < 0 ? 0 : address.indexOf('/', scheme + 3) + 1
  if (scheme >= 0 && path === 0) return [address]
  return [address.slice(0, path), ...address.slice(path).split(/(?<=\/)/)].filter(Boolean)
}

/** The MCP endpoint agents connect to, and whether they may make changes. */
export function AgentsGroup({
  agents,
  onSave,
  quiet = false,
}: {
  /** The page already shows that it could not be loaded, so the group does not say so again. */
  quiet?: boolean
  agents: AgentStore
  /** Told how a save of the switch is going, for the page's one "Saved" status. */
  onSave?: (state: 'saving' | 'saved' | 'failed') => void
}) {
  const { state, setState, loadError, load } = agents
  const [saveError, setSaveError] = React.useState('')
  // The address is this page's own origin. The group is drawn only after its
  // settings were asked for, which happens in the browser, so the origin is known.
  const [address] = React.useState(() =>
    typeof window === 'undefined' ? '/api/mcp' : `${window.location.origin}/api/mcp`,
  )
  const [copied, setCopied] = React.useState(false)

  // The value whose save got no answer. What was stored is then read.
  const unanswered = React.useRef<boolean | null>(null)
  const readBack = useReadBack(async () => {
    const asked = unanswered.current
    if (asked === null) return true
    const stored = await request<AgentSettings>('/api/mcp/settings').catch(() => null)
    // The switch was used again meanwhile: that save answers for it.
    if (unanswered.current !== asked) return true
    if (!stored) return false
    unanswered.current = null
    setState(stored)
    const saved = stored.writes === asked
    setSaveError(saved ? '' : 'The setting was not saved. Try again.')
    if (saved) onSave?.('saved')
    return true
  })

  const setWrites = async (writes: boolean) => {
    if (!state) return
    const before = state
    unanswered.current = null
    setSaveError('')
    // Shown at once, and put back if the server does not accept it.
    setState({ ...state, writes })
    onSave?.('saving')
    try {
      await request('/api/mcp/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ writes }),
      })
      onSave?.('saved')
    } catch (err) {
      setState(before)
      setSaveError(actionError(err, 'The setting was not saved.'))
      if (outcomeUnknown(err)) {
        unanswered.current = writes
        readBack()
      }
      onSave?.('failed')
    }
  }

  return (
    <SettingGroup
      id="agents"
      title="Agents"
      description="An AI agent can connect over MCP to check on the system, retry failed downloads and checks, and list the tracks you have to decide on."
    >
      <div className="connection">
        <div className="min-w-0 flex-1">
          <p className="text-subhead">MCP address</p>
          <p className="track-meta mt-0.5">
            {/* A long address breaks after a slash of its path, not inside a word. */}
            <code className="wrap-anywhere [word-break:normal]" translate="no">
              {addressParts(address).map((part, index) => (
                <React.Fragment key={index}>
                  {index > 0 ? <wbr /> : null}
                  {part}
                </React.Fragment>
              ))}
            </code>
          </p>
          {/* Without an answer it is not known whether a token is set. */}
          {state ? (
            <p className="form-help mt-1">
              {
                {
                  agent: 'Send MCP_AUTH_TOKEN as a Bearer token. It only works at this address.',
                  shared:
                    'The web UI token also opens the web UI. Set a separate MCP_AUTH_TOKEN in .env for agents.',
                  basic:
                    'Set MCP_AUTH_TOKEN in .env to connect agents without sharing your web UI password.',
                  open: 'Anyone who can reach this address can connect. Set WEBUI_AUTH_TOKEN and a separate MCP_AUTH_TOKEN in .env.',
                  invalid:
                    'MCP is disabled. Set a web UI login and a different MCP_AUTH_TOKEN in .env.',
                }[state.access]
              }
            </p>
          ) : null}
        </div>
        {/* Always there and as wide as the word, so the button does not move when it shows. Below 23.75rem (380 px) there is no room to keep for it: the button's own label changes instead. */}
        <span
          aria-hidden="true"
          className={cn(
            'text-footnote text-muted-foreground max-[23.75rem]:hidden',
            !copied && 'invisible',
          )}
        >
          Copied
        </span>
        <span role="status" className="sr-only">
          {copied ? 'Copied' : ''}
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            void navigator.clipboard?.writeText(address).then(() => {
              setCopied(true)
              setTimeout(() => setCopied(false), 2000)
            })
          }}
        >
          {/* No aria-label: the name is the word that shows plus " MCP address", so the two always agree. A hidden or invisible word is left out of the name. */}
          <span className="max-[23.75rem]:hidden">Copy</span>
          {/* Both words share one cell, so the button is as wide as the longer one and does not change size. */}
          <span className="inline-grid justify-items-center min-[23.75rem]:hidden">
            <span className={cn('col-start-1 row-start-1', copied && 'invisible')}>Copy</span>
            <span className={cn('col-start-1 row-start-1', !copied && 'invisible')}>Copied</span>
          </span>
          <span className="sr-only"> MCP address</span>
        </Button>
      </div>
      {loadError && quiet ? null : loadError ? (
        <div role="alert" className="py-3.5">
          <p className="form-error">
            <Reason>{loadError}</Reason>
          </p>
          <TryAgain size="sm" className="mt-3" load={load} />
        </div>
      ) : !state ? (
        <Skeleton className="my-3 h-14" />
      ) : (
        <SettingSwitch
          label="Let agents make changes you approved"
          description="When off, agents can read, check and retry. When on, they can record decisions, change rules, apply changes and replace tracks immediately, even on the source playlist. Only enable this for agents you trust to wait for your approval."
          checked={state.writes}
          onChange={(value) => void setWrites(value)}
          error={saveError || undefined}
        />
      )}
    </SettingGroup>
  )
}
