'use client'

import * as React from 'react'

import { Reason } from '@/components/reason'
import { Plus, Xmark } from '@/components/icons'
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
  DialogError,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { actionError } from '@/lib/api'
import { presetOf, RULE_INFO, RULE_PRESETS, type RuleId, type Rules } from '@/lib/bridge/rules'
import { action } from './api'

/** Most rules a person can write in their own words. The server keeps the same limit. */
const MAX_CUSTOM = 20
const EXAMPLES = [
  'No Christmas or holiday songs',
  'Prefer the explicit version over the clean one',
  'The album version, not the single edit',
]

/*
 * The library rules, in the order a person thinks about them: a starting
 * point, then the kinds of recording to flag, then the limits that need a
 * value, then anything else in their own words.
 */
export function RulesPanel({
  rules,
  modelOn,
  onClose,
  onSaved,
}: {
  rules: Rules
  /** Whether the decision model is on. Rules in a person's own words need it. */
  modelOn: boolean
  onClose(): void
  onSaved(): void
}) {
  const [flag, setFlag] = React.useState(rules.flag)
  const [from, setFrom] = React.useState(rules.yearFrom?.toString() ?? '')
  const [to, setTo] = React.useState(rules.yearTo?.toString() ?? '')
  const [blocked, setBlocked] = React.useState(rules.blocked.join(', '))
  const [custom, setCustom] = React.useState(rules.custom)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const [yearError, setYearError] = React.useState('')
  const [yearTries, setYearTries] = React.useState(0)
  // Which of the two years the error is about: one of them, or both when they are in the wrong order.
  const [yearBad, setYearBad] = React.useState({ from: false, to: false })
  const preset = presetOf({ ...rules, flag })
  const lastRule = React.useRef<HTMLInputElement>(null)
  const ruleList = React.useRef<HTMLUListElement>(null)
  const addRule = React.useRef<HTMLButtonElement>(null)
  const added = React.useRef(false)
  const removed = React.useRef<number | null>(null)
  React.useEffect(() => {
    // A rule just added is the one to type in.
    if (added.current) lastRule.current?.focus()
    added.current = false
    // Removing a rule takes its button, and focus, with it. Focus goes to the
    // rule now in that place, or the one before it, or the button that adds one.
    if (removed.current !== null) {
      const fields = ruleList.current?.querySelectorAll('input') ?? []
      ;(fields[removed.current] ?? fields[removed.current - 1] ?? addRule.current)?.focus()
    }
    removed.current = null
  }, [custom.length])

  const save = async () => {
    setError('')
    const year = (value: string) => (value.trim() ? Number(value) : null)
    const yearFrom = year(from)
    const yearTo = year(to)
    const invalid = (value: number | null) =>
      value !== null && (!Number.isInteger(value) || value < 1880 || value > 2200)
    const badYear = { from: invalid(yearFrom), to: invalid(yearTo) }
    const reversed =
      !badYear.from && !badYear.to && yearFrom !== null && yearTo !== null && yearFrom > yearTo
    const message =
      badYear.from || badYear.to
        ? 'Enter each year as four digits, such as 1985, or leave it empty.'
        : reversed
          ? 'The first year must not be after the last year.'
          : ''
    setYearError(message)
    setYearTries((tries) => tries + 1)
    // Only a year that is wrong is marked. The order is about both.
    setYearBad(reversed ? { from: true, to: true } : badYear)
    if (message) {
      document.getElementById(badYear.to && !badYear.from ? 'rules-to' : 'rules-from')?.focus()
      return
    }
    setBusy(true)
    try {
      await action('rules-save', {
        rules: {
          flag,
          yearFrom,
          yearTo,
          blocked: blocked.split(/[,\n]/),
          custom,
        },
      })
      onSaved()
    } catch (err) {
      setError(actionError(err, 'The rules were not saved.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent busy={busy} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Library rules</DialogTitle>
          <DialogDescription>
            What a recording has to be to belong in your playlists. A recording flagged by your
            rules is listed for you to decide on. It is never added, replaced or removed on its own.
          </DialogDescription>
        </DialogHeader>
        <form
          className="dialog-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <DialogBody className="space-y-6">
            <Field
              label="Preset"
              htmlFor="rules-preset"
              help={`${preset ? preset.hint : 'Your own selection of the switches below.'} Choosing a preset resets the switches below.`}
            >
              <Select
                value={preset?.id ?? 'custom'}
                onValueChange={(id) => {
                  const next = RULE_PRESETS.find((item) => item.id === id)
                  if (next) setFlag(next.flag)
                }}
              >
                <SelectTrigger
                  id="rules-preset"
                  className="select-wrap"
                  aria-describedby={describedBy('rules-preset', { help: true })}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RULE_PRESETS.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                  {preset ? null : <SelectItem value="custom">Custom</SelectItem>}
                </SelectContent>
              </Select>
            </Field>

            <fieldset>
              <legend className="form-legend">Flag these recordings</legend>
              <div className="option-list">
                {RULE_INFO.map((rule) => (
                  <SettingSwitch
                    key={rule.id}
                    label={rule.name}
                    description={rule.hint}
                    checked={flag[rule.id]}
                    onChange={(value) =>
                      setFlag((current) => ({ ...current, [rule.id as RuleId]: value }))
                    }
                  />
                ))}
              </div>
            </fieldset>

            <fieldset>
              <legend className="form-legend">Released between</legend>
              <div className="flex items-center gap-3">
                <Input
                  id="rules-from"
                  aria-label="First year"
                  inputMode="numeric"
                  maxLength={4}
                  placeholder="Any"
                  className="w-24"
                  value={from}
                  onChange={(event) => {
                    setFrom(event.target.value.replace(/\D/g, ''))
                    setYearError('')
                    setYearBad({ from: false, to: false })
                  }}
                  aria-invalid={yearBad.from ? true : undefined}
                  aria-describedby={
                    yearBad.from ? 'rules-years-error rules-years-help' : 'rules-years-help'
                  }
                />
                <span className="text-footnote text-muted-foreground">and</span>
                <Input
                  id="rules-to"
                  aria-label="Last year"
                  inputMode="numeric"
                  maxLength={4}
                  placeholder="Any"
                  className="w-24"
                  value={to}
                  onChange={(event) => {
                    setTo(event.target.value.replace(/\D/g, ''))
                    setYearError('')
                    setYearBad({ from: false, to: false })
                  }}
                  aria-invalid={yearBad.to ? true : undefined}
                  aria-describedby={
                    yearBad.to ? 'rules-years-error rules-years-help' : 'rules-years-help'
                  }
                />
              </div>
              {yearError ? (
                // A new element for each try, which is scrolled to after the field that takes focus.
                <DialogError key={yearTries} id="rules-years-error" className="form-error mt-2">
                  {yearError}
                </DialogError>
              ) : null}
              <p id="rules-years-help" className="form-help mt-2">
                Leave both empty for no limit. The date is the one the service gives, which for a
                reissue can be later than the song. The decision model judges by when the song first
                came out.
              </p>
            </fieldset>

            <Field
              label="Blocked words"
              htmlFor="rules-blocked"
              help="Separate with commas. A recording with one of these in its title, artist or album is flagged."
            >
              <Input
                id="rules-blocked"
                value={blocked}
                onChange={(event) => setBlocked(event.target.value)}
                placeholder="karaoke, Kidz Bop"
                autoComplete="off"
                aria-describedby={describedBy('rules-blocked', { help: true })}
              />
            </Field>

            <fieldset>
              <legend className="form-legend">Your own rules</legend>
              <p className="form-help mb-3">
                One rule in each field, in plain words. The decision model reads them and applies
                them to each recording.
                {modelOn
                  ? ''
                  : ' It is not set up yet, so these have no effect until it is: Settings, Decision model.'}
              </p>
              <ul ref={ruleList} className="rule-list">
                {custom.map((rule, index) => (
                  <li key={index}>
                    <Input
                      ref={index === custom.length - 1 ? lastRule : undefined}
                      aria-label={`Rule ${index + 1}`}
                      value={rule}
                      maxLength={300}
                      placeholder={EXAMPLES[index % EXAMPLES.length]}
                      onChange={(event) =>
                        setCustom((current) =>
                          current.map((item, at) => (at === index ? event.target.value : item)),
                        )
                      }
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove rule ${index + 1}`}
                      onClick={() => {
                        removed.current = index
                        setCustom((current) => current.filter((_, at) => at !== index))
                      }}
                    >
                      <Xmark className="size-4" />
                    </Button>
                  </li>
                ))}
              </ul>
              {custom.length < MAX_CUSTOM ? (
                <Button
                  ref={addRule}
                  variant="secondary"
                  size="sm"
                  className={custom.length ? 'mt-3' : undefined}
                  onClick={() => {
                    added.current = true
                    setCustom((current) => [...current, ''])
                  }}
                >
                  <Plus className="size-4" />
                  Add a rule
                </Button>
              ) : null}
            </fieldset>
            {error ? (
              <DialogError className="form-error">
                <Reason>{error}</Reason>
              </DialogError>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" busy={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" busy={busy} pending={busy}>
              {busy ? 'Saving…' : 'Save rules'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
