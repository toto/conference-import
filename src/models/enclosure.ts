/** One audio track (language) of a stream or recording. */
export interface AudioTrack {
  /** ISO language code of the audio */
  lang: string
  /** `true` for a live translation / dub, `false` for the original audio of the session */
  translation: boolean
}

export interface Enclosure {
  url: string
  mimetype: string
  thumbnail?: string
  title?: string
  type: "slides" | "recording" | "livestream"
  /** Whether this is an audio-only or a video stream/file. Clients fall back to `mimetype` if missing. */
  media?: "audio" | "video"
  /** Audio tracks contained in a livestream or recording. */
  audio_tracks?: AudioTrack[]
  /** ISO language codes of the audio or subtitle languages. Kept in sync with `audio_tracks` for older clients. */
  languages?: string[]
}

/** Unique language codes of the given audio tracks, in order. */
export function audioTracksToLanguages(tracks: AudioTrack[]): string[] {
  return tracks.map(t => t.lang).filter((lang, index, all) => all.indexOf(lang) === index);
}
