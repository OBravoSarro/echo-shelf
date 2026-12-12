import { describe, expect, it } from 'vitest'
import { mergeKnownDurations, scanDriveLibrary } from './drive-scanner'

describe('drive scanner', () => {
  it('sorts tracks naturally and groups by folder', () => {
    const files = [
      { id: 't10', name: '10.mp3', mimeType: 'audio/mpeg', parents: ['folder-a'] },
      { id: 't1', name: '1.mp3', mimeType: 'audio/mpeg', parents: ['folder-a'] },
      { id: 't2', name: '2.mp3', mimeType: 'audio/mpeg', parents: ['folder-a'] },
      { id: 'cover', name: 'cover.jpg', mimeType: 'image/jpeg', parents: ['folder-a'] },
    ]
    const result = scanDriveLibrary(files)
    expect(result.books).toHaveLength(1)
    expect(result.tracks.map((item) => item.title)).toEqual(['1', '2', '10'])
  })
})

describe('metadata.json', () => {
  const audio = { id: 't1', name: '1.mp3', mimeType: 'audio/mpeg', parents: ['folder-a'] }

  it('detecta el metadata.json de la carpeta del libro', () => {
    const files = [
      audio,
      { id: 'meta', name: 'metadata.json', mimeType: 'application/json', parents: ['folder-a'], modifiedTime: '2026-02-01T10:00:00.000Z' },
    ]
    const [book] = scanDriveLibrary(files).books
    expect(book.metadataFileId).toBe('meta')
    expect(book.metadataModifiedTime).toBe('2026-02-01T10:00:00.000Z')
  })

  it('reconoce el nombre sin distinguir mayusculas y elige el mas reciente si hay duplicados', () => {
    const files = [
      audio,
      { id: 'old', name: 'metadata.json', mimeType: 'application/json', parents: ['folder-a'], modifiedTime: '2026-01-01T00:00:00.000Z' },
      { id: 'new', name: 'Metadata.JSON', mimeType: 'application/json', parents: ['folder-a'], modifiedTime: '2026-03-01T00:00:00.000Z' },
    ]
    expect(scanDriveLibrary(files).books[0].metadataFileId).toBe('new')
  })

  it('no confunde un metadata.json de otra carpeta ni otros json', () => {
    const files = [
      audio,
      { id: 'other', name: 'metadata.json', mimeType: 'application/json', parents: ['folder-b'] },
      { id: 'notes', name: 'notes.json', mimeType: 'application/json', parents: ['folder-a'] },
    ]
    expect(scanDriveLibrary(files).books[0].metadataFileId).toBeUndefined()
  })
})

describe('mergeKnownDurations', () => {
  it('conserva las duraciones medidas y recalcula el total', () => {
    const files = [
      { id: 't1', name: '1.mp3', mimeType: 'audio/mpeg', parents: ['folder-a'] },
      { id: 't2', name: '2.mp3', mimeType: 'audio/mpeg', parents: ['folder-a'] },
    ]
    const scanned = scanDriveLibrary(files)
    const merged = mergeKnownDurations(scanned, new Map([['track-t1', 600], ['track-t2', 900]]))
    expect(merged.tracks.map((track) => track.durationSeconds)).toEqual([600, 900])
    expect(merged.books[0].totalDurationSeconds).toBe(1500)
  })
})
