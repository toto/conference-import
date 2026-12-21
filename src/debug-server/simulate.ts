import * as moment from 'moment-timezone';
import { ConferenceData } from '../importer/importer';
import { Day, Enclosure, Location, Session } from '../models';
import { HLS_MIMETYPE, LIVE_TEST_STREAMS, TestStream, VOD_TEST_STREAMS } from './test-streams';

/**
 * Turns real conference data into a simulated past, running or upcoming
 * conference: all times are moved relative to "now" and livestreams /
 * recordings are replaced with public HLS test streams.
 */

export type SimulationMode = "original" | "past" | "live" | "upcoming";
export const simulationModes: SimulationMode[] = ["original", "past", "live", "upcoming"];

export interface SimulationOptions {
  mode: SimulationMode
  /** past: days between the conference's last day and today. Default 3. */
  daysAgo?: number
  /** upcoming: days from today until the conference's first day. Default 7. */
  daysUntil?: number
  /** live: 1-based conference day that becomes today. Default 1. */
  liveDay?: number
  /** live: original time of day (`HH:mm`, event time zone) that becomes now.
   *  Default: the moment of `liveDay` with the most sessions running. */
  liveTime?: string
  /** live: only move by whole days, so sessions keep their time of day.
   *  Whether anything is running then depends on the current time of day. */
  keepWallClock?: boolean
  /** Share (0–1) of stage locations that get a livestream. Default 2/3. */
  streamedLocationShare?: number
  /** live: minutes after a session ended until its recording shows up.
   *  Negative values disable recordings while live. Default 15. */
  recordingDelayMinutes?: number
}

/** How far the schedule moves: whole calendar days (keeping wall-clock times
 *  in the event's time zone) plus a remainder in seconds. */
export interface SimulationShift {
  days: number
  seconds: number
}

export interface SimulationSummary {
  mode: SimulationMode
  now: string
  timezone: string
  shift: SimulationShift
  firstBegin?: string
  lastEnd?: string
  sessions: number
  runningNow: number
  runningWithStream: number
  withLivestream: number
  withRecording: number
  streamedLocations: string[]
}

export interface SimulationResult {
  data: ConferenceData
  shift: SimulationShift
  summary: SimulationSummary
}

export const DEFAULT_STREAMED_LOCATION_SHARE = 2 / 3;
const DEFAULT_DAYS_AGO = 3;
const DEFAULT_DAYS_UNTIL = 7;
const DEFAULT_RECORDING_DELAY_MINUTES = 15;
/** Sessions longer than this (all-day assemblies, etc.) don't count when looking for the busiest moment. */
const MAX_BUSY_SESSION_HOURS = 4;

const ISO_DAY = 'YYYY-MM-DD';

// The models type these as moments, but in the JSON they are ISO strings.
const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const beginOf = (s: Session) => asString(s.begin);
const endOf = (s: Session) => asString(s.end);

export function timezoneOf(data: ConferenceData): string {
  const tz = data.event.locations?.[0]?.timezone;
  return tz && moment.tz.zone(tz) ? tz : 'UTC';
}

function sortedDays(data: ConferenceData): Day[] {
  return [...data.days].sort((a, b) => a.date.localeCompare(b.date));
}

function scheduled(data: ConferenceData): Session[] {
  return data.sessions
    .filter(s => beginOf(s) && endOf(s))
    .sort((a, b) => moment(beginOf(a)).valueOf() - moment(beginOf(b)).valueOf());
}

function daysBetween(from: string, to: string): number {
  return moment.utc(to, ISO_DAY).diff(moment.utc(from, ISO_DAY), 'days');
}

function shiftDate(date: string, days: number): string {
  return moment.utc(date, ISO_DAY).add(days, 'days').format(ISO_DAY);
}

function shiftMoment(value: string, shift: SimulationShift, tz: string): moment.Moment {
  return moment.tz(value, tz).add(shift.days, 'days').add(shift.seconds, 'seconds');
}

/** Moves an ISO date-time and keeps its style (`…Z` or `…+01:00`). */
export function shiftInstant(value: string, shift: SimulationShift, tz: string): string {
  const shifted = shiftMoment(value, shift, tz);
  return /z$/i.test(value) ? shifted.toISOString() : shifted.format();
}

/** The date (`YYYY-MM-DD`) of the 1-based conference day. */
function conferenceDayDate(data: ConferenceData, dayNumber: number, tz: string): string | undefined {
  const days = sortedDays(data);
  const index = Math.max(1, Math.floor(dayNumber)) - 1;
  if (days.length > 0) return days[Math.min(index, days.length - 1)].date;
  const sessions = scheduled(data);
  const firstBegin = sessions.length > 0 ? beginOf(sessions[0]) : undefined;
  const start = asString(data.event.date?.[0]) ?? (firstBegin ? moment.tz(firstBegin, tz).format(ISO_DAY) : undefined);
  return start ? shiftDate(start.substring(0, 10), index) : undefined;
}

/** The instant of the given day at which the most (short) sessions are running. */
export function busiestMoment(data: ConferenceData, dayDate: string, tz: string): moment.Moment | undefined {
  const day = data.days.find(d => d.date === dayDate);
  const candidates = scheduled(data).filter(s => {
    if (s.cancelled) return false;
    if (day && s.day) return s.day.id === day.id;
    return moment.tz(beginOf(s), tz).format(ISO_DAY) === dayDate;
  });
  const ranges = candidates
    .map(s => ({ begin: moment(beginOf(s)).valueOf(), end: moment(endOf(s)).valueOf() }))
    .filter(r => r.end > r.begin && r.end - r.begin <= MAX_BUSY_SESSION_HOURS * 3600 * 1000);
  let best: number | undefined;
  let bestCount = 0;
  ranges.forEach(candidate => {
    // A minute after a session starts, so the session itself counts as running.
    const t = candidate.begin + 60 * 1000;
    const count = ranges.filter(r => r.begin <= t && t < r.end).length;
    if (count > bestCount || (count === bestCount && best !== undefined && t < best)) {
      best = t;
      bestCount = count;
    }
  });
  return best === undefined ? undefined : moment.tz(best, tz);
}

/** Computes how far the schedule must move for the requested mode. */
export function computeShift(data: ConferenceData, options: SimulationOptions, now: moment.Moment = moment()): SimulationShift {
  const tz = timezoneOf(data);
  const today = now.clone().tz(tz).format(ISO_DAY);
  const sessions = scheduled(data);
  const days = sortedDays(data);
  const firstBegin = sessions.length > 0 ? beginOf(sessions[0]) : undefined;
  const lastEnd = sessions
    .map(endOf)
    .reduce<string | undefined>((acc, e) => (!acc || (e && moment(e).isAfter(acc)) ? e : acc), undefined);

  const firstDate = days[0]?.date
    ?? (firstBegin ? moment.tz(firstBegin, tz).format(ISO_DAY) : asString(data.event.date?.[0])?.substring(0, 10));
  const lastDate = days[days.length - 1]?.date
    ?? (lastEnd ? moment.tz(lastEnd, tz).format(ISO_DAY) : asString(data.event.date?.[1])?.substring(0, 10));

  switch (options.mode) {
    case "original":
      return { days: 0, seconds: 0 };
    case "past": {
      if (!lastDate) return { days: 0, seconds: 0 };
      const target = shiftDate(today, -(options.daysAgo ?? DEFAULT_DAYS_AGO));
      return { days: daysBetween(lastDate, target), seconds: 0 };
    }
    case "upcoming": {
      if (!firstDate) return { days: 0, seconds: 0 };
      const target = shiftDate(today, options.daysUntil ?? DEFAULT_DAYS_UNTIL);
      return { days: daysBetween(firstDate, target), seconds: 0 };
    }
    case "live": {
      const dayDate = conferenceDayDate(data, options.liveDay ?? 1, tz);
      if (!dayDate) return { days: 0, seconds: 0 };
      const shiftDays = daysBetween(dayDate, today);
      if (options.keepWallClock) return { days: shiftDays, seconds: 0 };

      let anchor: moment.Moment | undefined;
      if (options.liveTime) {
        anchor = moment.tz(`${dayDate} ${options.liveTime}`, `${ISO_DAY} HH:mm`, tz);
        if (!anchor.isValid()) throw new Error(`Invalid liveTime '${options.liveTime}', expected HH:mm`);
      } else {
        anchor = busiestMoment(data, dayDate, tz)
          ?? (firstBegin ? moment.tz(firstBegin, tz).add(30, 'minutes') : undefined);
      }
      if (!anchor) return { days: shiftDays, seconds: 0 };
      const anchorAfterDays = anchor.clone().add(shiftDays, 'days');
      return { days: shiftDays, seconds: Math.round(now.diff(anchorAfterDays) / 1000) };
    }
  }
}

/** Stage locations, ordered as the apps show them. Falls back to every location used by a session. */
function streamableLocations(data: ConferenceData): { id: string, label_en: string }[] {
  const stages = data.locations
    .filter((l: Location) => l.is_stage)
    .sort((a, b) => a.order_index - b.order_index);
  if (stages.length > 0) return stages;
  const seen = new Map<string, { id: string, label_en: string }>();
  data.sessions.forEach(s => { if (s.location && !seen.has(s.location.id)) seen.set(s.location.id, s.location); });
  return Array.from(seen.values());
}

/** Spreads streams over the locations so the first (main) stage always has one. */
export function streamedLocationIds(data: ConferenceData, share = DEFAULT_STREAMED_LOCATION_SHARE): Map<string, TestStream> {
  const result = new Map<string, TestStream>();
  const clamped = Math.min(1, Math.max(0, share));
  let streamIndex = 0;
  streamableLocations(data).forEach((location, i) => {
    // Keep the share exact even though 2/3 * 3 isn't exactly 2 in floating point.
    const epsilon = 1e-9;
    if (Math.ceil((i + 1) * clamped - epsilon) > Math.ceil(i * clamped - epsilon)) {
      result.set(location.id, LIVE_TEST_STREAMS[streamIndex % LIVE_TEST_STREAMS.length]);
      streamIndex += 1;
    }
  });
  return result;
}

function hash(value: string): number {
  let h = 0;
  for (let i = 0; i < value.length; i++) h = (h * 31 + value.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function audioTracksFor(session: Session) {
  const lang = session.lang?.id ?? 'en';
  return { audio_tracks: [{ lang, translation: false }], languages: [lang] };
}

function livestreamFor(session: Session, stream: TestStream): Enclosure {
  return {
    url: stream.url,
    mimetype: HLS_MIMETYPE,
    type: "livestream",
    media: "video",
    title: `${session.location?.label_en ?? 'Stream'} – ${stream.title}`,
    ...audioTracksFor(session),
  };
}

function recordingFor(session: Session): Enclosure {
  const stream = VOD_TEST_STREAMS[hash(session.id) % VOD_TEST_STREAMS.length];
  return {
    url: stream.url,
    mimetype: HLS_MIMETYPE,
    type: "recording",
    media: "video",
    title: `${session.title} – ${stream.title}`,
    ...audioTracksFor(session),
  };
}

function isRecordable(session: Session): boolean {
  return !!session.location && !!session.begin && !!session.end && !session.cancelled && session.will_be_recorded !== false;
}

/**
 * Builds the simulated data. Pass `shift` to keep a previously computed shift
 * (so a running conference keeps progressing instead of jumping back).
 */
export function simulateConference(
  data: ConferenceData,
  options: SimulationOptions,
  now: moment.Moment = moment(),
  shift: SimulationShift = computeShift(data, options, now),
): SimulationResult {
  const tz = timezoneOf(data);

  if (options.mode === "original") {
    return { data, shift, summary: summarize(data, options, now, shift, tz, []) };
  }

  const dayById = new Map<string, Day>();
  const days = data.days.map(day => {
    const date = shiftDate(day.date, shift.days);
    const shifted: Day = { ...day, date, id: day.id === day.date ? date : day.id };
    dayById.set(day.id, shifted);
    return shifted;
  });

  const streams = streamedLocationIds(data, options.streamedLocationShare);
  const recordingDelay = options.recordingDelayMinutes ?? DEFAULT_RECORDING_DELAY_MINUTES;

  const sessions = data.sessions.map(original => {
    const session: Session = { ...original };
    const begin = beginOf(original);
    const end = endOf(original);
    if (begin) session.begin = shiftInstant(begin, shift, tz) as unknown as moment.Moment;
    if (end) session.end = shiftInstant(end, shift, tz) as unknown as moment.Moment;
    if (original.day) session.day = dayById.get(original.day.id) ?? { ...original.day, date: shiftDate(original.day.date, shift.days) };

    const enclosures = (original.enclosures ?? []).filter(e => e.type !== 'livestream' && e.type !== 'recording');
    const stream = session.location ? streams.get(session.location.id) : undefined;
    const wantsStream = options.mode !== 'past' && !!stream && !session.cancelled;
    if (wantsStream && stream) enclosures.push(livestreamFor(session, stream));

    let wantsRecording = false;
    if (isRecordable(session)) {
      if (options.mode === 'past') wantsRecording = true;
      if (options.mode === 'live' && recordingDelay >= 0) {
        wantsRecording = moment(asString(session.end)).add(recordingDelay, 'minutes').isSameOrBefore(now);
      }
    }
    if (wantsRecording) enclosures.push(recordingFor(session));

    session.enclosures = enclosures;
    return session;
  });

  const event = { ...data.event };
  if (Array.isArray(data.event.date)) {
    event.date = data.event.date.map(d => {
      const value = asString(d);
      if (!value) return d;
      return (value.length === 10 ? shiftDate(value, shift.days) : shiftInstant(value, shift, tz)) as unknown as moment.Moment;
    }) as [moment.Moment, moment.Moment];
  }

  const result: ConferenceData = { ...data, event, days, sessions };
  return { data: result, shift, summary: summarize(result, options, now, shift, tz, options.mode === 'past' ? [] : Array.from(streams.keys())) };
}

function summarize(
  data: ConferenceData,
  options: SimulationOptions,
  now: moment.Moment,
  shift: SimulationShift,
  tz: string,
  streamedIds: string[],
): SimulationSummary {
  const sessions = scheduled(data);
  const running = sessions.filter(s => !s.cancelled && moment(beginOf(s)).isSameOrBefore(now) && moment(endOf(s)).isAfter(now));
  const hasEnclosure = (s: Session, type: Enclosure['type']) => (s.enclosures ?? []).some(e => e.type === type);
  const labels = new Map(data.locations.map(l => [l.id, l.label_en] as [string, string]));
  return {
    mode: options.mode,
    now: now.clone().tz(tz).format(),
    timezone: tz,
    shift,
    firstBegin: sessions.length > 0 ? moment.tz(beginOf(sessions[0]), tz).format() : undefined,
    lastEnd: sessions.length > 0
      ? moment.tz(Math.max(...sessions.map(s => moment(endOf(s)).valueOf())), tz).format()
      : undefined,
    sessions: data.sessions.length,
    runningNow: running.length,
    runningWithStream: running.filter(s => hasEnclosure(s, 'livestream')).length,
    withLivestream: data.sessions.filter(s => hasEnclosure(s, 'livestream')).length,
    withRecording: data.sessions.filter(s => hasEnclosure(s, 'recording')).length,
    streamedLocations: streamedIds.map(id => labels.get(id) ?? id),
  };
}
