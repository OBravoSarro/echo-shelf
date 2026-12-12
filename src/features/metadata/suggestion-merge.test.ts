import { describe, expect, it } from 'vitest'
import type { EnrichedMetadataCandidate } from './book-enrichment'
import { type CurrentBookValues, buildSuggestionRows, isEmptyValue } from './suggestion-merge'

const current = (overrides: Partial<CurrentBookValues> = {}): CurrentBookValues => ({
  title: 'Dune',
  author: 'Frank Herbert',
  narrator: 'Simon Vance',
  description: 'Texto propio',
  publisher: 'Ace',
  publishedYear: '1965',
  genres: 'Sci-Fi',
  isbn: '9780441172719',
  hasCover: true,
  coverUrl: 'https://drive.google.com/thumbnail?id=abc',
  ...overrides,
})

const candidate = (overrides: Partial<EnrichedMetadataCandidate> = {}): EnrichedMetadataCandidate => ({
  source: 'audible',
  title: 'Dune (Edicion Audible)',
  author: 'Frank Herbert',
  narrator: 'Scott Brick',
  description: 'Sinopsis de Audible',
  publisher: 'Macmillan Audio',
  publishedYear: 2007,
  genres: ['Ciencia ficcion'],
  isbn: '9781427202000',
  coverUrl: 'https://m.media-amazon.com/images/I/x._SL1000_.jpg',
  ...overrides,
})

const byKey = (rows: ReturnType<typeof buildSuggestionRows>) => Object.fromEntries(rows.map((row) => [row.key, row]))

describe('buildSuggestionRows', () => {
  it('nunca marca por defecto un campo que ya tiene valor, incluidos titulo y portada', () => {
    const rows = buildSuggestionRows(current(), candidate())
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((row) => row.defaultSelected === false)).toBe(true)
    expect(byKey(rows).title.current).toBe('Dune')
    expect(byKey(rows).cover.current).toBe('Portada actual')
  })

  it('trata el autor y el narrador de relleno de la app como vacios', () => {
    const rows = byKey(buildSuggestionRows(current({ author: 'Autor sin clasificar', narrator: 'Narrador desconocido' }), candidate()))
    expect(rows.author.defaultSelected).toBe(true)
    expect(rows.narrator.defaultSelected).toBe(true)
    expect(rows.title.defaultSelected).toBe(false)
  })

  it('omite los campos que ya coinciden (sin distinguir mayusculas ni espacios)', () => {
    const rows = byKey(buildSuggestionRows(current({ author: '  frank   HERBERT ' }), candidate()))
    expect(rows.author).toBeUndefined()
  })

  it('rellena por defecto los vacios y deja el resto sin marcar', () => {
    const rows = byKey(buildSuggestionRows(current({ narrator: 'Narrador desconocido', description: '', hasCover: false, coverUrl: undefined }), candidate()))
    expect(rows.narrator.defaultSelected).toBe(true)
    expect(rows.description.defaultSelected).toBe(true)
    expect(rows.cover.defaultSelected).toBe(true)
    expect(rows.title.defaultSelected).toBe(false)
    expect(rows.publisher.defaultSelected).toBe(false)
  })

  it('no propone campos que la sugerencia no trae', () => {
    const rows = byKey(buildSuggestionRows(current(), candidate({ narrator: undefined, coverUrl: undefined, genres: undefined, isbn: undefined })))
    expect(rows.narrator).toBeUndefined()
    expect(rows.cover).toBeUndefined()
    expect(rows.genres).toBeUndefined()
    expect(rows.isbn).toBeUndefined()
  })

  it('no propone la portada si es la misma que ya hay', () => {
    const same = 'https://covers.openlibrary.org/b/id/1-L.jpg'
    expect(byKey(buildSuggestionRows(current({ coverUrl: same }), candidate({ coverUrl: same }))).cover).toBeUndefined()
  })
})

describe('isEmptyValue', () => {
  it('trata vacios y valores de relleno como vacios', () => {
    expect(isEmptyValue('')).toBe(true)
    expect(isEmptyValue('   ')).toBe(true)
    expect(isEmptyValue('Narrador Desconocido')).toBe(true)
    expect(isEmptyValue('Frank Herbert')).toBe(false)
  })
})
