import { describe, expect, it } from 'vitest'
import { buildMetadataFile } from '../../../tools/audiobook-processor/lib/metadata-file.ts'
import { parseBookMetadataFile } from './book-metadata-file'

/**
 * El audiobook-processor escribe metadata.json sin compartir codigo con la app.
 * Este test garantiza que lo que genera es exactamente lo que la app lee.
 */
describe('audiobook-processor metadata.json contract', () => {
  it('the app parses every field the processor writes', () => {
    const text = buildMetadataFile({
      title: 'La náusea',
      author: 'Jean-Paul Sartre',
      narrator: 'Pepe Mediavilla',
      year: '1938',
      genre: 'Filosofía; Novela',
    })
    expect(parseBookMetadataFile(text)).toEqual({
      title: 'La náusea',
      author: 'Jean-Paul Sartre',
      narrator: 'Pepe Mediavilla',
      publishedYear: 1938,
      genres: ['Filosofía', 'Novela'],
    })
  })
})
