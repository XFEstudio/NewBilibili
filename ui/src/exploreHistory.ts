import type { Profile, Video } from './types'

// Keep only card metadata already delivered to this login session. A new profile
// instance after login or logout never inherits a previous session's suggestions.
const sessions = new WeakMap<Profile, Map<string, Video>>()
const capacity = 240

export function rememberVideos(profile: Profile, videos: Video[]) {
  let entries = sessions.get(profile)
  if (!entries) sessions.set(profile, entries = new Map())
  for (const video of videos.slice(-capacity)) {
    if (!video.mid || video.isAd) continue
    entries.delete(video.bvid)
    entries.set(video.bvid, video)
  }
  while (entries.size > capacity) entries.delete(entries.keys().next().value!)
}

export function cachedUploads(profile: Profile, mid: number) {
  return [...(sessions.get(profile)?.values() ?? [])]
    .filter(video => video.mid === mid)
    .sort((a, b) => (b.published ?? 0) - (a.published ?? 0))
}
