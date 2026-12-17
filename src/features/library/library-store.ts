import { create } from 'zustand'
import type { Audiobook, AudioTrack, LibrarySource, ListeningProgress } from '../../domain/audiobook'
import { db } from '../../infrastructure/persistence/db'
import {
  canUseReadingSync,
  fetchBookOrder,
  fetchCloudProfiles,
  pushCloudProfiles,
  pushBookOrder,
  pushCloudBookMetadata,
  pushCloudProgress,
  pushCloudReadTracks,
  subscribeCloudBookMetadata,
  subscribeCloudBookStates,
} from '../../infrastructure/firebase/reading-sync'
import { driveApi } from '../../infrastructure/google-drive/drive-api'
import { fileStorage } from '../../infrastructure/persistence/file-storage'
import { BOOK_METADATA_KEYS, type BookMetadataPatch } from '../metadata/book-metadata-file'
import {
  applyCachedDriveMetadata,
  exportBookMetadataToDrive,
  layerDriveMetadata,
  loadDriveMetadataCache,
  prefetchDriveMetadata,
} from './drive-metadata'
import { mergeKnownDurations, scanDriveLibrary } from './drive-scanner'
import { probeMissingDurations } from './duration-probe'
import {
  createProfileId,
  DEFAULT_PROFILE_ID,
  deleteProfileData,
  isDefaultProfile,
  loadActiveProfileId,
  loadProfileProgress,
  loadProfiles,
  mergeProfiles,
  putProfileProgress,
  readTrackKey,
  readTrackPrefix,
  saveActiveProfileId,
  saveProfiles,
  visibleProfiles,
  type Profile,
} from '../profiles/profiles'

/**
 * El progreso se guarda en el dispositivo cada pocos segundos mientras suena;
 * a la nube basta con subirlo cada 30 s (o al momento si cambia de capitulo),
 * para no disparar escrituras en Firestore.
 */
const CLOUD_PROGRESS_INTERVAL_MS = 30_000
const cloudProgressPushes = new Map<string, { at: number; trackId: string; timer?: number; pending?: ListeningProgress }>()

const clearCloudProgressPushes = (): void => {
  for (const entry of cloudProgressPushes.values()) {
    if (entry.timer) window.clearTimeout(entry.timer)
  }
  cloudProgressPushes.clear()
}

/**
 * Hooks que se ejecutan justo antes de cambiar de perfil (p. ej. el reproductor
 * guarda su posicion en el perfil que se abandona).
 */
const beforeProfileSwitchHooks: Array<() => Promise<void> | void> = []
export const onBeforeProfileSwitch = (hook: () => Promise<void> | void): void => {
  beforeProfileSwitchHooks.push(hook)
}

const scheduleCloudProgressPush = (userId: string, profileId: string, progress: ListeningProgress): void => {
  const entry = cloudProgressPushes.get(progress.bookId)
  const now = Date.now()
  const push = (item: ListeningProgress) => {
    cloudProgressPushes.set(item.bookId, { at: Date.now(), trackId: item.trackId })
    void pushCloudProgress(userId, profileId, item)
  }
  if (!entry || entry.trackId !== progress.trackId || progress.completed || now - entry.at >= CLOUD_PROGRESS_INTERVAL_MS) {
    if (entry?.timer) window.clearTimeout(entry.timer)
    push(progress)
    return
  }
  entry.pending = progress
  entry.timer ??= window.setTimeout(() => {
    const latest = cloudProgressPushes.get(progress.bookId)?.pending
    if (latest) push(latest)
  }, CLOUD_PROGRESS_INTERVAL_MS - (now - entry.at))
}

type MutationSource = 'local' | 'remote'

interface LibraryState {
  source: LibrarySource
  driveRootId?: string
  books: Audiobook[]
  tracksByBook: Record<string, AudioTrack[]>
  progressByBook: Record<string, ListeningProgress>
  readTrackIdsByBook: Record<string, string[]>
  readTrackUpdatedAtByBook: Record<string, number>
  profiles: Profile[]
  activeProfileId: string
  cloudSyncStatus: 'idle' | 'syncing' | 'online' | 'offline' | 'error'
  cloudSyncMessage?: string
  cloudLastSyncedAt?: string
  loading: boolean
  error?: string
  setSource: (source: LibrarySource) => void
  setDriveRootId: (rootId: string) => Promise<void>
  bootstrap: () => Promise<void>
  syncDrive: (accessToken: string, rootId: string) => Promise<void>
  upsertProgress: (progress: ListeningProgress, source?: MutationSource) => Promise<void>
  upsertTrackDuration: (bookId: string, trackId: string, durationSeconds: number) => Promise<void>
  markTrackRead: (bookId: string, trackId: string, read: boolean, source?: MutationSource) => Promise<void>
  startCloudSync: (userId: string) => Promise<void>
  stopCloudSync: () => void
  forceCloudSync: (userId?: string) => Promise<void>
  updateBookMetadata: (bookId: string, patch: BookMetadataPatch) => Promise<void>
  /** Escribe (crea o actualiza) el metadata.json del libro en su carpeta de Drive. */
  exportBookMetadata: (bookId: string) => Promise<void>
  reorderBooks: (orderedIds: string[]) => Promise<void>
  createProfile: (name: string) => Promise<string | undefined>
  renameProfile: (profileId: string, name: string) => Promise<void>
  deleteProfile: (profileId: string) => Promise<void>
  switchProfile: (profileId: string) => Promise<void>
}

const groupTracksByBook = (tracks: AudioTrack[]): Record<string, AudioTrack[]> => {
  const grouped = tracks.reduce<Record<string, AudioTrack[]>>((acc, track) => {
    if (!acc[track.bookId]) acc[track.bookId] = []
    acc[track.bookId].push(track)
    return acc
  }, {})

  for (const key of Object.keys(grouped)) {
    grouped[key].sort((a, b) => {
      if (a.index !== b.index) return a.index - b.index
      return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' })
    })
  }

  return grouped
}

const BOOK_ORDER_KEY = 'book-order'

// Aplica un array de IDs ordenado sobre la lista de libros.
// Los libros que no aparezcan en el orden van al final.
const applyOrder = (books: Audiobook[], orderedIds: string[]): Audiobook[] => {
  if (orderedIds.length === 0) return books
  const idIndex = new Map(orderedIds.map((id, i) => [id, i]))
  return [...books].sort((a, b) => {
    const ia = idIndex.get(a.id) ?? Number.MAX_SAFE_INTEGER
    const ib = idIndex.get(b.id) ?? Number.MAX_SAFE_INTEGER
    return ia - ib
  })
}

const loadStoredOrder = async (): Promise<string[]> => {
  const setting = await db.settings.get(BOOK_ORDER_KEY)
  if (!setting) return []
  try {
    const parsed = JSON.parse(setting.value) as unknown
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

const saveStoredOrder = async (orderedIds: string[]): Promise<void> => {
  await db.settings.put({ key: BOOK_ORDER_KEY, value: JSON.stringify(orderedIds), updatedAt: new Date().toISOString() })
}

const METADATA_OVERRIDE_PREFIX = 'book-metadata:'
let cloudSyncUnsubscribe: (() => void) | undefined
let cloudMetadataUnsubscribe: (() => void) | undefined
let cloudSyncUserId: string | undefined

const normalizeBook = (book: Audiobook): Audiobook => ({
  ...book,
  author: book.author?.trim() || 'Autor sin clasificar',
  narrator: book.narrator?.trim() || 'Narrador desconocido',
})

const applyMetadataOverride = (book: Audiobook, patch: Partial<Audiobook>): Audiobook => {
  return normalizeBook({
    ...book,
    ...patch,
    updatedAt: new Date().toISOString(),
  })
}

const applyStoredOverrides = async (books: Audiobook[]): Promise<Audiobook[]> => {
  const overrideSettings = await db.settings.where('key').startsWith(METADATA_OVERRIDE_PREFIX).toArray()
  if (overrideSettings.length === 0) return books.map(normalizeBook)
  const overrides = new Map<string, Partial<Audiobook>>()
  for (const setting of overrideSettings) {
    const bookId = setting.key.slice(METADATA_OVERRIDE_PREFIX.length)
    try {
      const parsed = JSON.parse(setting.value) as Partial<Audiobook>
      overrides.set(bookId, parsed)
    } catch {
      continue
    }
  }
  return books.map((book) => {
    const patch = overrides.get(book.id)
    return patch ? applyMetadataOverride(book, patch) : normalizeBook(book)
  })
}

const loadReadTrackMap = async (
  profileId: string,
): Promise<{ idsByBook: Record<string, string[]>; updatedAtByBook: Record<string, number> }> => {
  const prefix = readTrackPrefix(profileId)
  const readSettings = await db.settings.where('key').startsWith(prefix).toArray()
  if (readSettings.length === 0) return { idsByBook: {}, updatedAtByBook: {} }
  const idsByBook: Record<string, string[]> = {}
  const updatedAtByBook: Record<string, number> = {}
  for (const setting of readSettings) {
    const bookId = setting.key.slice(prefix.length)
    if (!bookId) continue
    try {
      const parsed = JSON.parse(setting.value) as unknown
      if (!Array.isArray(parsed)) continue
      const ids = parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
      idsByBook[bookId] = Array.from(new Set(ids))
      const updatedAtMs = Date.parse(setting.updatedAt)
      updatedAtByBook[bookId] = Number.isFinite(updatedAtMs) ? updatedAtMs : 0
    } catch {
      continue
    }
  }
  return { idsByBook, updatedAtByBook }
}

const loadMetadataOverrideUpdatedAt = async (): Promise<Record<string, number>> => {
  const overrideSettings = await db.settings.where('key').startsWith(METADATA_OVERRIDE_PREFIX).toArray()
  if (overrideSettings.length === 0) return {}
  return overrideSettings.reduce<Record<string, number>>((acc, setting) => {
    const bookId = setting.key.slice(METADATA_OVERRIDE_PREFIX.length)
    if (!bookId) return acc
    const updatedAtMs = Date.parse(setting.updatedAt)
    acc[bookId] = Number.isFinite(updatedAtMs) ? updatedAtMs : 0
    return acc
  }, {})
}

const prefetchDriveCovers = async (books: Audiobook[], accessToken: string): Promise<void> => {
  const candidates = books.filter((book) => book.source === 'drive' && book.coverFileId)
  for (const book of candidates) {
    const localId = `cover-${book.id}`
    try {
      const existing = await fileStorage.read(localId)
      if (existing) continue
      const blob = await driveApi.download(accessToken, book.coverFileId!)
      await fileStorage.save(localId, blob, blob.type || 'image/jpeg')
    } catch {
      continue
    }
  }
}

/**
 * Un metadata.json recien descargado: se coloca bajo la edicion local, que
 * sigue mandando. Lee el libro fresco de la BD dentro de una transaccion para
 * no pisar duraciones medidas mientras tanto.
 */
const applyFetchedDriveMetadata = async (bookId: string, patch: BookMetadataPatch): Promise<void> => {
  const overrideSetting = await db.settings.get(`${METADATA_OVERRIDE_PREFIX}${bookId}`)
  let override: Partial<Audiobook> = {}
  if (overrideSetting) {
    try {
      override = JSON.parse(overrideSetting.value) as Partial<Audiobook>
    } catch {
      override = {}
    }
  }
  const layered = await db.transaction('rw', db.books, async () => {
    const current = await db.books.get(bookId)
    if (!current) return undefined
    const next = applyMetadataOverride(layerDriveMetadata(current, patch), override)
    await db.books.put(next)
    return next
  })
  if (!layered) return
  const slice: Partial<Audiobook> = { updatedAt: layered.updatedAt }
  for (const key of BOOK_METADATA_KEYS) {
    ;(slice as Record<string, unknown>)[key] = layered[key]
  }
  useLibraryStore.setState((state) => ({
    books: state.books.map((book) => (book.id === bookId ? { ...book, ...slice } : book)),
  }))
}

const formatDriveSyncError = (error: unknown): string => {
  const message = error instanceof Error ? error.message : 'Drive sync failed'
  if (message.includes('401') || message.includes('403')) {
    return 'La sesion de Google expiro o no tiene permisos. Reconecta tu cuenta.'
  }
  if (message.includes('429')) {
    return 'Google Drive limito temporalmente las peticiones. Intenta de nuevo en unos minutos.'
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return 'Sin conexion. La biblioteca se sincronizara cuando vuelvas a estar online.'
  }
  return message
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  source: 'drive',
  driveRootId: undefined,
  books: [],
  tracksByBook: {},
  progressByBook: {},
  readTrackIdsByBook: {},
  readTrackUpdatedAtByBook: {},
  profiles: [{ id: DEFAULT_PROFILE_ID, name: 'Principal', createdAt: new Date(0).toISOString() }],
  activeProfileId: DEFAULT_PROFILE_ID,
  cloudSyncStatus: 'idle',
  cloudSyncMessage: undefined,
  cloudLastSyncedAt: undefined,
  loading: false,
  setSource(source) {
    set({ source })
  },
  async setDriveRootId(rootId) {
    const value = rootId.trim()
    await db.settings.put({ key: 'drive-root-id', value, updatedAt: new Date().toISOString() })
    set({ driveRootId: value || undefined })
  },
  async bootstrap() {
    const driveRootSetting = await db.settings.get('drive-root-id')
    const source: LibrarySource = 'drive'
    const driveRootId = driveRootSetting?.value?.trim() ? driveRootSetting.value : undefined
    const books = await db.books.toArray()
    const tracks = await db.tracks.toArray()
    const profiles = await loadProfiles()
    const activeProfileId = await loadActiveProfileId(profiles)
    const progress = await loadProfileProgress(activeProfileId)
    const readTrackMap = await loadReadTrackMap(activeProfileId)
    const storedOrder = await loadStoredOrder()
    const progressByBook = progress.reduce<Record<string, ListeningProgress>>((acc, item) => {
      acc[item.bookId] = item
      return acc
    }, {})
    if (books.length === 0) {
      set({
        source,
        driveRootId,
        profiles,
        activeProfileId,
        books: [],
        tracksByBook: {},
        progressByBook,
        readTrackIdsByBook: readTrackMap.idsByBook,
        readTrackUpdatedAtByBook: readTrackMap.updatedAtByBook,
      })
      return
    }
    const normalizedBooks = await applyStoredOverrides(books)
    await db.books.bulkPut(normalizedBooks)
    set({
      source,
      driveRootId,
      profiles,
      activeProfileId,
      books: applyOrder(normalizedBooks, storedOrder),
      tracksByBook: groupTracksByBook(tracks),
      progressByBook,
      readTrackIdsByBook: readTrackMap.idsByBook,
      readTrackUpdatedAtByBook: readTrackMap.updatedAtByBook,
    })
  },
  async syncDrive(accessToken, rootId) {
    const normalizedRootId = rootId.trim()
    if (!normalizedRootId) {
      set({ error: 'Selecciona una carpeta raiz de Drive antes de sincronizar.' })
      return
    }
    set({ loading: true, error: undefined })
    try {
      await driveApi.ping(accessToken, normalizedRootId)
      const files = await driveApi.listFolderTree(accessToken, normalizedRootId)
      const scanned = scanDriveLibrary(files)
      // Drive no informa la duracion de los MP3: se conservan las ya conocidas
      // (medidas al reproducir/descargar) en vez de volver a la estimacion.
      const known = new Map((await db.tracks.toArray()).map((track) => [track.id, track.durationSeconds]))
      const merged = mergeKnownDurations(scanned, known)
      // Capas: inferido de la carpeta < metadata.json de Drive < edicion local.
      const driveMetadataCache = await loadDriveMetadataCache()
      const books = await applyStoredOverrides(applyCachedDriveMetadata(merged.books, driveMetadataCache))
      const tracks = merged.tracks
      await db.transaction('rw', [db.books, db.tracks, db.settings], async () => {
        await db.books.clear()
        await db.tracks.clear()
        await db.books.bulkPut(books)
        await db.tracks.bulkPut(tracks)
        await db.settings.put({ key: 'library-source', value: 'drive', updatedAt: new Date().toISOString() })
        await db.settings.put({ key: 'drive-root-id', value: normalizedRootId, updatedAt: new Date().toISOString() })
      })
      const storedOrder = await loadStoredOrder()
      set({
        source: 'drive',
        driveRootId: normalizedRootId,
        books: applyOrder(books, storedOrder),
        tracksByBook: groupTracksByBook(tracks),
        readTrackIdsByBook: get().readTrackIdsByBook,
        readTrackUpdatedAtByBook: get().readTrackUpdatedAtByBook,
        loading: false,
      })
      void prefetchDriveCovers(books, accessToken)
      void prefetchDriveMetadata(books, accessToken, driveMetadataCache, applyFetchedDriveMetadata)
      void probeMissingDurations(tracks, accessToken, (bookId, trackId, seconds) => get().upsertTrackDuration(bookId, trackId, seconds))
    } catch (error) {
      set({
        loading: false,
        error: formatDriveSyncError(error),
      })
    }
  },
  async upsertProgress(progress, source = 'local') {
    const profileId = get().activeProfileId
    await putProfileProgress(profileId, progress)
    // Si se cambio de perfil mientras se guardaba, no contaminar el nuevo.
    if (get().activeProfileId !== profileId) return
    set((state) => ({
      progressByBook: {
        ...state.progressByBook,
        [progress.bookId]: progress,
      },
    }))
    if (source === 'local' && cloudSyncUserId && canUseReadingSync()) {
      scheduleCloudProgressPush(cloudSyncUserId, profileId, progress)
    }
  },
  async upsertTrackDuration(bookId, trackId, durationSeconds) {
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return
    const normalizedDuration = Math.round(durationSeconds)
    const state = get()
    const tracks = state.tracksByBook[bookId]
    if (!tracks || tracks.length === 0) return
    const track = tracks.find((item) => item.id === trackId)
    if (!track) return

    const currentDuration = Number(track.durationSeconds ?? 0)
    if (Number.isFinite(currentDuration) && currentDuration > 0 && Math.abs(currentDuration - normalizedDuration) < 1) {
      return
    }

    const book = state.books.find((item) => item.id === bookId)
    const fallbackDuration = book && tracks.length > 0 ? Math.max(0, book.totalDurationSeconds) / tracks.length : 0
    const updatedTracks = tracks.map((item) => (item.id === trackId ? { ...item, durationSeconds: normalizedDuration } : item))
    const recalculatedTotal = Math.round(
      updatedTracks.reduce((total, item) => {
        const value = Number(item.durationSeconds ?? 0)
        if (Number.isFinite(value) && value > 0) return total + value
        return total + fallbackDuration
      }, 0),
    )

    await db.tracks.update(trackId, { durationSeconds: normalizedDuration })
    if (book && recalculatedTotal > 0) {
      await db.books.update(bookId, {
        totalDurationSeconds: recalculatedTotal,
        updatedAt: new Date().toISOString(),
      })
    }

    set((prev) => ({
      tracksByBook: {
        ...prev.tracksByBook,
        [bookId]: updatedTracks,
      },
      books: prev.books.map((item) => (item.id === bookId && recalculatedTotal > 0 ? { ...item, totalDurationSeconds: recalculatedTotal } : item)),
    }))
  },
  async markTrackRead(bookId, trackId, read, source = 'local') {
    const profileId = get().activeProfileId
    const current = get().readTrackIdsByBook[bookId] ?? []
    const nextIds = read ? Array.from(new Set([...current, trackId])) : current.filter((id) => id !== trackId)
    const updatedAt = new Date().toISOString()
    const updatedAtMs = Date.parse(updatedAt)
    await db.settings.put({
      key: readTrackKey(profileId, bookId),
      value: JSON.stringify(nextIds),
      updatedAt,
    })
    if (get().activeProfileId !== profileId) return
    set((state) => ({
      readTrackIdsByBook: {
        ...state.readTrackIdsByBook,
        [bookId]: nextIds,
      },
      readTrackUpdatedAtByBook: {
        ...state.readTrackUpdatedAtByBook,
        [bookId]: Number.isFinite(updatedAtMs) ? updatedAtMs : Date.now(),
      },
    }))
    if (source === 'local' && cloudSyncUserId && canUseReadingSync()) {
      void pushCloudReadTracks(cloudSyncUserId, profileId, bookId, nextIds, Number.isFinite(updatedAtMs) ? updatedAtMs : Date.now())
    }
  },
  async startCloudSync(userId) {
    if (!canUseReadingSync()) return
    if (cloudSyncUserId === userId && cloudSyncUnsubscribe) return
    cloudSyncUnsubscribe?.()
    cloudMetadataUnsubscribe?.()
    cloudSyncUserId = userId
    const profileId = get().activeProfileId
    set({ cloudSyncStatus: navigator.onLine ? 'syncing' : 'offline', cloudSyncMessage: undefined })
    // Lista de perfiles: se une con la de la nube (y se sube si hay algo local nuevo).
    void fetchCloudProfiles(userId)
      .then(async (remote) => {
        const local = get().profiles
        const merged = mergeProfiles(local, remote ?? [])
        const changed = JSON.stringify(merged) !== JSON.stringify(local)
        if (changed) {
          await saveProfiles(merged)
          set({ profiles: merged })
        }
        // Sube la lista siempre que difiera de la de la nube (p. ej. perfiles creados antes de conectar).
        if (!remote || JSON.stringify(merged) !== JSON.stringify(mergeProfiles(remote, []))) await pushCloudProfiles(userId, merged)
        const active = get().activeProfileId
        if (!visibleProfiles(merged).some((item) => item.id === active)) await get().switchProfile(DEFAULT_PROFILE_ID)
      })
      .catch(() => undefined)
    // Cargar orden desde Firestore y aplicar si existe
    void fetchBookOrder(userId).then((remoteOrder) => {
      if (remoteOrder && remoteOrder.length > 0) {
        void saveStoredOrder(remoteOrder)
        set((state) => ({ books: applyOrder(state.books, remoteOrder) }))
      }
    })
    let initialSnapshotHandled = false
    let initialMetadataSnapshotHandled = false
    cloudSyncUnsubscribe = subscribeCloudBookStates(
      userId,
      profileId,
      (states) => {
        if (get().activeProfileId !== profileId) return
        const remoteProgressByBook = new Map<string, number>()
        const remoteReadByBook = new Map<string, number>()
        for (const item of states) {
          remoteProgressByBook.set(item.bookId, item.progressUpdatedAtMs ?? 0)
          remoteReadByBook.set(item.bookId, item.readTrackIdsUpdatedAtMs ?? 0)
          const localProgress = get().progressByBook[item.bookId]
          const localProgressMs = localProgress ? Date.parse(localProgress.updatedAt) : 0
          const remoteProgressMs = item.progressUpdatedAtMs ?? 0
          if (item.progress && remoteProgressMs > (Number.isFinite(localProgressMs) ? localProgressMs : 0)) {
            void get().upsertProgress(item.progress, 'remote')
          }

          const localReadMs = get().readTrackUpdatedAtByBook[item.bookId] ?? 0
          const remoteReadMs = item.readTrackIdsUpdatedAtMs ?? 0
          if (remoteReadMs > localReadMs) {
            const nextIds = Array.from(new Set(item.readTrackIds ?? []))
            const updatedAtIso = new Date(remoteReadMs || Date.now()).toISOString()
            void db.settings.put({
              key: readTrackKey(profileId, item.bookId),
              value: JSON.stringify(nextIds),
              updatedAt: updatedAtIso,
            })
            set((state) => ({
              readTrackIdsByBook: {
                ...state.readTrackIdsByBook,
                [item.bookId]: nextIds,
              },
              readTrackUpdatedAtByBook: {
                ...state.readTrackUpdatedAtByBook,
                [item.bookId]: remoteReadMs,
              },
            }))
          }
        }

        if (!initialSnapshotHandled) {
          const state = get()
          for (const progress of Object.values(state.progressByBook)) {
            const localMs = Date.parse(progress.updatedAt)
            const remoteMs = remoteProgressByBook.get(progress.bookId) ?? 0
            if ((Number.isFinite(localMs) ? localMs : 0) > remoteMs) {
              void pushCloudProgress(userId, profileId, progress)
            }
          }
          for (const [bookId, trackIds] of Object.entries(state.readTrackIdsByBook)) {
            const localMs = state.readTrackUpdatedAtByBook[bookId] ?? 0
            const remoteMs = remoteReadByBook.get(bookId) ?? 0
            if (localMs > remoteMs) {
              void pushCloudReadTracks(userId, profileId, bookId, trackIds, localMs)
            }
          }
          initialSnapshotHandled = true
          set({ cloudSyncStatus: 'online', cloudLastSyncedAt: new Date().toISOString(), cloudSyncMessage: undefined })
        } else {
          set({ cloudSyncStatus: 'online', cloudLastSyncedAt: new Date().toISOString(), cloudSyncMessage: undefined })
        }
      },
      (error) => {
        set({ error: `Cloud sync error: ${error.message}`, cloudSyncStatus: 'error', cloudSyncMessage: error.message })
      },
    )

    cloudMetadataUnsubscribe = subscribeCloudBookMetadata(
      userId,
      (states) => {
        const remoteMetadataByBook = new Map<string, number>()
        for (const item of states) {
          remoteMetadataByBook.set(item.bookId, item.updatedAtMs ?? 0)
        }

        void loadMetadataOverrideUpdatedAt().then((localUpdatedAtByBook) => {
          for (const item of states) {
            const remoteMs = item.updatedAtMs ?? 0
            const localMs = localUpdatedAtByBook[item.bookId] ?? 0
            if (item.patch && remoteMs > localMs) {
              const updatedAtIso = new Date(remoteMs || Date.now()).toISOString()
              const current = get().books.find((book) => book.id === item.bookId)
              const next = current ? applyMetadataOverride(current, item.patch) : undefined
              void db.settings.put({
                key: `${METADATA_OVERRIDE_PREFIX}${item.bookId}`,
                value: JSON.stringify(item.patch),
                updatedAt: updatedAtIso,
              })
              if (next) {
                void db.books.put(next)
                set((state) => ({
                  books: state.books.map((book) => (book.id === item.bookId ? next : book)),
                }))
              }
            }
          }

          if (!initialMetadataSnapshotHandled) {
            for (const [bookId, localMs] of Object.entries(localUpdatedAtByBook)) {
              const remoteMs = remoteMetadataByBook.get(bookId) ?? 0
              if (localMs > remoteMs) {
                void db.settings.get(`${METADATA_OVERRIDE_PREFIX}${bookId}`).then((setting) => {
                  if (!setting) return
                  try {
                    const patch = JSON.parse(setting.value) as Partial<Audiobook>
                    void pushCloudBookMetadata(userId, bookId, patch, localMs)
                  } catch {
                    return
                  }
                })
              }
            }
            initialMetadataSnapshotHandled = true
          }
        })
      },
      (error) => {
        set({ error: `Cloud metadata error: ${error.message}`, cloudSyncStatus: 'error', cloudSyncMessage: error.message })
      },
    )
  },
  stopCloudSync() {
    cloudSyncUnsubscribe?.()
    cloudSyncUnsubscribe = undefined
    cloudMetadataUnsubscribe?.()
    cloudMetadataUnsubscribe = undefined
    cloudSyncUserId = undefined
    set({ cloudSyncStatus: 'idle', cloudSyncMessage: undefined })
  },
  async forceCloudSync(userId) {
    const syncUserId = userId ?? cloudSyncUserId
    if (!syncUserId || !canUseReadingSync()) {
      set({ cloudSyncStatus: 'idle', cloudSyncMessage: 'No hay usuario conectado para sincronizar.' })
      return
    }
    if (!navigator.onLine) {
      set({ cloudSyncStatus: 'offline', cloudSyncMessage: 'Sin conexion. Se sincronizara al volver online.' })
      return
    }
    set({ cloudSyncStatus: 'syncing', cloudSyncMessage: undefined })
    try {
      const state = get()
      const profileId = state.activeProfileId
      await Promise.all(
        Object.values(state.progressByBook).map((progress) => pushCloudProgress(syncUserId, profileId, progress)),
      )
      await Promise.all(
        Object.entries(state.readTrackIdsByBook).map(([bookId, trackIds]) => {
          const updatedAtMs = state.readTrackUpdatedAtByBook[bookId] ?? Date.now()
          return pushCloudReadTracks(syncUserId, profileId, bookId, trackIds, updatedAtMs)
        }),
      )
      set({ cloudSyncStatus: 'online', cloudSyncMessage: undefined, cloudLastSyncedAt: new Date().toISOString() })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'No fue posible sincronizar ahora'
      set({ cloudSyncStatus: 'error', cloudSyncMessage: message })
    }
  },
  async updateBookMetadata(bookId, patch) {
    const current = await db.books.get(bookId)
    if (!current) return
    // Solo se tocan las claves que vienen en el parche: un parche parcial no debe
    // borrar (con `undefined`) los campos que no menciona.
    const safePatch: Partial<Audiobook> = { ...patch }
    if (patch.title !== undefined) safePatch.title = patch.title.trim() || current.title
    else delete safePatch.title
    if (patch.author !== undefined) safePatch.author = patch.author.trim() || 'Autor sin clasificar'
    else delete safePatch.author
    if (patch.narrator !== undefined) safePatch.narrator = patch.narrator.trim() || 'Narrador desconocido'
    else delete safePatch.narrator
    if (patch.isbn !== undefined) safePatch.isbn = patch.isbn.trim() || undefined
    const next = applyMetadataOverride(current, safePatch)
    await db.books.put(next)
    await db.settings.put({
      key: `${METADATA_OVERRIDE_PREFIX}${bookId}`,
      value: JSON.stringify(safePatch),
      updatedAt: new Date().toISOString(),
    })
    if (cloudSyncUserId && canUseReadingSync()) {
      const updatedAtMs = Date.parse(next.updatedAt)
      void pushCloudBookMetadata(
        cloudSyncUserId,
        bookId,
        safePatch,
        Number.isFinite(updatedAtMs) ? updatedAtMs : Date.now(),
      )
    }
    set((state) => ({
      books: state.books.map((book) => (book.id === bookId ? next : book)),
    }))
  },
  async exportBookMetadata(bookId) {
    const current = await db.books.get(bookId)
    if (!current) throw new Error('Libro no encontrado.')
    const saved = await exportBookMetadataToDrive(current)
    await db.books.update(bookId, { metadataFileId: saved.metadataFileId, metadataModifiedTime: saved.metadataModifiedTime })
    set((state) => ({
      books: state.books.map((book) => (book.id === bookId ? { ...book, ...saved } : book)),
    }))
  },
  async reorderBooks(orderedIds) {
    // Reordenar en memoria inmediatamente
    set((state) => ({ books: applyOrder(state.books, orderedIds) }))
    // Persistir localmente
    await saveStoredOrder(orderedIds)
    // Sincronizar a Firestore si hay sesión
    if (cloudSyncUserId && canUseReadingSync()) {
      void pushBookOrder(cloudSyncUserId, orderedIds)
    }
  },
  async createProfile(name) {
    const trimmed = name.trim()
    if (!trimmed) return undefined
    // Los perfiles viven en la cuenta: sin sesion no se pueden crear (no se sincronizarian).
    if (canUseReadingSync() && !cloudSyncUserId) return undefined
    const profile: Profile = { id: createProfileId(), name: trimmed, createdAt: new Date().toISOString() }
    const next = [...get().profiles, profile]
    await saveProfiles(next)
    set({ profiles: next })
    if (cloudSyncUserId && canUseReadingSync()) void pushCloudProfiles(cloudSyncUserId, next)
    return profile.id
  },
  async renameProfile(profileId, name) {
    const trimmed = name.trim()
    if (!trimmed) return
    if (canUseReadingSync() && !cloudSyncUserId) return
    const next = get().profiles.map((item) => (item.id === profileId ? { ...item, name: trimmed } : item))
    await saveProfiles(next)
    set({ profiles: next })
    if (cloudSyncUserId && canUseReadingSync()) void pushCloudProfiles(cloudSyncUserId, next)
  },
  async deleteProfile(profileId) {
    // El principal (con los datos de siempre) no se puede borrar.
    if (isDefaultProfile(profileId)) return
    if (canUseReadingSync() && !cloudSyncUserId) return
    if (get().activeProfileId === profileId) await get().switchProfile(DEFAULT_PROFILE_ID)
    const next = get().profiles.map((item) => (item.id === profileId ? { ...item, deleted: true } : item))
    await saveProfiles(next)
    await deleteProfileData(profileId)
    set({ profiles: next })
    if (cloudSyncUserId && canUseReadingSync()) void pushCloudProfiles(cloudSyncUserId, next)
  },
  async switchProfile(profileId) {
    if (profileId === get().activeProfileId) return
    if (!visibleProfiles(get().profiles).some((item) => item.id === profileId)) return
    for (const hook of beforeProfileSwitchHooks) {
      try {
        await hook()
      } catch {
        // Un fallo al guardar la posicion no debe impedir el cambio.
      }
    }
    clearCloudProgressPushes()
    const userId = cloudSyncUserId
    cloudSyncUnsubscribe?.()
    cloudSyncUnsubscribe = undefined
    cloudMetadataUnsubscribe?.()
    cloudMetadataUnsubscribe = undefined
    cloudSyncUserId = undefined
    await saveActiveProfileId(profileId)
    const progress = await loadProfileProgress(profileId)
    const readTrackMap = await loadReadTrackMap(profileId)
    set({
      activeProfileId: profileId,
      progressByBook: progress.reduce<Record<string, ListeningProgress>>((acc, item) => {
        acc[item.bookId] = item
        return acc
      }, {}),
      readTrackIdsByBook: readTrackMap.idsByBook,
      readTrackUpdatedAtByBook: readTrackMap.updatedAtByBook,
    })
    if (userId) await get().startCloudSync(userId)
  },
}))
