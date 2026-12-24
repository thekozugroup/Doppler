'use client'

import * as React from 'react'

import { Reason } from '@/components/reason'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

/*
 * The settings vocabulary. Three shapes cover every control on the page, which
 * keeps label placement, description wording and spacing the same throughout.
 */

/** The ids of the row a control sits in, so a group control can name itself. */
const RowIds = React.createContext<{
  labelledBy?: string
  describedBy?: string
  /** The row is showing why its value was not saved. */
  invalid?: boolean
}>({})

export function SettingGroup({
  id,
  title,
  description,
  children,
}: {
  /** For a link that leads to this group. */
  id?: string
  title: string
  description?: React.ReactNode
  children: React.ReactNode
}) {
  const headingId = React.useId()
  return (
    <section id={id} aria-labelledby={headingId} className="section-split scroll-mt-20">
      <div className="section-split-head">
        <h2 id={headingId} tabIndex={-1} className="section-title mb-1">
          {title}
        </h2>
        {description ? (
          <p className="form-help max-w-[60ch] lg:max-w-[44ch]">{description}</p>
        ) : null}
      </div>
      <div className="group-list">{children}</div>
    </section>
  )
}

export function SettingRow({
  label,
  description,
  htmlFor,
  children,
  stacked,
  inline,
  error,
}: {
  label: string
  description?: React.ReactNode
  htmlFor?: string
  /** Why the current value was not saved. Shown under the control. */
  error?: string
  children: React.ReactNode
  /** Keep the control beside the label at every width: for a switch. */
  inline?: boolean
  /** Put the control on its own line — for wide inputs like file paths. */
  stacked?: boolean
}) {
  const generatedId = React.useId()
  const id = htmlFor ?? generatedId
  // Derived from the control id, so a caller that renders its own input can
  // point aria-describedby at them.
  const descriptionId = `${id}-description`
  const errorId = `${id}-error`
  const labelId = `${id}-label`
  const ids = React.useMemo(
    () => ({
      labelledBy: htmlFor ? undefined : labelId,
      // The error is part of the description, so it is read again on
      // returning to the control and not only when it appears.
      describedBy:
        [description ? descriptionId : '', error ? errorId : ''].filter(Boolean).join(' ') ||
        undefined,
      invalid: Boolean(error),
    }),
    [htmlFor, labelId, description, descriptionId, error, errorId],
  )
  return (
    <div
      className={cn(
        'gap-x-6 gap-y-3 py-3.5',
        stacked
          ? 'flex flex-col'
          : inline
            ? 'flex flex-wrap items-center justify-between'
            : 'flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between',
      )}
    >
      <div className={cn('min-w-0 space-y-0.5', !stacked && 'flex-1')}>
        {/* A label needs a field to point at. A group of options is named by id instead. */}
        {htmlFor ? (
          <Label htmlFor={id} className="block">
            {label}
          </Label>
        ) : (
          <p id={labelId} className="text-subhead font-medium">
            {label}
          </p>
        )}
        {description ? (
          <p id={descriptionId} className="form-help max-w-[56ch]">
            {description}
          </p>
        ) : null}
      </div>
      <div className={cn('shrink-0', stacked && 'w-full')}>
        <RowIds.Provider value={ids}>{children}</RowIds.Provider>
      </div>
      {/* On its own line across the row, so a long reason wraps and does not
          squeeze the label. */}
      {error ? (
        <p id={errorId} role="alert" className="form-error -mt-1.5 w-full">
          <Reason>{error}</Reason>
        </p>
      ) : null}
    </div>
  )
}

export function SettingSwitch({
  label,
  description,
  checked,
  onChange,
  error,
}: {
  label: string
  description?: React.ReactNode
  checked: boolean
  onChange: (value: boolean) => void
  error?: string
}) {
  const id = React.useId()
  return (
    <SettingRow label={label} description={description} htmlFor={id} error={error} inline>
      <RowSwitch id={id} checked={checked} onChange={onChange} />
    </SettingRow>
  )
}

/** The switch of a SettingSwitch. Separate, so it can read the ids of its row. */
function RowSwitch({
  id,
  checked,
  onChange,
}: {
  id: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  const row = React.useContext(RowIds)
  return (
    <Switch
      id={id}
      aria-describedby={row.describedBy}
      aria-invalid={row.invalid || undefined}
      checked={checked}
      onCheckedChange={onChange}
    />
  )
}

/** One of many: a select that takes its name and description from the row. */
export function SettingSelect<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  const row = React.useContext(RowIds)
  return (
    <Select value={value} onValueChange={(next) => next !== value && onChange(next as T)}>
      <SelectTrigger
        aria-labelledby={row.labelledBy}
        aria-describedby={row.describedBy}
        aria-invalid={row.invalid || undefined}
        className="w-40"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/*
 * A segmented picker, built as a radiogroup so the selected option is
 * announced and not only shown by its fill. Inside a SettingRow it takes its
 * name and description from the row; elsewhere pass `labelledBy`.
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  labelledBy,
}: {
  value: T
  options: { value: T; label: string; hint?: string }[]
  onChange: (value: T) => void
  /** The id of visible text that names the group, when it is not in a SettingRow. */
  labelledBy?: string
}) {
  const groupId = React.useId()
  const row = React.useContext(RowIds)
  const refs = React.useRef<(HTMLButtonElement | null)[]>([])
  // Arrow keys select as they move, as a radio group does. The option moved
  // to is shown as chosen at once and sent after a pause, so passing over
  // options on the way to another does not save each one.
  const [moving, setMoving] = React.useState<T | null>(null)
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const shown = moving ?? value
  // Choosing the option that is already chosen changes nothing, so nothing is sent.
  const choose = (next: T) => {
    clearTimeout(timer.current)
    setMoving(null)
    if (next !== value) onChange(next)
  }
  const move = (next: T) => {
    clearTimeout(timer.current)
    setMoving(next)
    timer.current = setTimeout(() => choose(next), 400)
  }
  React.useEffect(() => () => clearTimeout(timer.current), [])
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === shown),
  )

  // The radiogroup keyboard contract: one tab stop for the group, arrows to
  // move between options.
  const onKeyDown = (event: React.KeyboardEvent, index: number) => {
    const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End']
    if (!keys.includes(event.key)) return
    event.preventDefault()
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown'
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? options.length - 1
          : (index + (forward ? 1 : -1) + options.length) % options.length
    move(options[next].value)
    refs.current[next]?.focus()
  }

  return (
    <div
      role="radiogroup"
      // Leaving the group sends what the arrows moved to, without the pause.
      onBlur={(event) => {
        if (moving !== null && !event.currentTarget.contains(event.relatedTarget)) choose(moving)
      }}
      aria-labelledby={labelledBy ?? row.labelledBy}
      aria-describedby={row.describedBy}
      aria-invalid={row.invalid || undefined}
      className={cn(
        'max-w-full gap-1 rounded-md bg-secondary p-1',
        // Four options do not fit the narrowest phones in a row: even columns there.
        options.length > 3 ? 'grid grid-cols-2 min-[23rem]:inline-flex' : 'inline-flex',
      )}
    >
      {options.map((option, index) => {
        const selected = option.value === shown
        const hintId = option.hint ? `${groupId}-${index}` : undefined
        return (
          <React.Fragment key={option.value}>
            <button
              ref={(node) => {
                refs.current[index] = node
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-describedby={hintId}
              // Roving tabindex: the group is one stop, arrows move within it.
              tabIndex={index === selectedIndex ? 0 : -1}
              onKeyDown={(event) => onKeyDown(event, index)}
              onClick={() => choose(option.value)}
              className={cn(
                'min-h-8 rounded-sm px-3 text-footnote whitespace-nowrap transition-colors pointer-coarse:min-h-11',
                selected
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {option.label}
            </button>
            {/* The hint is read with the option; it is not shown. */}
            {hintId ? (
              <span id={hintId} className="sr-only">
                {option.hint}
              </span>
            ) : null}
          </React.Fragment>
        )
      })}
    </div>
  )
}

/**
 * A number field that tolerates an empty box: the raw text is held while
 * editing and only committed, clamped to its range, when focus leaves.
 */
export function NumberField({
  id,
  value,
  saved = value,
  onCommit,
  min,
  max,
}: {
  id?: string
  value: number
  /** What is stored, when `value` may hold a number whose save failed. */
  saved?: number
  onCommit: (value: number) => void
  min?: number
  max?: number
}) {
  const row = React.useContext(RowIds)
  const [draft, setDraft] = React.useState(String(value))
  const [editing, setEditing] = React.useState(false)

  React.useEffect(() => {
    if (!editing) setDraft(String(value))
  }, [value, editing])

  const commit = () => {
    setEditing(false)
    const parsed = Number(draft)
    // An emptied box is not an answer: Number('') is 0, which would be saved
    // as the lowest value allowed.
    if (!draft.trim() || !Number.isFinite(parsed)) {
      setDraft(String(saved))
      if (saved !== value) onCommit(saved)
      return
    }
    let next = Math.round(parsed)
    if (min !== undefined) next = Math.max(min, next)
    if (max !== undefined) next = Math.min(max, next)
    setDraft(String(next))
    // Compared with what is stored, so a number whose save failed is sent
    // again by leaving the field once more.
    if (next !== saved || next !== value) onCommit(next)
  }

  return (
    <Input
      id={id}
      type="number"
      inputMode="numeric"
      aria-describedby={row.describedBy}
      aria-invalid={row.invalid || undefined}
      value={draft}
      min={min}
      max={max}
      onFocus={() => setEditing(true)}
      onChange={(event) => {
        setEditing(true)
        setDraft(event.target.value)
      }}
      onBlur={commit}
      // Enter saves and leaves focus in the field.
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit()
      }}
      className="tnum w-20"
    />
  )
}
