import { useState } from 'react'
import { Poster } from './Poster'

interface Props {
  src: string | null
  /** Shown when there is no picture at `src`: another cover of the same book. */
  fallback: string | null
  alt?: string
}

/** The cover of an edition in a gallery, as wide as its tile. */
export function Cover({ src, fallback, alt }: Props) {
  const [missing, setMissing] = useState(false)
  return <Poster fluid whenSeen src={missing ? fallback : (src ?? fallback)} onMiss={() => setMissing(true)} alt={alt} />
}
