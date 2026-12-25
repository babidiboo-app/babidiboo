import { describe, expect, it } from 'vitest'
import { matchAudiobook, saysAudiobook, withoutAudioWords } from './audio'
import type { WantedBook } from './types'

const pride: WantedBook = { kind: 'book', titles: ['Pride and Prejudice', 'Orgueil et Préjugés'], authors: ['Jane Austen'], volume: null }
const hobbit: WantedBook = { kind: 'book', titles: ['The Hobbit'], authors: ['J.R.R. Tolkien'], volume: null }

describe('matchAudiobook', () => {
  // Names seen on torrent sites.
  it.each([
    ['Pride and Prejudice - Jane Austen:Rosamunde Pike', pride, { reader: 'Rosamunde Pike' }],
    ['PRIDE AND PREJUDICE - Jane Austen. Read Kate Reading {FerraBit}', pride, { reader: 'Kate Reading' }],
    ["JRR Tolkien's The Hobbit Audiobook with Rob Inglis", hobbit, { reader: 'Rob Inglis' }],
    ['Audiobook-Pride and Prejudice by Jane Austen [Librivox]', pride, { reader: null, publisher: 'LibriVox' }],
    ["Pride and Prejudice by Jane Austen's - a Librivox Audio Book", pride, { publisher: 'LibriVox' }],
    ['Jane Austen-Pride and Prejudice', pride, { reader: null, publisher: null, form: null }],
    ['Jane Austen - Pride and Prejudice BBC 2014 [Dramatised]', pride, { form: 'dramatised' }],
    ['Jane Austen - Pride and Prejudice (Abridged) MP3', pride, { form: 'abridged', parsed: { format: 'mp3' } }],
    ['Jane Austen - Pride and Prejudice (Unabridged)', pride, { form: null }],
    ['The.Hobbit.J.R.R.Tolkien.Audiobook.MP3-JD07', hobbit, { reader: null, parsed: { format: 'mp3' } }],
    ['Jane Austen - Orgueil et Préjugés [Livre audio]', pride, { parsed: { language: 'fr' } }]
  ])('reads %s', (name, wanted, expected) => {
    expect(matchAudiobook(name, wanted)).toMatchObject(expected)
  })

  it.each([['[Audiobook] 3 Jane Austen Books - Pride and Prejudice, Sense and Sensibility'], ['Jane Austen - Emma [Audiobook]']])('refuses %s', (name) => {
    expect(matchAudiobook(name, pride)).toBeNull()
  })
})

describe('the words that say audiobook', () => {
  it('knows them in several languages, and not inside another word', () => {
    expect(['Dune Audiobook', 'Dune Hörbuch', 'Dune livre audio', 'Dune.m4b'].every(saysAudiobook)).toBe(true)
    expect(['Dune epub', 'Audiobookish Dune'].some(saysAudiobook)).toBe(false)
  })

  it('leaves them out of what the catalog is asked, unless nothing else was typed', () => {
    expect(withoutAudioWords('dune audiobook')).toBe('dune')
    expect(withoutAudioWords('Dune Hörbuch')).toBe('Dune')
    expect(withoutAudioWords('audiobook')).toBe('audiobook')
  })
})
