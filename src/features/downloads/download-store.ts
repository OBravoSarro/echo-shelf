import { create } from 'zustand'
import type { AudioTrack, DownloadState } from '../../domain/audiobook'
import { db } from '../../infrastructure/persistence/db'
import { fileStorage } from '../../infrastructure/persistence/file-storage'
import { fetchRemoteTrack, isAbortError } from '../player/track-source'
import { useAuthStore } from '../auth/auth-store'
import { useLibraryStore } from '../library/library-store'
import { selectStaleDownloads } from './download-cleanup'
import { DEFAULT_PROFILE_ID, readTrackPrefix } from '../profiles/profiles'

const isAppleMobile = (): boolean =>
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))

// En iPhone/iPad cada capitulo se monta en memoria antes de guardarse:
// de uno en uno para no superar el limite de memoria de Safari.
const CONCURRENCY = isAppleMobile() ? 1 : 2

interface DownloadStore {
  jobs: DownloadState[]
  downloadedTrackIds: string[]
  running: number
  /** Borrar capitulos descargados y escuchados tras 3 dias sin reproducirlos. */
  autoCleanup: boolean
  setAutoCleanup: (enabled: boolean) => Promise<void>
  /** Anota que se esta reproduciendo un capitulo descargado. */
  touchTrackPlayed: (trackId: string) => void
  /** Borra los capitulos descargados que llevan 3+ dias escuchados sin volver a sonar. Devuelve cuantos. */
  cleanupPlayedDownloads: () => Promise<number>
  bootstrap: () => Promise<void>
  enqueueBook: (bookId: string) => Promise<void>
  enqueueTrack: (bookId: string, trackId: string) => Promise<void>
  removeTrackDownload: (trackId: string) => Promise<void>
  removeBookDownloads: (bookId: string) => Promise<void>
  cancelJob: (id: string) => Promise<void>
  process: () => Promise<void>
  /** Guarda para offline un capitulo que ya se ha bajado entero (p. ej. al escucharlo en streaming). */
  registerDownloadedTrack: (bookId: string, track: AudioTrack, blob: Blob) => Promise<void>
}

let listenersAttached = false
let cleanupTimer: number | undefined
let profileSubscribed = false
const queueWorkers = new Map<string, AbortController>()
const persisting = new Set<string>()
/** Nueva descarga; si otro perfil ya tiene el archivo en el dispositivo, nace terminada. */
const buildJob = (profileId: string, bookId: string, track: AudioTrack, now: string, all: DownloadState[]): DownloadState => {
  const fileExists = all.some((job) => job.trackId === track.id && job.status === 'done')
  return {
    id: downloadId(profileId, track.id),
    profileId,
    bookId,
    trackId: track.id,
    status: fileExists ? 'done' : 'queued',
    progress: fileExists ? 1 : 0,
    bytesDownloaded: 0,
    totalBytes: track.fileSize,
    updatedAt: now,
  }
}
const PROGRESS_STEP = 0.02
const AUTO_CLEANUP_KEY = 'auto-delete-played-downloads'
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000
const TOUCH_THROTTLE_MS = 60 * 1000
const lastTouched = new Map<string, number>()

/**
 * Las descargas son de cada perfil: cada uno ve y gestiona las suyas. Los
 * archivos de audio se comparten (se guardan por capitulo), asi que si dos
 * perfiles tienen el mismo capitulo solo se borra el archivo cuando ninguno lo usa.
 * Las filas antiguas (sin `profileId`) son del perfil principal.
 */
const activeProfileId = (): string => useLibraryStore.getState().activeProfileId
const jobProfileId = (job: DownloadState): string => job.profileId ?? DEFAULT_PROFILE_ID
const downloadId = (profileId: string, trackId: string): string =>
  profileId === DEFAULT_PROFILE_ID ? `download-${trackId}` : `download-${profileId}:${trackId}`

/** Borra el archivo de un capitulo solo si ningun perfil lo sigue teniendo descargado. */
const removeFileIfUnused = async (trackId: string): Promise<void> => {
  const stillUsed = await db.downloads.where('trackId').equals(trackId).filter((job) => job.status === 'done').count()
  if (stillUsed === 0) await fileStorage.remove(trackId)
}

const snapshot = async () => {
  const profileId = activeProfileId()
  const jobs = (await db.downloads.orderBy('updatedAt').reverse().toArray()).filter((job) => jobProfileId(job) === profileId)
  return { jobs, downloadedTrackIds: jobs.filter((job) => job.status === 'done').map((job) => job.trackId) }
}

const probeAudioDurationSeconds = async (blob: Blob): Promise<number | undefined> => {
  const objectUrl = URL.createObjectURL(blob)
  try {
    const duration = await new Promise<number | undefined>((resolve) => {
      const audio = new Audio()
      const cleanup = () => {
        audio.removeEventListener('loadedmetadata', onLoadedMetadata)
        audio.removeEventListener('error', onError)
        audio.src = ''
      }
      const onLoadedMetadata = () => {
        const nextDuration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : undefined
        cleanup()
        resolve(nextDuration)
      }
      const onError = () => {
        cleanup()
        resolve(undefined)
      }
      audio.preload = 'metadata'
      audio.addEventListener('loadedmetadata', onLoadedMetadata)
      audio.addEventListener('error', onError)
      audio.src = objectUrl
      audio.load()
    })

    if (!Number.isFinite(duration) || (duration ?? 0) <= 0) return undefined
    return duration
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export const useDownloadStore = create<DownloadStore>((set, get) => ({
  jobs: [],
  downloadedTrackIds: [],
  running: 0,
  autoCleanup: true,
  async setAutoCleanup(enabled) {
    await db.settings.put({ key: AUTO_CLEANUP_KEY, value: enabled ? 'on' : 'off', updatedAt: new Date().toISOString() })
    set({ autoCleanup: enabled })
    if (enabled) await get().cleanupPlayedDownloads()
  },
  touchTrackPlayed(trackId) {
    const now = Date.now()
    if (now - (lastTouched.get(trackId) ?? 0) < TOUCH_THROTTLE_MS) return
    lastTouched.set(trackId, now)
    void db.downloads.update(downloadId(activeProfileId(), trackId), { lastPlayedAt: new Date(now).toISOString() })
  },
  async cleanupPlayedDownloads() {
    if (!get().autoCleanup) return 0
    // Se lee todo de la BD (no de los stores): puede ejecutarse antes de que la biblioteca cargue.
    const [jobs, progress, profileProgress, readSettings] = await Promise.all([
      db.downloads.where('status').equals('done').toArray(),
      db.progress.toArray(),
      db.profileProgress.toArray(),
      db.settings.where('key').startsWith('track-read').toArray(),
    ])
    const profileIds = new Set(jobs.map(jobProfileId))
    const stale: DownloadState[] = []
    for (const profileId of profileIds) {
      const prefix = readTrackPrefix(profileId)
      const readTrackIds = new Set<string>()
      for (const setting of readSettings) {
        if (!setting.key.startsWith(prefix)) continue
        // El prefijo del perfil principal ("track-read:") no solapa con "track-read@..."
        try {
          const parsed = JSON.parse(setting.value) as unknown
          if (Array.isArray(parsed)) for (const id of parsed) if (typeof id === 'string') readTrackIds.add(id)
        } catch {
          continue
        }
      }
      const own = profileId === DEFAULT_PROFILE_ID ? progress : profileProgress.filter((item) => item.profileId === profileId)
      const resumeTrackIds = new Set(own.filter((item) => !item.completed).map((item) => item.trackId))
      stale.push(
        ...selectStaleDownloads({
          jobs: jobs.filter((job) => jobProfileId(job) === profileId),
          now: Date.now(),
          readTrackIds,
          resumeTrackIds,
        }),
      )
    }
    if (stale.length === 0) return 0
    for (const job of stale) {
      await db.downloads.delete(job.id)
      await removeFileIfUnused(job.trackId)
    }
    set(await snapshot())
    return stale.length
  },
  async bootstrap() {
    const cleanupSetting = await db.settings.get(AUTO_CLEANUP_KEY)
    set({ autoCleanup: cleanupSetting?.value !== 'off' })
    // Si la app se cerro (iOS la mata en segundo plano) con descargas a medias,
    // quedan en "running" para siempre: las devolvemos a la cola.
    const stale = await db.downloads.where('status').equals('running').toArray()
    if (stale.length > 0) {
      await Promise.all(stale.map((job) => db.downloads.update(job.id, { status: 'queued', progress: 0 })))
    }
    set(await snapshot())
    const resume = () => {
      if (navigator.onLine && get().running === 0) void get().process()
    }
    if (!listenersAttached && typeof window !== 'undefined') {
      listenersAttached = true
      window.addEventListener('online', resume)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') resume()
      })
      // Al arrancar, el token de Drive llega despues: reanuda cuando este listo.
      useAuthStore.subscribe((state, prev) => {
        if (state.accessToken && !prev.accessToken) resume()
      })
    }
    if (stale.length > 0 && useAuthStore.getState().accessToken) resume()
    void get().cleanupPlayedDownloads()
    // Al cambiar de perfil se muestran las descargas de ese perfil.
    if (!profileSubscribed) {
      profileSubscribed = true
      useLibraryStore.subscribe((state, prev) => {
        if (state.activeProfileId !== prev.activeProfileId) {
          void snapshot().then((next) => set(next))
        }
      })
      // El perfil pudo cargarse mientras tanto.
      void snapshot().then((next) => set(next))
    }
    if (typeof window !== 'undefined' && !cleanupTimer) {
      cleanupTimer = window.setInterval(() => void get().cleanupPlayedDownloads(), CLEANUP_INTERVAL_MS)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void get().cleanupPlayedDownloads()
      })
    }
  },
  async enqueueBook(bookId) {
    const tracks = useLibraryStore.getState().tracksByBook[bookId] ?? []
    const now = new Date().toISOString()
    const profileId = activeProfileId()
    const all = await db.downloads.toArray()
    const existing = all.filter((job) => jobProfileId(job) === profileId)
    const jobs: DownloadState[] = tracks
      .filter((track) => {
        const current = existing.find((job) => job.trackId === track.id)
        return current?.status !== 'done' && current?.status !== 'running' && current?.status !== 'queued'
      })
      .map((track) => buildJob(profileId, bookId, track, now, all))
    if (jobs.length > 0) {
      await db.downloads.bulkPut(jobs)
    }
    set(await snapshot())
    await get().process()
  },
  async enqueueTrack(bookId, trackId) {
    const tracks = useLibraryStore.getState().tracksByBook[bookId] ?? []
    const track = tracks.find((item) => item.id === trackId)
    if (!track) return
    const profileId = activeProfileId()
    const existing = await db.downloads.get(downloadId(profileId, trackId))
    if (existing?.status === 'done' || existing?.status === 'running' || existing?.status === 'queued') return
    await db.downloads.put(buildJob(profileId, bookId, track, new Date().toISOString(), await db.downloads.toArray()))
    set(await snapshot())
    await get().process()
  },
  async removeTrackDownload(trackId) {
    await db.downloads.delete(downloadId(activeProfileId(), trackId))
    await removeFileIfUnused(trackId)
    set(await snapshot())
  },
  async removeBookDownloads(bookId) {
    const profileId = activeProfileId()
    const jobs = (await db.downloads.where('bookId').equals(bookId).toArray()).filter((job) => jobProfileId(job) === profileId)
    for (const job of jobs) {
      await db.downloads.delete(job.id)
      await removeFileIfUnused(job.trackId)
    }
    set(await snapshot())
  },
  async cancelJob(id) {
    await db.downloads.update(id, { status: 'cancelled', updatedAt: new Date().toISOString() })
    queueWorkers.get(id)?.abort()
    queueWorkers.delete(id)
    set(await snapshot())
  },
  async process() {
    let token = useAuthStore.getState().accessToken
    if (!token) {
      await useAuthStore.getState().refresh()
      token = useAuthStore.getState().accessToken
    }
    if (!token) {
      const queued = await db.downloads.where('status').anyOf(['queued', 'running']).toArray()
      await Promise.all(
        queued.map((job) =>
          db.downloads.update(job.id, {
            status: 'error',
            error: 'Sesion expirada. Vuelve a conectar Google Drive para descargar.',
            updatedAt: new Date().toISOString(),
          }),
        ),
      )
      set(await snapshot())
      return
    }
    const pending = (await db.downloads.toArray()).filter((job) => job.status === 'queued' || job.status === 'error')
    const available = Math.max(0, CONCURRENCY - get().running)
    const batch = pending.slice(0, available)
    if (batch.length === 0) return
    set((state) => ({ running: state.running + batch.length }))
    let networkInterrupted = false
    await Promise.all(
      batch.map(async (job) => {
        const controller = new AbortController()
        queueWorkers.set(job.id, controller)
        try {
          await db.downloads.update(job.id, {
            status: 'running',
            progress: 0,
            error: undefined,
            updatedAt: new Date().toISOString(),
          })
          set(await snapshot())
          const track = Object.values(useLibraryStore.getState().tracksByBook)
            .flat()
            .find((item) => item.id === job.trackId)
          if (!track?.driveFileId) {
            throw new Error('Track has no Drive file id')
          }
          let lastReported = 0
          const blob = await fetchRemoteTrack(track, {
            signal: controller.signal,
            onProgress: ({ loaded, total }) => {
              if (!total) return
              const progress = Math.min(0.99, loaded / total)
              if (progress - lastReported < PROGRESS_STEP) return
              lastReported = progress
              // Solo en memoria: escribir en IndexedDB por cada chunk es caro.
              set((state) => ({
                jobs: state.jobs.map((item) =>
                  item.id === job.id ? { ...item, status: 'running', progress, bytesDownloaded: loaded, totalBytes: total } : item,
                ),
              }))
            },
          })
          if (queueWorkers.has(job.id) && !persisting.has(track.id)) {
            persisting.add(track.id)
            try {
              await fileStorage.save(track.id, blob, track.mimeType ?? 'audio/mpeg')
            } finally {
              persisting.delete(track.id)
            }
            const durationSeconds = await probeAudioDurationSeconds(blob)
            if (durationSeconds) {
              void useLibraryStore.getState().upsertTrackDuration(job.bookId, track.id, durationSeconds)
            }
            await db.downloads.update(job.id, {
              status: 'done',
              progress: 1,
              bytesDownloaded: blob.size,
              totalBytes: blob.size,
              updatedAt: new Date().toISOString(),
            })
          }
        } catch (error) {
          if (isAbortError(error)) return
          const raw = error instanceof Error ? error.message : 'Download failed'
          // Safari: "Load failed" / Chrome: "Failed to fetch" al perder red o pasar a segundo plano.
          const networkLost = /load failed|failed to fetch|network/i.test(raw) || !navigator.onLine
          if (networkLost) networkInterrupted = true
          await db.downloads.update(job.id, {
            status: networkLost ? 'queued' : 'error',
            error: networkLost ? 'Conexion interrumpida. Se reanudara al volver a la app con conexion.' : raw,
            updatedAt: new Date().toISOString(),
          })
        } finally {
          queueWorkers.delete(job.id)
        }
      }),
    )
    set({ ...(await snapshot()), running: Math.max(0, get().running - batch.length) })
    // Tras un corte de red no reintentamos en bucle: se reanuda con 'online'/'visible'.
    if (!networkInterrupted && (await db.downloads.where('status').equals('queued').count()) > 0) {
      await get().process()
    }
  },
  async registerDownloadedTrack(bookId, track, blob) {
    const profileId = activeProfileId()
    const id = downloadId(profileId, track.id)
    const existing = await db.downloads.get(id)
    // Si la cola ya lo esta bajando/guardando, ella se encarga de persistirlo.
    if (existing?.status === 'done' || existing?.status === 'running' || persisting.has(track.id)) return
    persisting.add(track.id)
    try {
      await fileStorage.save(track.id, blob, track.mimeType ?? blob.type ?? 'audio/mpeg')
      await db.downloads.put({
        id,
        profileId,
        bookId,
        trackId: track.id,
        status: 'done',
        progress: 1,
        bytesDownloaded: blob.size,
        totalBytes: blob.size,
        lastPlayedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      set(await snapshot())
    } catch {
      // Sin espacio u OPFS no disponible: se seguira reproduciendo en streaming.
    } finally {
      persisting.delete(track.id)
    }
  },
}))
