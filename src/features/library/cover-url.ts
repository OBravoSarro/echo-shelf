/** Helpers puros sobre URLs de portada (sin dependencias de red ni de auth). */

export const isDriveHostedCoverUrl = (value?: string): boolean => {
  if (!value) return false
  try {
    const parsed = new URL(value)
    return (
      parsed.hostname.includes('drive.google.com') ||
      parsed.hostname.includes('googleusercontent.com') ||
      parsed.searchParams.has('id')
    )
  } catch {
    return false
  }
}

export const extractDriveFileIdFromUrl = (url?: string): string | undefined => {
  if (!url) return undefined
  try {
    return new URL(url).searchParams.get('id') ?? undefined
  } catch {
    return undefined
  }
}
