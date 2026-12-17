import { describe, expect, it } from 'vitest'
import type { DownloadState } from '../../domain/audiobook'
import { PLAYED_DOWNLOAD_TTL_MS, selectStaleDownloads } from './download-cleanup'

const NOW = Date.parse('2026-12-20T12:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const DAY = 24 * 60 * 60 * 1000

const job = (trackId: string, patch: Partial<DownloadState> = {}): DownloadState => ({
  id: `download-${trackId}`,
  bookId: 'b1',
  trackId,
  status: 'done',
  progress: 1,
  bytesDownloaded: 1,
  updatedAt: ago(10 * DAY),
  ...patch,
})

const select = (jobs: DownloadState[], read: string[] = [], resume: string[] = []) =>
  selectStaleDownloads({ jobs, now: NOW, readTrackIds: new Set(read), resumeTrackIds: new Set(resume) }).map((item) => item.trackId)

describe('selectStaleDownloads', () => {
  it('borra lo reproducido hace mas de 3 dias', () => {
    expect(select([job('t1', { lastPlayedAt: ago(PLAYED_DOWNLOAD_TTL_MS + 1000) })])).toEqual(['t1'])
  })

  it('conserva lo reproducido hace menos de 3 dias', () => {
    expect(select([job('t1', { lastPlayedAt: ago(2 * DAY) })])).toEqual([])
  })

  it('nunca borra lo descargado que no se ha reproducido', () => {
    expect(select([job('t1')])).toEqual([])
  })

  it('en descargas antiguas usa "leido" y la fecha de descarga', () => {
    expect(select([job('t1')], ['t1'])).toEqual(['t1'])
    expect(select([job('t1', { updatedAt: ago(DAY) })], ['t1'])).toEqual([])
  })

  it('conserva el capitulo donde quedo el libro', () => {
    expect(select([job('t1', { lastPlayedAt: ago(9 * DAY) })], [], ['t1'])).toEqual([])
  })

  it('ignora descargas no terminadas', () => {
    expect(select([job('t1', { status: 'queued', lastPlayedAt: ago(9 * DAY) })])).toEqual([])
  })
})
