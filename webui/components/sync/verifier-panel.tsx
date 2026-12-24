'use client'

import * as React from 'react'

import { Reason } from '@/components/reason'
import { Check } from '@/components/icons'
import { SettingSwitch } from '@/components/setting-row'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { describedBy, Field } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { actionError } from '@/lib/api'
import type { AiPreset, AiStatus } from '@/lib/bridge/ai'
import { formatCount } from '@/lib/format'
import { action } from './api'

/** What did not happen, for a failure that gives no reason of its own. */
const WHAT = {
  test: 'The test did not finish.',
  models: 'The models could not be listed.',
  save: 'The decision model was not saved.',
}

/** Whether the browser has a suggestion to show for the text: a listed model contains it. */
const suggests = (models: string[], typed: string) =>
  models.some((id) => id.toLowerCase().includes(typed.toLowerCase()))

export function VerifierPanel({
  status,
  presets,
  onClose,
  onSaved,
}: {
  status: AiStatus
  presets: AiPreset[]
  onClose(): void
  /** `enabled` says whether the saved model is switched on for checks. */
  onSaved(enabled: boolean): void
}) {
  const [preset, setPreset] = React.useState(
    status.baseUrl ? status.preset : presets[0]?.id || 'custom',
  )
  const [baseUrl, setBaseUrl] = React.useState(status.baseUrl || presets[0]?.baseUrl || '')
  const [model, setModel] = React.useState(status.model || presets[0]?.model || '')
  const [apiKey, setApiKey] = React.useState('')
  const [enabled, setEnabled] = React.useState(status.baseUrl ? status.enabled : true)
  const [models, setModels] = React.useState<string[]>([])
  const [busy, setBusy] = React.useState<'' | 'test' | 'models' | 'save'>('')
  const [error, setError] = React.useState('')
  const [result, setResult] = React.useState('')
  // The endpoint answered List models with an empty list.
  const [empty, setEmpty] = React.useState(false)
  const current = presets.find((item) => item.id === preset)
  // The saved key only applies while the endpoint is the one it was saved for.
  const keySaved = status.hasKey && baseUrl.trim().replace(/\/+$/, '') === status.baseUrl
  const form = { preset, baseUrl, model, apiKey }
  // A hosted provider's address is fixed, so it is not shown. It is still saved.
  const showUrl =
    !current ||
    preset === 'custom' ||
    baseUrl !== current.baseUrl ||
    /\/\/(localhost|127\.0\.0\.1)\b/.test(current.baseUrl)
  // Buttons stay enabled and say what is missing, under the field concerned.
  const [missing, setMissing] = React.useState<{ url?: string; model?: string }>({})
  const complete = (needsModel: boolean) => {
    const next = {
      url: !baseUrl.trim()
        ? 'Enter the base URL of the endpoint.'
        : /^https?:\/\/\S/i.test(baseUrl.trim())
          ? undefined
          : 'The base URL must start with http:// or https://.',
      model:
        !needsModel || model.trim()
          ? undefined
          : 'Enter a model name, or select List models to choose one.',
    }
    setMissing(next)
    // Focus goes to the first field that still needs an answer.
    if (next.url || next.model) document.getElementById(next.url ? 'ai-url' : 'ai-model')?.focus()
    return !next.url && !next.model
  }
  const run = async (
    kind: 'test' | 'models' | 'save',
    needsModel: boolean,
    fn: () => Promise<void>,
  ) => {
    setError('')
    setResult('')
    setEmpty(false)
    if (!complete(needsModel)) return
    setBusy(kind)
    try {
      await fn()
    } catch (err) {
      setError(actionError(err, WHAT[kind]))
    } finally {
      setBusy('')
    }
  }
  const working = Boolean(busy)
  // A result or an error can appear below the part of the form that is in
  // view. It is scrolled to, so pressing a button is seen to do something.
  const outcome = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (error || result || empty) outcome.current?.scrollIntoView({ block: 'nearest' })
  }, [error, result, empty])
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent busy={working} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Decision model</DialogTitle>
          <DialogDescription>
            A language model that checks each recording against your library rules and suggests
            replacements. It never changes a playlist itself.
          </DialogDescription>
        </DialogHeader>
        <form
          className="dialog-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void run('save', true, async () => {
              await action('ai-save', { ...form, enabled })
              onSaved(enabled)
            })
          }}
        >
          <DialogBody className="space-y-4">
            <Field label="Provider" htmlFor="ai-preset" help={current?.note}>
              <Select
                value={preset}
                onValueChange={(id) => {
                  const next = presets.find((item) => item.id === id)
                  setPreset(id)
                  setModels([])
                  if (next && id !== 'custom') {
                    setBaseUrl(next.baseUrl)
                    setModel(next.model)
                    setMissing({})
                  }
                }}
              >
                <SelectTrigger
                  id="ai-preset"
                  className="select-wrap"
                  aria-describedby={describedBy('ai-preset', { help: Boolean(current?.note) })}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {presets.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {showUrl ? (
              <Field
                label="Base URL"
                htmlFor="ai-url"
                error={missing.url}
                help="Any OpenAI-compatible endpoint works. A small, fast model is enough."
              >
                <Input
                  id="ai-url"
                  type="url"
                  inputMode="url"
                  value={baseUrl}
                  onChange={(event) => {
                    setBaseUrl(event.target.value)
                    setPreset('custom')
                    setMissing((current) => ({ ...current, url: undefined }))
                  }}
                  placeholder="https://api.example.com/v1"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={missing.url ? true : undefined}
                  aria-describedby={describedBy('ai-url', {
                    help: true,
                    error: Boolean(missing.url),
                  })}
                />
              </Field>
            ) : null}
            <Field
              label={`API key${current?.keyless ? ' (optional)' : ''}`}
              htmlFor="ai-key"
              help={`${keySaved ? 'A key is saved. Leave this blank to keep it. ' : ''}Stored in the config folder, readable only by its owner, and never sent back to the browser.${status.hasKey ? ` Changing the ${showUrl ? 'base URL' : 'provider'} discards the saved key.` : ''}`}
            >
              <Input
                id="ai-key"
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder={keySaved ? undefined : 'sk-…'}
                autoComplete="new-password"
                spellCheck={false}
                aria-describedby={describedBy('ai-key', { help: true })}
              />
            </Field>
            <Field label="Model" htmlFor="ai-model" error={missing.model}>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  id="ai-model"
                  value={model}
                  onChange={(event) => {
                    setModel(event.target.value)
                    setMissing((current) => ({ ...current, model: undefined }))
                    // Typing opens the suggestions only when one can show: a listed
                    // model contains the text. Choosing one closes them. Text that
                    // matches nothing opens no list, so Escape must close the dialog.
                    const typed = event.target.value
                    if (suggests(models, typed) && !models.includes(typed))
                      event.target.dataset.listOpen = 'true'
                    else delete event.target.dataset.listOpen
                  }}
                  list="ai-models"
                  // The browser's list of suggestions may be open after an arrow key or
                  // typing. The dialog reads this mark and leaves the first Escape to
                  // the list, so closing the suggestions does not close the dialog and
                  // lose what was entered. The next Escape closes the dialog.
                  onKeyDown={(event) => {
                    const field = event.currentTarget
                    if (event.key === 'Escape' || event.key === 'Enter')
                      delete field.dataset.listOpen
                    else if (
                      (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
                      suggests(models, field.value)
                    )
                      field.dataset.listOpen = 'true'
                  }}
                  onFocus={(event) => delete event.currentTarget.dataset.listOpen}
                  onBlur={(event) => delete event.currentTarget.dataset.listOpen}
                  placeholder="gpt-4o-mini"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={missing.model ? true : undefined}
                  aria-describedby={describedBy('ai-model', { error: Boolean(missing.model) })}
                />
                <datalist id="ai-models">
                  {models.map((id) => (
                    <option key={id} value={id} />
                  ))}
                </datalist>
                <Button
                  variant="secondary"
                  size="field"
                  busy={working}
                  pending={busy === 'models'}
                  onClick={() =>
                    void run('models', false, async () => {
                      const body = await action<{ models?: unknown } | null>('ai-models', form)
                      // An answer without a list of names is treated as an empty list.
                      const listed = Array.isArray(body?.models)
                        ? body.models.filter(
                            (id): id is string => typeof id === 'string' && id.length > 0,
                          )
                        : []
                      setModels(listed)
                      if (listed.length === 1) {
                        setModel(listed[0])
                        setResult('1 model available. It is now in the Model field.')
                      } else if (listed.length) {
                        setResult(
                          `${formatCount(listed.length, 'model')} available. Type part of a name in Model to choose one.`,
                        )
                        // The field's text is selected, so typing replaces it
                        // and the list narrows to what is typed. A provider
                        // can list hundreds of models, which is why this is
                        // a field with suggestions and not a plain list.
                        const field = document.getElementById('ai-model') as HTMLInputElement | null
                        field?.focus()
                        field?.select()
                      }
                      // Not a success: there is nothing to pick from.
                      else setEmpty(true)
                    })
                  }
                >
                  {busy === 'models' ? 'Listing…' : 'List models'}
                </Button>
              </div>
            </Field>
            <div className="option-list border-b-0">
              <SettingSwitch
                label="Use the decision model during checks"
                description="When off, only the built-in checks run. Each recording is sent once: its title, artist, album and year go to the endpoint above, with your rules."
                checked={enabled}
                onChange={setEnabled}
              />
            </div>
            {/* Beside what it tests, so the footer holds only the two ways to finish. */}
            <div>
              <Button
                variant="secondary"
                size="sm"
                busy={working}
                pending={busy === 'test'}
                onClick={() =>
                  void run('test', true, async () => {
                    const body = await action<{ message: string }>('ai-test', form)
                    setResult(body.message)
                  })
                }
              >
                {busy === 'test' ? 'Testing…' : 'Test connection'}
              </Button>
              {/* Out of the layout while it has nothing to show, so it leaves no gap above the footer. */}
              <div
                ref={outcome}
                className="scroll-mb-5 space-y-4 [&:has(p)]:mt-4 [&:not(:has(p))]:sr-only"
              >
                {error ? (
                  <p role="alert" className="form-error">
                    <Reason>{error}</Reason>
                  </p>
                ) : null}
                {/* Always in the dialog, so a result that appears later is announced. */}
                <div role="status" className="empty:hidden">
                  {result ? (
                    <p className="form-result">
                      <Check className="mt-0.5 size-4" />
                      {result}
                    </p>
                  ) : null}
                  {empty ? (
                    <p className="inline-note">
                      The endpoint listed no models. Type the model name in the Model field.
                    </p>
                  ) : null}
                </div>
              </div>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" busy={working} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" busy={working} pending={busy === 'save'}>
              {busy === 'save' ? 'Saving…' : 'Save decision model'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
