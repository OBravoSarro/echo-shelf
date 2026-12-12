import { describe, expect, it } from 'vitest'
import { buildMetadataFile } from './metadata-file.ts'

const build = (meta: Parameters<typeof buildMetadataFile>[0]) => JSON.parse(buildMetadataFile(meta))

describe('buildMetadataFile', () => {
  it('writes the fields EchoShelf understands', () => {
    expect(build({ title: 'Dune', author: 'Frank Herbert', narrator: 'Simon Vance', year: '1965', genre: 'Sci-Fi' })).toEqual({
      version: 1,
      title: 'Dune',
      author: 'Frank Herbert',
      narrator: 'Simon Vance',
      publishedYear: 1965,
      genres: ['Sci-Fi'],
    })
  })

  it('keeps the real hyphen in the author (the folder name has to protect it, the file does not)', () => {
    expect(build({ title: 'La náusea', author: 'Jean-Paul Sartre', narrator: '' }).author).toBe('Jean-Paul Sartre')
  })

  it('omits empty fields instead of writing blanks', () => {
    expect(build({ title: 'Dune', author: '  ', narrator: '' })).toEqual({ version: 1, title: 'Dune' })
  })

  it('extracts the year from full dates and ignores garbage', () => {
    expect(build({ title: 'a', author: '', narrator: '', year: '2012-05-01' }).publishedYear).toBe(2012)
    expect(build({ title: 'a', author: '', narrator: '', year: 'n/a' }).publishedYear).toBeUndefined()
  })

  it('splits genres and drops generic rip tags like "Audiobook"', () => {
    expect(build({ title: 'a', author: '', narrator: '', genre: 'Fantasy; Aventura, Audiobook' }).genres).toEqual(['Fantasy', 'Aventura'])
    expect(build({ title: 'a', author: '', narrator: '', genre: 'Audiobook' }).genres).toBeUndefined()
  })

  it('ends with a newline and is valid JSON', () => {
    expect(buildMetadataFile({ title: 'a', author: '', narrator: '' }).endsWith('\n')).toBe(true)
  })
})
