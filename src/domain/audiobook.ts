export type LibrarySource = 'drive'

export type AudioFormat = 'mp3' | 'm4a' | 'm4b' | 'aac' | 'ogg' | 'opus' | 'unknown'

export interface AudioTrack {
  id: string
  bookId: string
  title: string
  index: number
  durationSeconds?: number
  mimeType?: string
  format: AudioFormat
  driveFileId?: string
  localPath?: string
  fileSize?: number
}

export interface Audiobook {
  id: string
  source: LibrarySource
  title: string
  author: string
  narrator: string
  description?: string
  coverUrl?: string
  coverFileId?: string
  /** metadata.json en la carpeta Drive del libro (y su fecha, para invalidar la copia local). */
  metadataFileId?: string
  metadataModifiedTime?: string
  publisher?: string
  publishedYear?: number
  genres?: string[]
  isbn?: string
  coverGradient?: string
  totalDurationSeconds: number
  trackCount: number
  folderId?: string
  folderPath?: string
  updatedAt: string
}

export interface ListeningProgress {
  bookId: string
  trackId: string
  positionSeconds: number
  updatedAt: string
  completed: boolean
  speed: number
}

export interface DownloadState {
  id: string
  /** Perfil dueño de la descarga; sin valor = perfil principal (filas anteriores a los perfiles). */
  profileId?: string
  bookId: string
  trackId: string
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled'
  progress: number
  bytesDownloaded: number
  totalBytes?: number
  error?: string
  /** Ultima vez que se reprodujo este capitulo (para el borrado automatico de lo ya escuchado). */
  lastPlayedAt?: string
  updatedAt: string
}

export interface BookCollection {
  id: string
  name: string
  /** Orden manual de los libros dentro de la coleccion */
  bookIds: string[]
  createdAt: string
  updatedAt: string
  /** Tombstone: se conserva para propagar el borrado entre dispositivos */
  deleted?: boolean
}
