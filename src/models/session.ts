import * as moment from 'moment-timezone';
import { Subconference, Day, Level, Format, Language, TextFormat } from "./basic";
import { MiniLocation } from './location';
import { MiniTrack } from './track';
import { MiniSpeaker } from './speaker';
import { Enclosure } from './enclosure';
import { Link } from './link';

export interface MiniSession {
  id: string
  title: string
}

export interface Session extends MiniSession {
  type: "session",
  event: string,
  subconference?: Subconference;
  subtitle?: string
  abstract: string
  description: string
  description_format?: TextFormat
  url: string
  begin?: moment.Moment
  end?: moment.Moment
  duration?: number
  day?: Day
  location?: MiniLocation
  /** Free-text hint where the session takes place (e.g. "By the elevator to the big room").
   *  Not a structured location: shown next to (or instead of) `location`. */
  location_note?: string | null
  track: MiniTrack
  format?: Format
  level?: Level 
  lang: Language
  /** @deprecated Use `translations` (and `captions`) instead. */
  translated_langs?: Language[]
  /** Languages this session is translated into (live interpretation or dubbed recordings). Independent of enclosures. */
  translations?: Language[]
  /** Languages this session is closed-captioned / subtitled in. Independent of enclosures. */
  captions?: Language[]
  speakers: MiniSpeaker[]
  will_be_recorded?: boolean
  cancelled?: boolean
  enclosures: Enclosure[]
  links: Link[]
  related_sessions?: MiniSession[]
}

export enum SessionState {
  PLANNED,
  SCHEDULED
}

export function stateForSession(session: Session): SessionState {
  if (session.begin && session.end && (session.location || session.location_note)) return SessionState.SCHEDULED;
  return SessionState.PLANNED;
}
