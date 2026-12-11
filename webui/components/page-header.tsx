import * as React from 'react'

/*
 * Every screen starts the same way: one heading, at most one line that states
 * a fact the heading cannot, and at most one main action on the right.
 */
export function PageHeader({
  title,
  lede,
  children,
}: {
  title: React.ReactNode
  lede?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <header className="page-header">
      <div className="min-w-0">
        <h1 className="page-title">{title}</h1>
        {lede ? <p className="page-lede">{lede}</p> : null}
      </div>
      {children}
    </header>
  )
}
