import * as axios from 'axios';
import { Session, Enclosure } from '../../models';

interface VocConference {
  events: { link: string, url: string, guid: string, }[];
  acronym: string;
}

export interface VocVideo {
  guid: string;
  poster_url: string;
  link: string;
  recordings: VocRecording[];
}

export interface VocRecording {
  folder: "webm-hd" | "webm-sd" | "h264-sd" | "h264-hd";
  high_quality: boolean;
  recording_url: string;
  mime_type: string;
  language: string // e.g. "eng", "deu", "eng-deu"
}


interface VocReliveStream {
  guid: string;
  mp4: string;
  playlist: string;
  thumbnail: string;
  title: string;
  room: string;
  status: "recorded" | "live";
}

function addReliveEnclosure(relive: VocReliveStream, session: Session, useMp4 = false): Session {
  const result = session;

  if (relive.status === "recorded" && sessionMatchesReliveStream(session, relive)) {
    if (useMp4) {
      const enclosure: Enclosure = {
        url: `https:${relive.mp4}`,
        mimetype: "video/mp4",
        type: "recording",
        title: session.title,
        thumbnail: `https:${relive.thumbnail}`,
      };
      result.enclosures.push(enclosure);
    } else {
      const enclosure: Enclosure = {
        url: `https:${relive.playlist}`,
        mimetype: "application/x-mpegurl",
        type: "recording",
        title: session.title,
        thumbnail: `https:${relive.thumbnail}`,
      };
      result.enclosures.push(enclosure);
    }
  }

  return result;
}

export function addRecordingEnclosure(video: VocVideo, session: Session): Session {
  const result = session;

  // Prefer HD, then a recording in the session language (also multi-language recordings like `eng-deu`),
  // falling back to any mp4 (e.g. when the schedule language doesn't match the actual talk)
  const vocLanguage = session.lang.id === "de" ? "deu" : session.lang.id === "en" ? "eng" : undefined;
  const mp4Recordings = video.recordings
    .filter(r => r.mime_type === "video/mp4" && !r.recording_url.includes("slides"))
    .sort((a, b) => (a.high_quality === b.high_quality ? 0 : a.high_quality ? -1 : 1));
  const resultRecording: VocRecording | undefined =
    mp4Recordings.find(r => r.language === vocLanguage)
    ?? mp4Recordings.find(r => vocLanguage !== undefined && r.language.split("-").includes(vocLanguage))
    ?? mp4Recordings[0];

  if (resultRecording) {
    const enclosure: Enclosure = {
      url: resultRecording.recording_url,
      mimetype: resultRecording.mime_type,
      type: "recording",
      title: session.title,
      thumbnail: video.poster_url,
    };
    result.enclosures.push(enclosure);
  }

  return result;
}


export async function addReliveEnclosures(slug: string, sessions: Session[]): Promise<Session[]> {
  const sessioById = new Map<string, Session>();
  sessions.forEach(s => sessioById.set(s.id, s));
  const url = `https://cdn.c3voc.de/relive/${slug}/index.json`;
  const { data }: { data: VocReliveStream[] } = await axios.default.get(url);

  data.forEach(reliveStream => {
    if (reliveStream.status !== "recorded") return;

    // const session = sessioById.get(reliveStream.guid);
    const session = sessions.find(s => sessionMatchesReliveStream(s, reliveStream))
    if (!session) return;

    // Only add re-live if we don't have recordings yet
    const exsistingRecordings = session.enclosures.filter(e => e.type === "recording");
    if (exsistingRecordings.length > 0) return;

    const resultSession = addReliveEnclosure(reliveStream, session);
    sessioById.set(resultSession.id, resultSession);
  });

  return Array.from(sessioById.values());
}

function sessionMatchesReliveStream(session: Session, reliveStream: VocReliveStream): boolean {
  return session.location?.label_en === reliveStream.room 
      && session.title === reliveStream.title
}

export async function addRecordingEnclosues(slug: string, sessions: Session[], useGuid = false): Promise<Session[]> {
  const sessioById = new Map<string, Session>();
  sessions.forEach(s => sessioById.set(s.id, s));

  const url = `https://api.media.ccc.de/public/conferences/${slug}`
  const { data } = await axios.default.get(url);
  const vocConf = data as VocConference;
  const sessionIds = sessions.map(s => s.id);
  const sessionUrls = sessions.map(s => s.url);
  const sessionUrlsWithSlash = sessions.map(s => `${s.url}/`);
  const vocVideoPromises = vocConf.events
    .filter(e => sessionUrls.includes(e.link) 
               || sessionUrlsWithSlash.includes(e.link)
               || sessionIds.includes(e.guid))
    .map(e => axios.default.get(e.url));
  const videos: VocVideo[] = [];
  for (const vocVideoPromise of vocVideoPromises) {
    try {
      const vocVideoResponse = await vocVideoPromise;
      const vocVideo: VocVideo = vocVideoResponse.data;
      videos.push(vocVideo);
    } catch (e) {
      console.error(`Could not load VOC VOD video: ${e}`)
      continue;
    }
  }
  for (const vocVideo of videos) {
    let session: Session | undefined
    if (useGuid) {
      // for HUB based conferneces the GUID is identical to the GUID in the Fahrplan data
      session = sessions.find(s => s.id === vocVideo.guid);
    } else {
      session = sessions.find(s => s.url === vocVideo.link);
      if (!session) {
        session = sessions.find(s => `${s.url}/` === vocVideo.link);
      }
    }
    
    if (session) {
      const resultSession = addRecordingEnclosure(vocVideo, session);
      sessioById.set(resultSession.id, resultSession);
    }
  }
  return Array.from(sessioById.values());
}