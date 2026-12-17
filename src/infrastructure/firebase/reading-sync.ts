import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  setDoc,
  type FirestoreError,
  type Unsubscribe,
} from 'firebase/firestore'
import type { Audiobook, BookCollection, ListeningProgress } from '../../domain/audiobook'
import { firestoreDb } from './client'

export interface CloudBookState {
  bookId: string
  progress?: ListeningProgress
  progressUpdatedAtMs?: number
  readTrackIds?: string[]
  readTrackIdsUpdatedAtMs?: number
}

export interface CloudBookMetadata {
  bookId: string
  patch?: Partial<Pick<Audiobook, 'title' | 'author' | 'narrator' | 'description' | 'coverUrl' | 'coverFileId' | 'publisher' | 'publishedYear' | 'genres' | 'isbn'>>
  updatedAtMs?: number
}

const DEFAULT_PROFILE = 'default'
// El perfil principal conserva la ruta de siempre (sin migrar nada en Firestore);
// el resto cuelgan de users/{uid}/profiles/{profileId}/bookStates.
const userBookStateCollection = (userId: string, profileId: string) =>
  profileId === DEFAULT_PROFILE
    ? collection(firestoreDb!, 'users', userId, 'bookStates')
    : collection(firestoreDb!, 'users', userId, 'profiles', profileId, 'bookStates')
const userBookStateDoc = (userId: string, profileId: string, bookId: string) =>
  profileId === DEFAULT_PROFILE
    ? doc(firestoreDb!, 'users', userId, 'bookStates', bookId)
    : doc(firestoreDb!, 'users', userId, 'profiles', profileId, 'bookStates', bookId)
const userProfilesDoc = (userId: string) => doc(firestoreDb!, 'users', userId, 'preferences', 'profiles')
const userPreferencesDoc = (userId: string) => doc(firestoreDb!, 'users', userId, 'preferences', 'bookOrder')
const userBookMetadataCollection = (userId: string) => collection(firestoreDb!, 'users', userId, 'bookMetadata')
const userBookMetadataDoc = (userId: string, bookId: string) => doc(firestoreDb!, 'users', userId, 'bookMetadata', bookId)
const userCollectionsCollection = (userId: string) => collection(firestoreDb!, 'users', userId, 'collections')
const userCollectionDoc = (userId: string, collectionId: string) => doc(firestoreDb!, 'users', userId, 'collections', collectionId)

export const canUseReadingSync = (): boolean => Boolean(firestoreDb)

export const subscribeCloudBookStates = (
  userId: string,
  profileId: string,
  onData: (states: CloudBookState[]) => void,
  onError: (error: FirestoreError) => void,
): Unsubscribe => {
  if (!firestoreDb) {
    return () => {}
  }
  return onSnapshot(
    userBookStateCollection(userId, profileId),
    (snapshot) => {
      const states = snapshot.docs.map((entry) => {
        const data = entry.data() as Partial<CloudBookState>
        return {
          bookId: entry.id,
          progress: data.progress,
          progressUpdatedAtMs: data.progressUpdatedAtMs,
          readTrackIds: Array.isArray(data.readTrackIds) ? data.readTrackIds.filter((item): item is string => typeof item === 'string') : [],
          readTrackIdsUpdatedAtMs: data.readTrackIdsUpdatedAtMs,
        } satisfies CloudBookState
      })
      onData(states)
    },
    onError,
  )
}

export const subscribeCloudBookMetadata = (
  userId: string,
  onData: (states: CloudBookMetadata[]) => void,
  onError: (error: FirestoreError) => void,
): Unsubscribe => {
  if (!firestoreDb) {
    return () => {}
  }
  return onSnapshot(
    userBookMetadataCollection(userId),
    (snapshot) => {
      const states = snapshot.docs.map((entry) => {
        const data = entry.data() as Partial<CloudBookMetadata>
        return {
          bookId: entry.id,
          patch: data.patch,
          updatedAtMs: data.updatedAtMs,
        } satisfies CloudBookMetadata
      })
      onData(states)
    },
    onError,
  )
}

export const pushCloudProgress = async (userId: string, profileId: string, progress: ListeningProgress): Promise<void> => {
  if (!firestoreDb) return
  const updatedAtMs = Date.parse(progress.updatedAt)
  await setDoc(
    userBookStateDoc(userId, profileId, progress.bookId),
    {
      progress,
      progressUpdatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : Date.now(),
      updatedAtMs: Date.now(),
    },
    { merge: true },
  )
}

export const pushCloudReadTracks = async (
  userId: string,
  profileId: string,
  bookId: string,
  trackIds: string[],
  readTrackIdsUpdatedAtMs: number,
): Promise<void> => {
  if (!firestoreDb) return
  await setDoc(
    userBookStateDoc(userId, profileId, bookId),
    {
      readTrackIds: Array.from(new Set(trackIds)),
      readTrackIdsUpdatedAtMs,
      updatedAtMs: Date.now(),
    },
    { merge: true },
  )
}

export const pushCloudBookMetadata = async (
  userId: string,
  bookId: string,
  patch: Partial<Pick<Audiobook, 'title' | 'author' | 'narrator' | 'description' | 'coverUrl' | 'coverFileId' | 'publisher' | 'publishedYear' | 'genres' | 'isbn'>>,
  updatedAtMs: number,
): Promise<void> => {
  if (!firestoreDb) return
  await setDoc(
    userBookMetadataDoc(userId, bookId),
    {
      patch,
      updatedAtMs,
    },
    { merge: true },
  )
}

// ─── Book order ───────────────────────────────────────────────────────────────

export const pushBookOrder = async (userId: string, orderedIds: string[]): Promise<void> => {
  if (!firestoreDb) return
  await setDoc(
    userPreferencesDoc(userId),
    { order: orderedIds, updatedAtMs: Date.now() },
    { merge: true },
  )
}

export const fetchBookOrder = async (userId: string): Promise<string[] | null> => {
  if (!firestoreDb) return null
  const snap = await getDoc(userPreferencesDoc(userId))
  if (!snap.exists()) return null
  const data = snap.data() as { order?: unknown }
  if (!Array.isArray(data.order)) return null
  return data.order.filter((id): id is string => typeof id === 'string')
}

// ─── Collections ──────────────────────────────────────────────────────────────

export const subscribeCloudCollections = (
  userId: string,
  onData: (collections: BookCollection[]) => void,
  onError: (error: FirestoreError) => void,
): Unsubscribe => {
  if (!firestoreDb) {
    return () => {}
  }
  return onSnapshot(
    userCollectionsCollection(userId),
    (snapshot) => {
      const items = snapshot.docs.flatMap((entry): BookCollection[] => {
        const data = entry.data() as Partial<BookCollection> & { updatedAtMs?: number }
        if (typeof data.name !== 'string') return []
        const updatedAtMs = typeof data.updatedAtMs === 'number' ? data.updatedAtMs : 0
        return [
          {
            id: entry.id,
            name: data.name,
            bookIds: Array.isArray(data.bookIds) ? data.bookIds.filter((item): item is string => typeof item === 'string') : [],
            createdAt: typeof data.createdAt === 'string' ? data.createdAt : new Date(updatedAtMs).toISOString(),
            updatedAt: new Date(updatedAtMs).toISOString(),
            deleted: data.deleted === true,
          },
        ]
      })
      onData(items)
    },
    onError,
  )
}

export const pushCloudCollection = async (userId: string, item: BookCollection): Promise<void> => {
  if (!firestoreDb) return
  const updatedAtMs = Date.parse(item.updatedAt)
  // Firestore no admite `undefined`: todos los campos van siempre definidos
  await setDoc(userCollectionDoc(userId, item.id), {
    name: item.name,
    bookIds: item.bookIds,
    createdAt: item.createdAt,
    deleted: item.deleted === true,
    updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : Date.now(),
  })
}

// ─── Profiles ─────────────────────────────────────────────────────────────────

export interface CloudProfile {
  id: string
  name: string
  createdAt: string
  deleted?: boolean
}

export const fetchCloudProfiles = async (userId: string): Promise<CloudProfile[] | null> => {
  if (!firestoreDb) return null
  const snap = await getDoc(userProfilesDoc(userId))
  if (!snap.exists()) return null
  const data = snap.data() as { items?: unknown }
  if (!Array.isArray(data.items)) return null
  return data.items.flatMap((item): CloudProfile[] => {
    const entry = item as Partial<CloudProfile>
    if (typeof entry.id !== 'string' || typeof entry.name !== 'string') return []
    return [
      {
        id: entry.id,
        name: entry.name,
        createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : new Date(0).toISOString(),
        deleted: entry.deleted === true,
      },
    ]
  })
}

export const pushCloudProfiles = async (userId: string, items: CloudProfile[]): Promise<void> => {
  if (!firestoreDb) return
  // Firestore no admite `undefined`: todos los campos van siempre definidos
  await setDoc(userProfilesDoc(userId), {
    items: items.map((item) => ({ id: item.id, name: item.name, createdAt: item.createdAt, deleted: item.deleted === true })),
    updatedAtMs: Date.now(),
  })
}
