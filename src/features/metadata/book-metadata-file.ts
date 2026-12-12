import { z } from 'zod'
import type { Audiobook } from '../../domain/audiobook'
import { isDriveHostedCoverUrl } from '../library/cover-url'

/** Nombre del fichero que vive junto al audio, en la carpeta Drive del libro. */
export const BOOK_METADATA_FILE_NAME = 'metadata.json'
export const BOOK_METADATA_FILE_VERSION = 1

export type BookMetadataPatch = Partial<
  Pick<Audiobook, 'title' | 'author' | 'narrator' | 'description' | 'coverUrl' | 'coverFileId' | 'publisher' | 'publishedYear' | 'genres' | 'isbn'>
>

/** Campos editables del libro (los que viajan en un parche de metadatos). */
export const BOOK_METADATA_KEYS = [
  'title',
  'author',
  'narrator',
  'description',
  'coverUrl',
  'coverFileId',
  'publisher',
  'publishedYear',
  'genres',
  'isbn',
] as const satisfies readonly (keyof BookMetadataPatch)[]

/**
 * Lectura tolerante: el fichero puede estar editado a mano, asi que un campo
 * con el tipo equivocado se descarta (`catch`) sin invalidar el resto, y las
 * claves desconocidas se ignoran.
 */
const optionalText = z.string().optional().catch(undefined)

const bookMetadataFileSchema = z.object({
  version: z.number().optional().catch(undefined),
  title: optionalText,
  author: optionalText,
  narrator: optionalText,
  description: optionalText,
  publisher: optionalText,
  isbn: optionalText,
  coverUrl: optionalText,
  publishedYear: z.union([z.number(), z.string()]).optional().catch(undefined),
  genres: z.array(z.string()).optional().catch(undefined),
})

const clean = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

const toYear = (value: number | string | undefined): number | undefined => {
  if (value === undefined) return undefined
  const year = typeof value === 'number' ? value : Number(value.trim())
  return Number.isInteger(year) && year > 0 ? year : undefined
}

/**
 * Convierte el contenido de un metadata.json en un parche de metadatos.
 * Devuelve `undefined` si no es JSON valido o no es un objeto. Solo incluye las
 * claves con valor: lo que falte en el fichero no pisa lo inferido de la carpeta.
 */
export const parseBookMetadataFile = (text: string): BookMetadataPatch | undefined => {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return undefined
  }
  const parsed = bookMetadataFileSchema.safeParse(raw)
  if (!parsed.success) return undefined
  const data = parsed.data

  const patch: BookMetadataPatch = {}
  const title = clean(data.title)
  const author = clean(data.author)
  const narrator = clean(data.narrator)
  const description = clean(data.description)
  const publisher = clean(data.publisher)
  const isbn = clean(data.isbn)
  const coverUrl = clean(data.coverUrl)
  const publishedYear = toYear(data.publishedYear)
  const genres = data.genres?.map((item) => item.trim()).filter(Boolean)

  if (title) patch.title = title
  if (author) patch.author = author
  if (narrator) patch.narrator = narrator
  if (description) patch.description = description
  if (publisher) patch.publisher = publisher
  if (isbn) patch.isbn = isbn
  if (publishedYear) patch.publishedYear = publishedYear
  if (genres && genres.length > 0) patch.genres = genres
  if (coverUrl) patch.coverUrl = coverUrl
  return patch
}

/**
 * Serializa los metadatos de un libro. La portada solo se incluye si es una URL
 * externa: la de Drive se detecta sola por la imagen que hay en la carpeta.
 */
export const serializeBookMetadataFile = (book: Audiobook): string => {
  const externalCover = book.coverUrl && !isDriveHostedCoverUrl(book.coverUrl) ? book.coverUrl : undefined
  const content = {
    version: BOOK_METADATA_FILE_VERSION,
    title: book.title,
    author: book.author,
    narrator: book.narrator,
    description: clean(book.description),
    publisher: clean(book.publisher),
    publishedYear: book.publishedYear,
    genres: book.genres && book.genres.length > 0 ? book.genres : undefined,
    isbn: clean(book.isbn),
    coverUrl: externalCover,
  }
  // JSON.stringify descarta las claves `undefined`: el fichero queda sin campos vacios.
  return `${JSON.stringify(content, null, 2)}\n`
}
