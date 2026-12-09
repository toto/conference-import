import * as axios from "axios";
import { Enclosure, Session, AudioTrack, audioTracksToLanguages } from "../../models";

interface VocStream {
  roomSlug: string,
  name: string,
  thumbUrl: string,
  streamUrl: string,
  translated: boolean,
  media: "audio" | "video",
  mimetype: string,
  /** Display name of the stream, e.g. `Tent 1 (Curie) FullHD Video (Translated)` */
  title?: string,
  /** Height in pixels for video streams */
  videoHeight?: number,
}

const mimetypeForStreamType: Record<string, string> = {
  hls: "application/x-mpegurl",
  dash: "application/dash+xml",
  webm: "video/webm",
  mp3: "audio/mpeg",
  opus: "audio/ogg",
};

export function parseVocStreams(json: any, slug: string, mediaType = 'video', streamType = 'hls'): VocStream[] {
  const streams: VocStream[] = [];
  const conference = json.find((a: {slug: string}) => a.slug === slug);
  if (conference) {
    conference.groups.forEach((group: any) => {
      group.rooms.forEach((room: any) => {
        room.streams.forEach((stream: any) => {
          const streamUrl = stream.urls[streamType];
          if (!streamUrl || stream.type !== mediaType) return;
          streams.push({
            roomSlug: room.slug,
            name: room.schedulename,
            thumbUrl: room.thumb,
            streamUrl: streamUrl.url,
            translated: stream.isTranslated === true,
            media: stream.type === 'audio' ? 'audio' : 'video',
            mimetype: mimetypeForStreamType[streamType] ?? "application/octet-stream",
            title: typeof stream.display === 'string' ? stream.display.trim() : undefined,
            videoHeight: Array.isArray(stream.videoSize) ? stream.videoSize[1] : undefined,
          });
        });
      });
    });
  }
  return streams;
}

export function enclosureFromVocJson(vocJson: any, mimeType = 'video/mp4'): Enclosure | undefined {
  const poster = vocJson.poster_url;
  const streamUrl = vocJson.recordings.find((r: any) => r.mime_type === mimeType && r.filename.indexOf('slides') === -1);
  if (!streamUrl) return undefined;
  return {
    url: streamUrl.recording_url,
    mimetype: mimeType,
    type: 'recording',
    thumbnail: poster,
  };
}

export enum VocLiveStreamType {
  hls = "hls",
  webm = "webm",
  dash = "dash",
  mp3 = "mp3",
  opus = "opus",
}

export enum VocLiveMediaType {
  audio = "audio",
  video = "video",
  dash = "dash",
}

/** Loads live stream data from a running conference.
 * Loads the video streams of `mediaType`/`streamType` and, unless `audioStreamType` is `null`,
 * also the audio-only streams in `audioStreamType`.
 * Defaults to `https://streaming.media.ccc.de/streams/v2.json`
 * To test use `https://streaming.test.c3voc.de/streams/v2.json`
 */
export async function loadVocLiveStreams(
  slug: string,
  mediaType: VocLiveMediaType = VocLiveMediaType.video,
  streamType: VocLiveStreamType = VocLiveStreamType.hls,
  streamApiUrl = 'https://streaming.media.ccc.de/streams/v2.json',
  audioStreamType: VocLiveStreamType | null = VocLiveStreamType.mp3,
) {
  const conferences = await axios.default.get(streamApiUrl);
  const streams = parseVocStreams(conferences.data, slug, mediaType, streamType);
  if (audioStreamType && mediaType !== VocLiveMediaType.audio) {
    return streams.concat(audioStreamsWithFallback(conferences.data, slug, audioStreamType));
  }
  return streams;
}

/** Audio streams in the preferred type; rooms that don't offer it (current VOC setups only publish
 *  audio as HLS) fall back to HLS audio. */
export function audioStreamsWithFallback(json: any, slug: string, preferredType: VocLiveStreamType): VocStream[] {
  const preferred = parseVocStreams(json, slug, VocLiveMediaType.audio, preferredType);
  if (preferredType === VocLiveStreamType.hls) return preferred;
  const key = (s: VocStream) => `${s.roomSlug}-${s.translated}`;
  const covered = new Set(preferred.map(key));
  const fallback = parseVocStreams(json, slug, VocLiveMediaType.audio, VocLiveStreamType.hls)
    .filter(s => !covered.has(key(s)));
  return preferred.concat(fallback);
}

/** VOC does not say which language a translated stream is in, use the CCC convention de <-> en. */
function translationLanguageFor(sessionLang: string): string {
  return sessionLang === 'de' ? 'en' : 'de';
}

/** Order in which stream variants are attached, native video first so clients picking the first livestream get the original. */
const streamVariants: { media: "audio" | "video", translated: boolean }[] = [
  { media: "video", translated: false },
  { media: "video", translated: true },
  { media: "audio", translated: false },
  { media: "audio", translated: true },
];

const variantKey = (media: string, translated: boolean) => `${media}-${translated ? 'translated' : 'native'}`;

/**
 * Adds VOC live stream enclosures to sessions, matching the VOC room's schedule name with the session's location label.
 * @param locationIdToStreamId optional map of location ids to VOC stream ids (the VOC room slug), checked before the room name.
 */
export function addLiveStreamEnclosures(sessions: Session[], vocStreams: VocStream[], locationIdToStreamId: Record<string, string> = {}): Session[] {
  // room name / room slug -> variant -> best stream (largest video)
  const streamsByRoomName: Record<string, Record<string, VocStream>> = {};
  const streamsByRoomSlug: Record<string, Record<string, VocStream>> = {};
  const addBestStream = (index: Record<string, Record<string, VocStream>>, room: string, stream: VocStream) => {
    const variants = index[room] ?? (index[room] = {});
    const key = variantKey(stream.media, stream.translated);
    const existing = variants[key];
    if (!existing || (stream.videoHeight ?? 0) > (existing.videoHeight ?? 0)) {
      variants[key] = stream;
    }
  };
  vocStreams.forEach(stream => {
    if (stream.name) addBestStream(streamsByRoomName, stream.name.toLowerCase(), stream);
    if (stream.roomSlug) addBestStream(streamsByRoomSlug, stream.roomSlug.toLowerCase(), stream);
  });

  return sessions.map(session => {
    const updatedSession = session;
    if (updatedSession.location && updatedSession.location.label_en) {
      const roomNameEn = updatedSession.location.label_en.toLowerCase();
      const roomNameDe = updatedSession.location.label_de?.toLowerCase();
      const streamId = locationIdToStreamId[updatedSession.location.id]?.toLowerCase();
      const variants = (streamId ? streamsByRoomSlug[streamId] : undefined)
        ?? streamsByRoomName[roomNameEn]
        ?? streamsByRoomName[roomNameDe ?? ''];
      if (variants) {
        streamVariants.forEach(({ media, translated }) => {
          const stream = variants[variantKey(media, translated)];
          if (!stream) return;
          const audioTracks: AudioTrack[] = [{
            lang: translated ? translationLanguageFor(session.lang.id) : session.lang.id,
            translation: translated,
          }];
          const liveStream: Enclosure = {
            url: stream.streamUrl,
            thumbnail: stream.thumbUrl,
            mimetype: stream.mimetype,
            type: "livestream",
            media,
            audio_tracks: audioTracks,
            languages: audioTracksToLanguages(audioTracks),
          };
          if (stream.title) liveStream.title = stream.title;
          updatedSession.enclosures.push(liveStream);
        });
      } else {
        if (process.env.DEBUG) {
          console.info(`Found no stream for room '${roomNameEn}' in ${JSON.stringify(Object.keys(streamsByRoomName))}`)
        }
      }
    }

    return updatedSession;
  });
}
