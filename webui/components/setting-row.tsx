'use client'

import * as React from 'react'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

/*
 * The settings vocabulary. Three shapes cover every control on the page, which
 * keeps label placement, description wording and spacing the same throughout.
 */

/** The ids of the row a control sits in, so a group control can name itself. */
const RowIds = React.createContext<{ labelledBy?: string; describedBy?: string }>({})

export function SettingGroup({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: React.ReactNode
}) {
  const headingId = React.useId()
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="section-title mb-1">
        {title}
      </h2>
      {description ? <p className="form-help mb-3 max-w-[60ch]">{description}</p> : null}
      <div className="group-list mt-3">{children}</div>
    </section>
  )
}

export function SettingRow({
  label,
  description,
  htmlFor,
  children,
  stacked,
  error,
}: {
  label: string
  description?: React.ReactNode
  htmlFor?: string
  /** Why the current value was not saved. Shown under the control. */
  error?: string
  children: React.ReactNode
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
      describedBy: description ? descriptionId : undefined,
    }),
    [htmlFor, labelId, description, descriptionId],
  )
  return (
    <div
      className={cn(
        'gap-3 px-4 py-3.5',
        stacked ? 'flex flex-col' : 'flex flex-col sm:flex-row sm:items-center sm:justify-between',
      )}
    >
      <div className="min-w-0 space-y-0.5">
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
        {error ? (
          <p id={errorId} className="form-error mt-1.5">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  )
}

export function SettingSwitch({
  label,
  description,
  checked,
  onChange,
}: {
  label: string
  description?: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  const id = React.useId()
  return (
    <SettingRow label={label} description={description} htmlFor={id}>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </SettingRow>
  )
}

/*
 * A segmented picker, built as a radiogroup so the selected option is
 * announced and not only shown by its fill. Inside a SettingRow it takes its
 * name and description from the row; elsewhere pass `label`.
 */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  columns,
  describedBy,
}: {
  label?: string
  value: T
  options: { value: T; label: string; hint?: string }[]
  onChange: (value: T) => void
  columns?: boolean
  describedBy?: string
}) {
  const groupId = React.useId()
  const row = React.useContext(RowIds)
  const refs = React.useRef<(HTMLButtonElement | null)[]>([])
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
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
    onChange(options[next].value)
    refs.current[next]?.focus()
  }

  return (
    <div
      role="radiogroup"
      aria-label={row.labelledBy ? undefined : label}
      aria-labelledby={row.labelledBy}
      aria-describedby={describedBy ?? row.describedBy}
      className={cn(
        'gap-1 rounded-3xl bg-muted p-1',
        // More than four options do not fit one row on a phone: three even columns there.
        columns
          ? 'flex w-full flex-col'
          : options.length > 4
            ? 'grid grid-cols-3 sm:inline-flex'
            : 'inline-flex',
      )}
    >
      {options.map((option, index) => {
        const selected = option.value === value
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
              onClick={() => onChange(option.value)}
              className={cn(
                'min-h-8 rounded-full px-3 text-footnote whitespace-nowrap transition-colors pointer-coarse:min-h-11',
                selected
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {option.label}
            </button>
            {/* title= is invisible to keyboard and screen-reader users. */}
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
  describedBy,
  value,
  onCommit,
  min,
  max,
  suffix,
  className,
}: {
  id?: string
  describedBy?: string
  value: number
  onCommit: (value: number) => void
  min?: number
  max?: number
  suffix?: string
  className?: string
}) {
  const [draft, setDraft] = React.useState(String(value))
  const [editing, setEditing] = React.useState(false)

  React.useEffect(() => {
    if (!editing) setDraft(String(value))
  }, [value, editing])

  const commit = () => {
    setEditing(false)
    const parsed = Number(draft)
    if (!Number.isFinite(parsed)) {
      setDraft(String(value))
      return
    }
    let next = Math.round(parsed)
    if (min !== undefined) next = Math.max(min, next)
    if (max !== undefined) next = Math.min(max, next)
    setDraft(String(next))
    if (next !== value) onCommit(next)
  }

  return (
    <div className="flex items-center gap-2">
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        aria-describedby={describedBy}
        value={draft}
        min={min}
        max={max}
        onFocus={() => setEditing(true)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
        className={cn('tnum w-20', className)}
      />
      {suffix ? <span className="text-footnote text-muted-foreground">{suffix}</span> : null}
    </div>
  )
}
