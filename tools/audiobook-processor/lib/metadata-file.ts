import type { BookMeta } from './types.ts'

/**
 * metadata.json que lee EchoShelf junto al audio (ver
 * src/features/metadata/book-metadata-file.ts). Se mantiene en este modulo, sin
 * importar de `src`, porque la herramienta corre sola con Node; un test del lado
 * de la app (book-metadata-file.contract.test.ts) vigila que ambos formatos coincidan.
 */
export const METADATA_FILE_NAME = 'metadata.json'
const METADATA_FILE_VERSION = 1

// Etiquetas de genero que los ripeadores ponen por defecto y no describen el libro.
const GENERIC_GENRES = new Set(['audiobook', 'audiobooks', 'audio book', 'spoken word', 'speech', 'spoken & audio'])

const clean = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

const parseYear = (value: string | undefined): number | undefined => {
  const match = value?.match(/\b(\d{4})\b/)
  const year = match ? Number(match[1]) : undefined
  return year && year > 0 ? year : undefined
}

const parseGenres = (value: string | undefined): string[] | undefined => {
  const genres = (value ?? '')
    .split(/[;,]/)
    .map((item) => item.trim())
    .filter((item) => item && !GENERIC_GENRES.has(item.toLowerCase()))
  return genres.length > 0 ? genres : undefined
}

/** Contenido de metadata.json a partir de los metadatos (ya revisados por el usuario) del libro. */
export const buildMetadataFile = (meta: BookMeta): string => {
  const content = {
    version: METADATA_FILE_VERSION,
    title: clean(meta.title),
    author: clean(meta.author),
    narrator: clean(meta.narrator),
    publishedYear: parseYear(meta.year),
    genres: parseGenres(meta.genre),
  }
  // JSON.stringify descarta las claves `undefined`: no se escriben campos vacios.
  return `${JSON.stringify(content, null, 2)}\n`
}
