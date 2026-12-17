import Dexie, { type EntityTable } from 'dexie'
import type { Audiobook, AudioTrack, BookCollection, DownloadState, ListeningProgress } from '../../domain/audiobook'

export interface AuthState {
  id: 'google'
  userId?: string
  accessToken?: string
  expiresAt?: number
  connectedEmail?: string
  displayName?: string
  photoUrl?: string
  updatedAt: string
}

export interface FileEntry {
  id: string
  blob?: Blob
  opfsPath?: string
  mimeType: string
  size: number
  updatedAt: string
}

/** Progreso de los perfiles distintos del principal (el principal usa `progress`). */
export interface ProfileProgressEntry extends ListeningProgress {
  key: string
  profileId: string
}

export interface SettingValue {
  key: string
  value: string
  updatedAt: string
}

class EchoShelfDb extends Dexie {
  books!: EntityTable<Audiobook, 'id'>
  tracks!: EntityTable<AudioTrack, 'id'>
  progress!: EntityTable<ListeningProgress, 'bookId'>
  downloads!: EntityTable<DownloadState, 'id'>
  auth!: EntityTable<AuthState, 'id'>
  files!: EntityTable<FileEntry, 'id'>
  settings!: EntityTable<SettingValue, 'key'>
  collections!: EntityTable<BookCollection, 'id'>
  profileProgress!: EntityTable<ProfileProgressEntry, 'key'>

  constructor() {
    super('echo-shelf-db')
    this.version(1).stores({
      books: '&id, source, updatedAt, title',
      tracks: '&id, bookId, index, format',
      progress: '&bookId, trackId, updatedAt',
      downloads: '&id, bookId, trackId, status, updatedAt',
      auth: '&id, updatedAt',
      files: '&id, updatedAt',
      settings: '&key, updatedAt',
    })
    this.version(2).stores({
      books: '&id, source, updatedAt, title',
      tracks: '&id, bookId, index, format',
      progress: '&bookId, trackId, updatedAt',
      downloads: '&id, bookId, trackId, status, updatedAt',
      auth: '&id, updatedAt',
      files: '&id, updatedAt',
      settings: '&key, updatedAt',
      collections: '&id, updatedAt',
    })
    // Aditiva: los datos existentes no se tocan.
    this.version(3).stores({
      profileProgress: '&key, profileId, bookId',
    })
  }
}

export const db = new EchoShelfDb()
