import type { ListeningProgress } from '../../domain/audiobook'
import { db } from '../../infrastructure/persistence/db'

/**
 * Perfiles de escucha dentro de una misma cuenta. Comparten libros, metadatos,
 * colecciones y descargas; cada uno tiene su propio progreso y capitulos leidos.
 *
 * El perfil "default" es el de siempre: sigue usando exactamente las mismas
 * tablas/claves que antes de existir los perfiles, asi que no hay migracion y
 * los datos actuales no se tocan.
 */
export const DEFAULT_PROFILE_ID = 'default'
export const DEFAULT_PROFILE_NAME = 'Principal'

export interface Profile {
  id: string
  name: string
  createdAt: string
  /** Tombstone para propagar el borrado entre dispositivos. */
  deleted?: boolean
}

const PROFILES_KEY = 'profiles'
const ACTIVE_PROFILE_KEY = 'active-profile'
const TRACK_READ_PREFIX = 'track-read:'
const PROFILE_TRACK_READ_PREFIX = 'track-read@'

export const isDefaultProfile = (profileId: string): boolean => profileId === DEFAULT_PROFILE_ID

export const defaultProfile = (): Profile => ({
  id: DEFAULT_PROFILE_ID,
  name: DEFAULT_PROFILE_NAME,
  createdAt: new Date(0).toISOString(),
})

export const createProfileId = (): string => `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** Prefijo de las claves de "capitulos leidos" de un perfil (en `settings`). */
export const readTrackPrefix = (profileId: string): string =>
  isDefaultProfile(profileId) ? TRACK_READ_PREFIX : `${PROFILE_TRACK_READ_PREFIX}${profileId}:`

export const readTrackKey = (profileId: string, bookId: string): string => `${readTrackPrefix(profileId)}${bookId}`

/** Asegura que el perfil por defecto siempre exista, el primero, y sin duplicados. */
export const normalizeProfiles = (items: Profile[]): Profile[] => {
  const seen = new Set<string>([DEFAULT_PROFILE_ID])
  const stored = items.find((item) => item.id === DEFAULT_PROFILE_ID)
  const base: Profile = { ...defaultProfile(), ...(stored?.name?.trim() ? { name: stored.name.trim() } : {}) }
  const others = items.filter((item) => {
    if (seen.has(item.id) || !item.id || typeof item.name !== 'string') return false
    seen.add(item.id)
    return true
  })
  return [base, ...others]
}

/** Union de dos listas de perfiles (local y nube): un borrado en cualquiera gana. */
export const mergeProfiles = (local: Profile[], remote: Profile[]): Profile[] => {
  const byId = new Map<string, Profile>()
  for (const item of [...remote, ...local]) {
    const current = byId.get(item.id)
    if (!current) {
      byId.set(item.id, item)
      continue
    }
    byId.set(item.id, { ...current, ...item, deleted: current.deleted || item.deleted ? true : undefined })
  }
  return normalizeProfiles(Array.from(byId.values()))
}

export const visibleProfiles = (items: Profile[]): Profile[] => items.filter((item) => !item.deleted)

export const loadProfiles = async (): Promise<Profile[]> => {
  const setting = await db.settings.get(PROFILES_KEY)
  if (!setting) return [defaultProfile()]
  try {
    const parsed = JSON.parse(setting.value) as unknown
    if (!Array.isArray(parsed)) return [defaultProfile()]
    const items = parsed.filter(
      (item): item is Profile => Boolean(item) && typeof item.id === 'string' && typeof item.name === 'string',
    )
    return normalizeProfiles(items)
  } catch {
    return [defaultProfile()]
  }
}

export const saveProfiles = async (items: Profile[]): Promise<void> => {
  await db.settings.put({ key: PROFILES_KEY, value: JSON.stringify(items), updatedAt: new Date().toISOString() })
}

export const loadActiveProfileId = async (profiles: Profile[]): Promise<string> => {
  const setting = await db.settings.get(ACTIVE_PROFILE_KEY)
  const id = setting?.value
  if (id && visibleProfiles(profiles).some((item) => item.id === id)) return id
  return DEFAULT_PROFILE_ID
}

export const saveActiveProfileId = async (profileId: string): Promise<void> => {
  await db.settings.put({ key: ACTIVE_PROFILE_KEY, value: profileId, updatedAt: new Date().toISOString() })
}

// ─── Progreso por perfil ──────────────────────────────────────────────────────
// Perfil por defecto: tabla `progress` de siempre. Resto: `profileProgress`.

const profileProgressKey = (profileId: string, bookId: string): string => `${profileId}:${bookId}`

export const loadProfileProgress = async (profileId: string): Promise<ListeningProgress[]> => {
  if (isDefaultProfile(profileId)) return db.progress.toArray()
  const rows = await db.profileProgress.where('profileId').equals(profileId).toArray()
  return rows.map(({ key: _key, profileId: _profileId, ...progress }) => progress)
}

export const getProfileProgress = async (profileId: string, bookId: string): Promise<ListeningProgress | undefined> => {
  if (isDefaultProfile(profileId)) return db.progress.get(bookId)
  const row = await db.profileProgress.get(profileProgressKey(profileId, bookId))
  if (!row) return undefined
  const { key: _key, profileId: _profileId, ...progress } = row
  return progress
}

export const putProfileProgress = async (profileId: string, progress: ListeningProgress): Promise<void> => {
  if (isDefaultProfile(profileId)) {
    await db.progress.put(progress)
    return
  }
  await db.profileProgress.put({ ...progress, key: profileProgressKey(profileId, progress.bookId), profileId })
}

/** Borra todo el tracking local de un perfil (nunca el del perfil por defecto). */
export const deleteProfileData = async (profileId: string): Promise<void> => {
  if (isDefaultProfile(profileId)) return
  await db.profileProgress.where('profileId').equals(profileId).delete()
  await db.settings.where('key').startsWith(readTrackPrefix(profileId)).delete()
}
