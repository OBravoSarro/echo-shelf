import { describe, expect, it } from 'vitest'
import { DEFAULT_PROFILE_ID, mergeProfiles, normalizeProfiles, readTrackKey, readTrackPrefix, visibleProfiles } from './profiles'

describe('profiles', () => {
  it('el perfil por defecto conserva las claves de siempre', () => {
    expect(readTrackKey(DEFAULT_PROFILE_ID, 'b1')).toBe('track-read:b1')
  })

  it('los otros perfiles usan un prefijo que no se solapa con el principal', () => {
    const key = readTrackKey('p-abc', 'b1')
    expect(key).toBe('track-read@p-abc:b1')
    expect(key.startsWith(readTrackPrefix(DEFAULT_PROFILE_ID))).toBe(false)
  })

  it('siempre hay un perfil principal, el primero y sin duplicar', () => {
    const list = normalizeProfiles([{ id: 'p1', name: 'Ana', createdAt: 'x' }])
    expect(list.map((item) => item.id)).toEqual([DEFAULT_PROFILE_ID, 'p1'])
    expect(normalizeProfiles([]).length).toBe(1)
  })

  it('une perfiles local y remoto y el borrado gana', () => {
    const merged = mergeProfiles(
      [{ id: 'p1', name: 'Ana', createdAt: 'x' }],
      [
        { id: 'p1', name: 'Ana', createdAt: 'x', deleted: true },
        { id: 'p2', name: 'Luis', createdAt: 'y' },
      ],
    )
    expect(visibleProfiles(merged).map((item) => item.id)).toEqual([DEFAULT_PROFILE_ID, 'p2'])
  })
})
