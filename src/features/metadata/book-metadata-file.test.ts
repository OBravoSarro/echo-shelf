import { describe, expect, it } from 'vitest'
import type { Audiobook } from '../../domain/audiobook'
import { parseBookMetadataFile, serializeBookMetadataFile } from './book-metadata-file'

const book = (overrides: Partial<Audiobook> = {}): Audiobook => ({
  id: 'drive-folder-a',
  source: 'drive',
  title: 'Dune',
  author: 'Frank Herbert',
  narrator: 'Simon Vance',
  totalDurationSeconds: 3600,
  trackCount: 2,
  folderId: 'folder-a',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

describe('parseBookMetadataFile', () => {
  it('lee todos los campos del formulario', () => {
    const patch = parseBookMetadataFile(
      JSON.stringify({
        version: 1,
        title: ' Dune ',
        author: 'Frank Herbert',
        narrator: 'Simon Vance',
        description: 'Arrakis',
        publisher: 'Ace',
        publishedYear: 1965,
        genres: ['Sci-Fi', ' Clasico ', ''],
        isbn: '9780441172719',
      }),
    )
    expect(patch).toEqual({
      title: 'Dune',
      author: 'Frank Herbert',
      narrator: 'Simon Vance',
      description: 'Arrakis',
      publisher: 'Ace',
      publishedYear: 1965,
      genres: ['Sci-Fi', 'Clasico'],
      isbn: '9780441172719',
    })
  })

  it('devuelve undefined si no es JSON ni un objeto', () => {
    expect(parseBookMetadataFile('{ roto')).toBeUndefined()
    expect(parseBookMetadataFile('[1,2]')).toBeUndefined()
    expect(parseBookMetadataFile('"texto"')).toBeUndefined()
  })

  it('descarta solo el campo con tipo erroneo y conserva el resto', () => {
    const patch = parseBookMetadataFile(JSON.stringify({ title: 42, author: 'Ana', genres: 'no-array', publishedYear: 'abc' }))
    expect(patch).toEqual({ author: 'Ana' })
  })

  it('acepta el ano como texto numerico y no incluye valores vacios', () => {
    const patch = parseBookMetadataFile(JSON.stringify({ title: '  ', publishedYear: '1999', publisher: '' }))
    expect(patch).toEqual({ publishedYear: 1999 })
  })

  it('ignora claves desconocidas', () => {
    expect(parseBookMetadataFile(JSON.stringify({ title: 'X', foo: 'bar' }))).toEqual({ title: 'X' })
  })

  it('lee una portada externa', () => {
    expect(parseBookMetadataFile(JSON.stringify({ coverUrl: 'https://covers.openlibrary.org/b/id/1-L.jpg' }))).toEqual({
      coverUrl: 'https://covers.openlibrary.org/b/id/1-L.jpg',
    })
  })
})

describe('serializeBookMetadataFile', () => {
  it('omite los campos vacios', () => {
    const json = JSON.parse(serializeBookMetadataFile(book({ description: '  ', genres: [] })))
    expect(json).toEqual({ version: 1, title: 'Dune', author: 'Frank Herbert', narrator: 'Simon Vance' })
  })

  it('no exporta la portada hospedada en Drive, pero si una externa', () => {
    const drive = JSON.parse(serializeBookMetadataFile(book({ coverUrl: 'https://drive.google.com/thumbnail?id=abc&sz=w1024', coverFileId: 'abc' })))
    expect(drive.coverUrl).toBeUndefined()
    const external = JSON.parse(serializeBookMetadataFile(book({ coverUrl: 'https://covers.openlibrary.org/b/id/1-L.jpg' })))
    expect(external.coverUrl).toBe('https://covers.openlibrary.org/b/id/1-L.jpg')
  })

  it('hace ida y vuelta con parseBookMetadataFile', () => {
    const original = book({
      description: 'Arrakis',
      publisher: 'Ace',
      publishedYear: 1965,
      genres: ['Sci-Fi', 'Clasico'],
      isbn: '9780441172719',
    })
    expect(parseBookMetadataFile(serializeBookMetadataFile(original))).toEqual({
      title: 'Dune',
      author: 'Frank Herbert',
      narrator: 'Simon Vance',
      description: 'Arrakis',
      publisher: 'Ace',
      publishedYear: 1965,
      genres: ['Sci-Fi', 'Clasico'],
      isbn: '9780441172719',
    })
  })
})
