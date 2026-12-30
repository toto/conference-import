import { URL } from 'url';
import * as moment from 'moment-timezone';
import * as ConferenceModel from "../../models";
import { English, languageFromIsoCode } from "../rp/language";
import { colorArrayFromHex, mkId, repairNestedMarkdownLinks } from "../util";
import type { ScheduleV2DataSourceFormat } from "./dataFormat";

/**
 * Types for the C3VOC schedule v2 format, see https://c3voc.de/schedule/schema2.json
 */

/** Either a plain string or a map of ISO 639-1 language codes to strings */
export type ScheduleV2LocalizableString = string | Record<string, string> | null | undefined;

export interface ScheduleV2Image {
  url: string
}

export interface ScheduleV2Reference {
  type?: "SLIDES" | "PAPER" | "WEB" | "BLOG" | "ARTICLE" | "BOOK" | "MEDIA" | "RELATED" | "FEEDBACK" | "ORIGIN" | "ACTIVITYPUB" | "ATPROTO" | "INTERPRETATION"
  url: string
  title?: string
  languages?: string[]
  service?: "MASTODON" | "VOCTOWEB" | "PEERTUBE" | "FORGEJO" | "GITLAB"
}

export interface ScheduleV2RoomReference {
  guid: string
  name?: string
  slug?: string
}

export interface ScheduleV2Location {
  name: string
  address?: string
  url?: string
}

export interface ScheduleV2Participant {
  name: string
  role?: "SPEAKER" | "MODERATOR" | "CONTRIBUTOR" | "HOST" | "GUEST"
  guid?: string
}

export type ScheduleV2EventState = "DRAFT" | "SUBMITTED" | "ACCEPTED" | "REJECTED" | "WITHDRAWN" | "CONFIRMED" | "DELAYED" | "CANCELED" | "DELETED";

export interface ScheduleV2Event {
  guid: string
  code?: string
  type: string // "TALK", "WORKSHOP", …, or "BREAK" / "META" for meta events
  start?: string // "2026-12-27T11:00:00+01:00"
  end?: string // "2026-12-27T11:30:00+01:00"
  duration?: string // ISO 8601 duration, only for unscheduled events
  room?: ScheduleV2RoomReference | null
  location?: ScheduleV2Location | null
  slug?: string
  url: string
  title: string
  subtitle?: string | null
  track?: { slug: string } | null
  languages?: string[] | null
  abstract?: ScheduleV2LocalizableString
  description?: ScheduleV2LocalizableString
  image?: ScheduleV2Image | null
  participants?: ScheduleV2Participant[]
  links?: ScheduleV2Reference[]
  attachments?: ScheduleV2Reference[]
  state?: ScheduleV2EventState | null
  /** UPPER_SNAKE_CASE flags, e.g. `DO_NOT_RECORD`. Unknown flags are ignored. */
  flags?: string[] | null
}

export interface ScheduleV2Person {
  guid: string
  name: string
  url?: string
  biography?: string | null
  avatar?: ScheduleV2Image | null
  links?: ScheduleV2Reference[]
}

export interface ScheduleV2Track {
  name: string
  slug: string
  type?: string
  colors?: { light?: string, dark?: string }
}

export type ScheduleV2RecordingFeature = "RECORD_BY_DEFAULT" | "NOT_RECORDED_BY_DEFAULT" | "RECORDING_FORBIDDEN" | "RECORDING_NOT_POSSIBLE" | "UNKNOWN";

export interface ScheduleV2Room {
  guid: string
  name: string
  slug?: string
  type?: "LECTURE_HALL" | "STAGE" | "WORKSHOP" | "OUTSIDE" | "VIRTUAL" | "PROJECT" | "HANGAR" | "OTHER"
  stream?: { id?: string } | null
  description?: ScheduleV2LocalizableString
  capacity?: number | null
  url?: string
  features?: { recording?: ScheduleV2RecordingFeature }
  parent?: { type?: string, name?: string, slug?: string, guid: string } | null
}

export interface ScheduleV2Data {
  $schema?: string
  schedule: {
    version: string
    state?: "DRAFT" | "PUBLISHED" | "ARCHIVED"
    baseUrl?: string
    conference: {
      acronym: string
      title: string
      start: string
      end: string
      url?: string
      timeZone?: { name: string }
      tracks?: ScheduleV2Track[]
      rooms?: ScheduleV2Room[]
      days: { index: number, date: string, start: string, end: string }[]
    }
    events: ScheduleV2Event[]
    persons?: ScheduleV2Person[]
  }
}

/** Meta events (breaks etc.) are not sessions */
const META_EVENT_TYPES = ["BREAK", "META"];

/** Events in these states are not (or no longer) part of the schedule */
const HIDDEN_EVENT_STATES: ScheduleV2EventState[] = ["REJECTED", "WITHDRAWN", "DELETED"];

/** Event flag: the speakers opted out of recording */
const DO_NOT_RECORD_FLAG = "DO_NOT_RECORD";

const STAGE_ROOM_TYPES = ["LECTURE_HALL", "STAGE"];

export function isImportableEvent(event: ScheduleV2Event): boolean {
  if (META_EVENT_TYPES.includes(event.type)) return false;
  if (event.state && HIDDEN_EVENT_STATES.includes(event.state)) return false;
  return true;
}

/** Picks a string from a localizable string, preferring the given languages in order. */
export function localizedString(value: ScheduleV2LocalizableString, preferredLanguages: (string | undefined)[]): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") return value;
  for (const lang of preferredLanguages) {
    if (lang && typeof value[lang] === "string") return value[lang];
  }
  return Object.values(value).find(v => typeof v === "string");
}

/** Resolves possibly relative URLs (e.g. `/congress/2026/hub/de/assembly/foo/`) against the schedule base URL */
export function absoluteUrl(url: string, baseUrl: string | undefined): string {
  if (!baseUrl) return url;
  try {
    return new URL(url, baseUrl).toString();
  } catch {
    return url;
  }
}

/** Whether a schedule link is dropped by the source's `ignoredLinks` config */
export function isIgnoredReference(reference: ScheduleV2Reference, url: string, config: ScheduleV2DataSourceFormat): boolean {
  const ignored = config.ignoredLinks;
  if (!ignored) return false;
  if (reference.type && ignored.types?.includes(reference.type)) return true;
  if (ignored.hosts?.length) {
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return false;
    }
    return ignored.hosts.some(h => {
      const ignoredHost = h.toLowerCase();
      return host === ignoredHost || host.endsWith(`.${ignoredHost}`);
    });
  }
  return false;
}

function serviceForReference(reference: ScheduleV2Reference): ConferenceModel.Link["service"] {
  if (reference.service === "MASTODON" || reference.type === "ACTIVITYPUB") return "mastodon";
  return "web";
}

export function trackId(track: ScheduleV2Track): string {
  return mkId(track.name);
}

export function locationsFromJson(data: ScheduleV2Data, config: ScheduleV2DataSourceFormat): ConferenceModel.Location[] {
  const rooms = data.schedule.conference.rooms ?? [];

  // Only rooms listed in the conference are locations. Free-text event places
  // (`event.location`, e.g. "TBA", "In front of Kinky Geeks") become a session's `location_note`.
  return rooms.map((room, index) => ({
    id: room.guid,
    type: 'location',
    event: config.eventId,
    label_en: room.name,
    label_de: room.name,
    is_stage: room.type ? STAGE_ROOM_TYPES.includes(room.type) : false,
    order_index: index,
  }));
}

/** Free-text place of an event, if any (not a structured location) */
export function locationNote(event: ScheduleV2Event): string | null {
  const name = event.location?.name?.trim();
  return name ? name : null;
}

/** Maps location ids (room guids) to the C3VOC stream ids given in the schedule */
export function locationIdToStreamIdFromJson(data: ScheduleV2Data): Record<string, string> {
  const result: Record<string, string> = {};
  for (const room of data.schedule.conference.rooms ?? []) {
    if (room.stream?.id) {
      result[room.guid] = room.stream.id;
    }
  }
  return result;
}

export function tracksFromJson(data: ScheduleV2Data, config: ScheduleV2DataSourceFormat): ConferenceModel.Track[] {
  const { tracks } = data.schedule.conference;
  if (!tracks) return [];

  return tracks.map(track => {
    const color = (track.colors?.light ? colorArrayFromHex(track.colors.light) : null) ?? config.defaultTrack.color;
    const darkColor = (track.colors?.dark ? colorArrayFromHex(track.colors.dark) : null) ?? color;
    return {
      id: trackId(track),
      type: 'track',
      event: config.eventId,
      color,
      darkColor,
      label_en: track.name,
      label_de: track.name,
    };
  });
}

export function subconferencesAndLocationIdMapFromJson(data: ScheduleV2Data, config: ScheduleV2DataSourceFormat): { subconferences: ConferenceModel.Subconference[], locationIdToSubconferenceId: Map<string, string> } {
  const locationIdToSubconferenceId: Map<string, string> = new Map();
  const result: Map<string, ConferenceModel.Subconference> = new Map();

  for (const room of data.schedule.conference.rooms ?? []) {
    const { parent } = room;
    if (!parent || !parent.slug || !parent.name) continue;
    if (parent.type && parent.type !== "Assembly") continue;
    if (parent.slug === config.mainConferenceAssemblySlug) continue;

    locationIdToSubconferenceId.set(room.guid, parent.slug);
    result.set(parent.slug, {
      type: 'subconference',
      id: parent.slug,
      label: parent.name,
      event: config.eventId,
    });
  }

  return {
    subconferences: Array.from(result.values()),
    locationIdToSubconferenceId,
  };
}

export function subconferencesFromJson(data: ScheduleV2Data, config: ScheduleV2DataSourceFormat): ConferenceModel.Subconference[] {
  return subconferencesAndLocationIdMapFromJson(data, config).subconferences;
}

export function sessionsFromJson(data: ScheduleV2Data, locations: ConferenceModel.Location[], tracks: ConferenceModel.Track[], config: ScheduleV2DataSourceFormat): ConferenceModel.Session[] {
  const { conference, baseUrl } = data.schedule;
  const { subconferences, locationIdToSubconferenceId } = subconferencesAndLocationIdMapFromJson(data, config);
  const roomsByGuid = new Map((conference.rooms ?? []).map(r => [r.guid, r]));
  const tracksBySlug = new Map((conference.tracks ?? []).map(t => [t.slug, t]));

  const result: ConferenceModel.Session[] = [];
  for (const event of data.schedule.events) {
    if (!isImportableEvent(event)) continue;

    const room = event.room ? roomsByGuid.get(event.room.guid) ?? null : null;
    const roomGuid = event.room?.guid;
    const fullLocation = roomGuid ? locations.find(l => l.id === roomGuid) ?? null : null;

    const subconferenceId = fullLocation ? locationIdToSubconferenceId.get(fullLocation.id) : undefined;
    const subconference = subconferenceId ? subconferences.find(s => s.id === subconferenceId) : undefined;

    const scheduleTrack = event.track ? tracksBySlug.get(event.track.slug) : undefined;
    const track = scheduleTrack ? tracks.find(t => t.id === trackId(scheduleTrack)) : undefined;

    const session = sessionFromJson(event, {
      track: track ?? null,
      scheduleTrack: scheduleTrack ?? null,
      fullLocation,
      room,
      subconference: subconference ?? null,
      baseUrl,
    }, config);
    if (session) result.push(session);
  }

  return result;
}

export interface SessionContext {
  /** Matching full track, if the track is listed in the conference */
  track: ConferenceModel.Track | null
  /** The schedule track the event references */
  scheduleTrack: ScheduleV2Track | null
  /** The full location matching the event's room */
  fullLocation: ConferenceModel.Location | null
  /** The schedule room the event references */
  room: ScheduleV2Room | null
  subconference: ConferenceModel.Subconference | null
  baseUrl?: string
}

export function sessionFromJson(json: ScheduleV2Event, context: SessionContext, config: ScheduleV2DataSourceFormat): ConferenceModel.Session | null {
  const id = json.guid;
  if (!id) return null;
  const { title } = json;

  // Track
  let track: ConferenceModel.MiniTrack = config.defaultTrack;
  if (context.track) {
    // Copy as mini track: the full track (with its schedule colors) is exported via `tracks`
    track = { id: context.track.id, label_en: context.track.label_en, label_de: context.track.label_de };
  } else if (json.track?.slug) {
    const name = context.scheduleTrack?.name ?? json.track.slug;
    track = { id: mkId(name), label_en: name, label_de: name };
  }

  // Time
  let begin: moment.Moment | undefined;
  let end: moment.Moment | undefined;
  if (json.start && json.end) {
    begin = moment(json.start);
    end = moment(json.end);
  } else if (json.start && json.duration) {
    begin = moment(json.start);
    end = moment(json.start).add(moment.duration(json.duration));
  }

  // Language: the first language is the primary language of the session
  const primaryLanguage = (json.languages ?? []).map(l => languageFromIsoCode(l)).find(l => l !== null) ?? null;
  const lang = primaryLanguage ?? English;
  const preferredLanguages = [config.preferredLanguage ?? "en", lang.id];

  // Location
  let location: ConferenceModel.MiniLocation | undefined;
  if (context.fullLocation) {
    location = {
      id: context.fullLocation.id,
      label_en: context.fullLocation.label_en,
      label_de: context.fullLocation.label_de,
    };
  } else if (json.room) {
    const name = json.room.name ?? json.room.slug ?? json.room.guid;
    console.warn(`WARNING: Unknown room '${name}' (${json.room.guid})`);
    location = { id: json.room.guid, label_en: name, label_de: name };
  }
  const location_note = locationNote(json);

  // Links
  const links: ConferenceModel.Link[] = [];

  if (config.c3nav && location) {
    const c3navSlug = config.c3nav.locationIdToNavSlug[location.id];
    if (c3navSlug) {
      links.push({
        url: `${config.c3nav.baseUrl}${c3navSlug}/`,
        type: "session-link",
        title: `C3Nav: ${location.label_en}`,
        service: "web",
      });
    }
  }

  if (json.location?.url) {
    const url = absoluteUrl(json.location.url, context.baseUrl);
    links.push({
      url,
      type: "session-link",
      title: location_note ?? url,
      service: "web",
    });
  }

  const now = moment();
  for (const reference of [...(json.links ?? []), ...(json.attachments ?? [])]) {
    if (!reference.url) continue;
    const url = absoluteUrl(reference.url, context.baseUrl);
    if (isIgnoredReference(reference, url, config)) continue;
    if (reference.type === "FEEDBACK") {
      // only add feedback after session is done
      if (end && now.isAfter(end)) {
        links.push({ url, type: "feedback-link", title: reference.title ?? "Session feedback", service: "web" });
      }
      continue;
    }
    links.push({
      url,
      type: "session-link",
      title: reference.title ?? url,
      service: serviceForReference(reference),
    });
  }

  if (typeof config.alternateSessionBase === "string") {
    const slug = json.slug ?? json.url.split('/').filter(part => part.length > 0).pop();
    if (slug) {
      const url = `${config.alternateSessionBase}${slug}`;
      // Also add the URL with a trailing slash to work around an app bug
      for (const alternateUrl of [url, `${url}/`]) {
        links.push({
          url: alternateUrl,
          type: "session-alternate",
          title,
          service: "web",
        });
      }
    }
  }

  // Recording
  let will_be_recorded: boolean | undefined;
  if (config.voc?.recordedLocationIds && location?.id && config.voc.recordedLocationIds.includes(location.id)) {
    will_be_recorded = true;
  }
  const recording = context.room?.features?.recording;
  if (recording === "RECORD_BY_DEFAULT") {
    will_be_recorded = true;
  } else if (recording === "NOT_RECORDED_BY_DEFAULT"
    || recording === "RECORDING_FORBIDDEN"
    || recording === "RECORDING_NOT_POSSIBLE") {
    will_be_recorded = false;
  }
  // The opt-out of a single event overrides the room. A missing flag says nothing about recording.
  if (json.flags?.includes(DO_NOT_RECORD_FLAG)) {
    will_be_recorded = false;
  }

  const enclosures: ConferenceModel.Enclosure[] = [];
  if (config.fakeVideos && config.fakeVideos[id]) {
    enclosures.push(config.fakeVideos[id]);
  }

  const subtitle = json.subtitle && json.subtitle.trim().length > 0 ? json.subtitle : undefined;

  const speakers: ConferenceModel.MiniSpeaker[] = [];
  for (const participant of json.participants ?? []) {
    if (!participant.guid) continue;
    if (speakers.some(s => s.id === participant.guid)) continue;
    speakers.push({ id: participant.guid, name: participant.name });
  }

  const result: ConferenceModel.Session = {
    id,
    type: "session",
    event: config.eventId,
    title,
    subtitle,
    abstract: repairNestedMarkdownLinks(localizedString(json.abstract, preferredLanguages) ?? ""),
    description: repairNestedMarkdownLinks(localizedString(json.description, preferredLanguages) ?? ""),
    description_format: "markdown",
    url: json.url,
    track,
    begin,
    end,
    location,
    location_note,
    lang,
    speakers,
    enclosures,
    links,
    subconference: context.subconference ?? undefined,
    will_be_recorded,
  };

  if (json.state === "CANCELED") {
    result.cancelled = true;
  }

  return result;
}

export function speakersFromJson(data: ScheduleV2Data, config: ScheduleV2DataSourceFormat): ConferenceModel.Speaker[] {
  const { baseUrl } = data.schedule;

  // Collect sessions per person from the event participants
  const sessionsByPersonId: Map<string, ConferenceModel.MiniSession[]> = new Map();
  const nameByPersonId: Map<string, string> = new Map();
  for (const event of data.schedule.events) {
    if (!isImportableEvent(event)) continue;
    for (const participant of event.participants ?? []) {
      if (!participant.guid) continue;
      const sessions = sessionsByPersonId.get(participant.guid) ?? [];
      if (!sessions.some(s => s.id === event.guid)) {
        sessions.push({ id: event.guid, title: event.title });
      }
      sessionsByPersonId.set(participant.guid, sessions);
      nameByPersonId.set(participant.guid, participant.name);
    }
  }

  const result: Map<string, ConferenceModel.Speaker> = new Map();
  for (const person of data.schedule.persons ?? []) {
    const sessions = sessionsByPersonId.get(person.guid);
    // Only import persons participating in an imported session
    if (!sessions) continue;

    const links: ConferenceModel.Link[] = (person.links ?? [])
      .filter(l => l.url)
      .map(l => ({ reference: l, url: absoluteUrl(l.url, baseUrl) }))
      .filter(({ reference, url }) => !isIgnoredReference(reference, url, config))
      .map(({ reference, url }) => ({
        url,
        type: 'speaker-link',
        title: reference.title ?? reference.url,
        service: serviceForReference(reference),
      }));

    result.set(person.guid, {
      id: person.guid,
      name: person.name,
      type: 'speaker',
      event: config.eventId,
      photo: person.avatar?.url ? absoluteUrl(person.avatar.url, baseUrl) : undefined,
      url: person.url ?? null,
      biography: person.biography ? repairNestedMarkdownLinks(person.biography) : undefined,
      biography_format: "markdown",
      links,
      sessions,
    });
  }

  // Participants without a person entry (e.g. in DRAFT schedules) still become speakers
  for (const [id, sessions] of sessionsByPersonId) {
    if (result.has(id)) continue;
    result.set(id, {
      id,
      name: nameByPersonId.get(id) ?? id,
      type: 'speaker',
      event: config.eventId,
      url: null,
      biography_format: "markdown",
      links: [],
      sessions,
    });
  }

  return Array.from(result.values());
}
