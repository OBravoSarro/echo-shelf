import type { DownloadState } from '../../domain/audiobook'

/** Un capitulo descargado y ya escuchado se borra si pasan 3 dias sin volver a reproducirlo. */
export const PLAYED_DOWNLOAD_TTL_MS = 3 * 24 * 60 * 60 * 1000

/**
 * Descargas que toca borrar para liberar espacio:
 * - solo las terminadas (`done`);
 * - solo capitulos ya reproducidos: con `lastPlayedAt`, o, en descargas anteriores
 *   a este registro, los marcados como leidos (se cuenta desde la descarga);
 * - nunca el capitulo donde se quedo cada libro (para poder reanudar sin red).
 */
export const selectStaleDownloads = ({
  jobs,
  now,
  ttlMs = PLAYED_DOWNLOAD_TTL_MS,
  readTrackIds,
  resumeTrackIds,
}: {
  jobs: DownloadState[]
  now: number
  ttlMs?: number
  readTrackIds: ReadonlySet<string>
  resumeTrackIds: ReadonlySet<string>
}): DownloadState[] =>
  jobs.filter((job) => {
    if (job.status !== 'done') return false
    if (resumeTrackIds.has(job.trackId)) return false
    const reference = job.lastPlayedAt ?? (readTrackIds.has(job.trackId) ? job.updatedAt : undefined)
    if (!reference) return false
    const referenceMs = Date.parse(reference)
    if (!Number.isFinite(referenceMs)) return false
    return now - referenceMs >= ttlMs
  })
