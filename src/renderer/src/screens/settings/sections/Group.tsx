import type { ReactNode } from 'react'

interface Props {
  title: string
  /** A sign beside the heading ("Recommended"). */
  sign?: ReactNode
  /** `h3` when the page around the block already has its own `h2`, as a wizard page does. */
  heading?: 'h2' | 'h3'
  /** Inside a wizard page the page already has its heading and frame: no box, no title. */
  bare?: boolean
  children: ReactNode
}

/** One Settings block (stone panel with a pixel heading), or just its content in the wizard. */
export function Group({ title, sign, heading: Heading = 'h2', bare, children }: Props) {
  if (bare) return <div className="bare">{children}</div>
  return (
    <section className="grp">
      <Heading>
        {title}
        {sign}
      </Heading>
      {children}
    </section>
  )
}
