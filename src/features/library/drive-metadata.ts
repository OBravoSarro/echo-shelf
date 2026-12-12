import type { Audiobook } from '../../domain/audiobook'
import { DriveHttpError, driveApi } from '../../infrastructure/google-drive/drive-api'
import { db } from '../../infrastructure/persistence/db'
import {
  BOOK_METADATA_FILE_NAME,
  type BookMetadataPatch,
  parseBookMetadataFile,
  serializeBookMetadataFile,
} from '../metadata/book-metadata-file'
import { getDriveToken } from '../player/track-source'

/**
 * metadata.json en la carpeta Drive de cada libro. Misma idea que la portada:
 * el fichero que hay en Drive es la base de los datos del libro y del formulario,
 * y lo que el usuario edita en la app se aplica por encima.
 *
 *   inferido de la carpeta  <  metadata.json de Drive  <  edicion local
 */

const DRIVE_METADATA_PREFIX = 'drive-metadata:'
const FETCH_CONCURRENCY = 4

/** Copia local del metadata.json ya leido: evita volver a bajarlo en cada sincronizacion. */
interface CachedDriveMetadata {
  fileId: string
  modifiedTime?: string
  patch: BookMetadataPatch
}

export type DriveMetadataCache = Map<string, CachedDriveMetadata>

export const loadDriveMetadataCache = async (): Promise<DriveMetadataCache> => {
  const settings = await db.settings.where('key').startsWith(DRIVE_METADATA_PREFIX).toArray()
  const cache: DriveMetadataCache = new Map()
  for (const setting of settings) {
    try {
      const entry = JSON.parse(setting.value) as CachedDriveMetadata
      if (entry && typeof entry.fileId === 'string' && entry.patch && typeof entry.patch === 'object') {
        cache.set(setting.key.slice(DRIVE_METADATA_PREFIX.length), entry)
      }
    } catch {
      continue
    }
  }
  return cache
}

const saveCacheEntry = async (bookId: string, entry: CachedDriveMetadata): Promise<void> => {
  await db.settings.put({
    key: `${DRIVE_METADATA_PREFIX}${bookId}`,
    value: JSON.stringify(entry),
    updatedAt: new Date().toISOString(),
  })
}

const isFresh = (book: Audiobook, entry: CachedDriveMetadata | undefined): entry is CachedDriveMetadata =>
  Boolean(entry && book.metadataFileId && entry.fileId === book.metadataFileId && entry.modifiedTime === book.metadataModifiedTime)

/**
 * Aplica el parche de metadata.json sobre el libro. Una portada externa sustituye
 * a la de Drive (igual que al aceptar una sugerencia online). No toca `updatedAt`.
 */
export const layerDriveMetadata = (book: Audiobook, patch: BookMetadataPatch): Audiobook => ({
  ...book,
  ...patch,
  ...(patch.coverUrl ? { coverFileId: undefined } : {}),
})

/** Capa base: usa la copia local de los metadata.json que no han cambiado en Drive. */
export const applyCachedDriveMetadata = (books: Audiobook[], cache: DriveMetadataCache): Audiobook[] =>
  books.map((book) => {
    const entry = cache.get(book.id)
    return isFresh(book, entry) ? layerDriveMetadata(book, entry.patch) : book
  })

/**
 * Descarga en segundo plano los metadata.json nuevos o modificados (como las
 * portadas: la sincronizacion no espera por ellos) y avisa con `onFetched`.
 */
export const prefetchDriveMetadata = async (
  books: Audiobook[],
  accessToken: string,
  cache: DriveMetadataCache,
  onFetched: (bookId: string, patch: BookMetadataPatch) => Promise<void>,
): Promise<void> => {
  const booksById = new Map(books.map((book) => [book.id, book]))
  // Libros que ya no tienen metadata.json (o que ya no existen): se descarta su copia.
  for (const bookId of cache.keys()) {
    if (!booksById.get(bookId)?.metadataFileId) {
      await db.settings.delete(`${DRIVE_METADATA_PREFIX}${bookId}`)
    }
  }

  const pending = books.filter((book) => book.source === 'drive' && book.metadataFileId && !isFresh(book, cache.get(book.id)))
  const fetchOne = async (book: Audiobook): Promise<void> => {
    try {
      const blob = await driveApi.download(accessToken, book.metadataFileId!)
      // Un fichero ilegible tambien se guarda (con parche vacio) para no reintentarlo en cada sync.
      const patch = parseBookMetadataFile(await blob.text())
      await saveCacheEntry(book.id, { fileId: book.metadataFileId!, modifiedTime: book.metadataModifiedTime, patch: patch ?? {} })
      if (patch && Object.keys(patch).length > 0) await onFetched(book.id, patch)
    } catch {
      // Sin red o sin permiso: se reintenta en la proxima sincronizacion.
    }
  }
  for (let i = 0; i < pending.length; i += FETCH_CONCURRENCY) {
    await Promise.all(pending.slice(i, i + FETCH_CONCURRENCY).map(fetchOne))
  }
}

const withDriveToken = async <T>(run: (token: string) => Promise<T>): Promise<T> => {
  try {
    return await run(await getDriveToken())
  } catch (error) {
    if (error instanceof DriveHttpError && error.status === 401) {
      return run(await getDriveToken(true))
    }
    throw error
  }
}

/** Escribir en Drive necesita el scope `drive`; las cuentas vinculadas antes solo tienen lectura. */
export const isDrivePermissionError = (error: unknown): boolean =>
  error instanceof DriveHttpError && (error.status === 401 || error.status === 403)

export interface ExportedMetadataFile {
  metadataFileId: string
  metadataModifiedTime?: string
}

/** Crea o actualiza el metadata.json en la carpeta Drive del libro. */
export const exportBookMetadataToDrive = async (book: Audiobook): Promise<ExportedMetadataFile> => {
  const folderId = book.folderId
  if (!folderId) throw new Error('Este libro no tiene carpeta de Drive donde guardar el metadata.json.')
  const content = serializeBookMetadataFile(book)
  return withDriveToken(async (token) => {
    // Se busca en la carpeta en vez de fiarse del id guardado: puede haberse borrado o sustituido.
    const existing = await driveApi.findChildByName(token, folderId, BOOK_METADATA_FILE_NAME)
    const saved = await driveApi.uploadText(token, {
      parentId: folderId,
      name: BOOK_METADATA_FILE_NAME,
      content,
      mimeType: 'application/json',
      existingFileId: existing?.id,
    })
    // Lo recien subido queda como copia local para no volver a bajarlo en la siguiente sync.
    await saveCacheEntry(book.id, { fileId: saved.id, modifiedTime: saved.modifiedTime, patch: parseBookMetadataFile(content) ?? {} })
    return { metadataFileId: saved.id, metadataModifiedTime: saved.modifiedTime }
  })
}
