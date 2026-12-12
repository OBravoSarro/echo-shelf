import type { EnrichedMetadataCandidate } from './book-enrichment'

export type SuggestionFieldKey =
  | 'title'
  | 'author'
  | 'narrator'
  | 'description'
  | 'publisher'
  | 'publishedYear'
  | 'genres'
  | 'isbn'
  | 'cover'

/** Valores del formulario tal y como estan escritos ahora (año y generos como texto). */
export interface CurrentBookValues {
  title: string
  author: string
  narrator: string
  description: string
  publisher: string
  publishedYear: string
  genres: string
  isbn: string
  /** Hay portada (la de la carpeta de Drive o una ya elegida). */
  hasCover: boolean
  coverUrl?: string
}

export interface SuggestionRow {
  key: SuggestionFieldKey
  label: string
  current: string
  suggested: string
  /** Solo viene marcado si el campo esta vacio: lo que ya tienes no se pisa sin que lo marques. */
  defaultSelected: boolean
}

const LABELS: Record<SuggestionFieldKey, string> = {
  title: 'Titulo',
  author: 'Autor',
  narrator: 'Narrador',
  description: 'Descripcion',
  publisher: 'Editorial',
  publishedYear: 'Ano',
  genres: 'Generos',
  isbn: 'ISBN',
  cover: 'Portada',
}

// Valores que pone la app cuando no sabe el dato: cuentan como vacios.
const PLACEHOLDERS = new Set(['autor sin clasificar', 'narrador desconocido'])

const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase()

export const isEmptyValue = (value: string): boolean => {
  const normalized = normalize(value)
  return normalized === '' || PLACEHOLDERS.has(normalized)
}

/**
 * Campos en los que la sugerencia aporta algo distinto de lo que ya hay.
 * No toca nada: solo describe las diferencias para que el usuario elija.
 */
export const buildSuggestionRows = (current: CurrentBookValues, candidate: EnrichedMetadataCandidate): SuggestionRow[] => {
  const rows: SuggestionRow[] = []
  const addText = (key: Exclude<SuggestionFieldKey, 'cover'>, currentValue: string, suggestedValue: string | undefined) => {
    const suggested = suggestedValue?.trim()
    if (!suggested) return
    if (normalize(currentValue) === normalize(suggested)) return
    rows.push({ key, label: LABELS[key], current: currentValue.trim(), suggested, defaultSelected: isEmptyValue(currentValue) })
  }

  addText('title', current.title, candidate.title)
  addText('author', current.author, candidate.author)
  addText('narrator', current.narrator, candidate.narrator)
  addText('description', current.description, candidate.description)
  addText('publisher', current.publisher, candidate.publisher)
  addText('publishedYear', current.publishedYear, candidate.publishedYear ? String(candidate.publishedYear) : undefined)
  addText('genres', current.genres, candidate.genres?.join(', '))
  addText('isbn', current.isbn, candidate.isbn)

  if (candidate.coverUrl && candidate.coverUrl !== current.coverUrl) {
    rows.push({
      key: 'cover',
      label: LABELS.cover,
      current: current.hasCover ? 'Portada actual' : '',
      suggested: candidate.coverUrl,
      defaultSelected: !current.hasCover,
    })
  }
  return rows
}
