import * as axios from "axios";
import moment = require("moment-timezone");
import { SourceData } from "../../importer/sourceData";
import * as ConferenceModel from "../../models";
import { DataSourceFormat } from "../dataSource";
import { ScheduleV2DataSourceFormat, isScheduleV2DataSourceFormat } from "./dataFormat";
import { ScheduleV2Data, locationIdToStreamIdFromJson, locationsFromJson, sessionsFromJson, speakersFromJson, subconferencesFromJson, tracksFromJson } from "./converters";
import { loadVocLiveStreams, addLiveStreamEnclosures, VocLiveMediaType, VocLiveStreamType } from "../voc-live";
import { addRecordingEnclosues, addReliveEnclosures } from "../voc-vod";

export async function sourceData(event: ConferenceModel.Event, days: ConferenceModel.Day[], subconferences: ConferenceModel.Subconference[], sources: DataSourceFormat[]): Promise<SourceData[]> {
  const scheduleV2Sources = sources.filter(isScheduleV2DataSourceFormat);
  return Promise.all(scheduleV2Sources.map(source => singleSourceData(event, days, subconferences, source)));
}

export interface ParsedScheduleV2 {
  sessions: ConferenceModel.Session[]
  tracks: ConferenceModel.Track[]
  locations: ConferenceModel.Location[]
  speakers: ConferenceModel.Speaker[]
  subconferences: ConferenceModel.Subconference[]
  /** location id -> VOC stream id */
  locationIdToStreamId: Record<string, string>
}

/** Converts schedule v2 JSON into re-data models (without any VOC data) */
export function parseScheduleV2(data: ScheduleV2Data, config: ScheduleV2DataSourceFormat): ParsedScheduleV2 {
  const locations = locationsFromJson(data, config);
  const tracks = tracksFromJson(data, config);
  let sessions = sessionsFromJson(data, locations, tracks, config);
  if (config.endTimestamp) {
    const isoEnd = moment(config.endTimestamp);
    sessions = sessions.filter(s => !s.end || moment(s.end).isSameOrBefore(isoEnd));
  }
  const sessionIds = new Set(sessions.map(s => s.id));
  const speakers = speakersFromJson(data, config)
    .map(speaker => ({ ...speaker, sessions: speaker.sessions.filter(s => sessionIds.has(s.id)) }))
    .filter(speaker => speaker.sessions.length > 0);
  const subconferences = subconferencesFromJson(data, config);
  const locationIdToStreamId = locationIdToStreamIdFromJson(data);
  return { sessions, tracks, locations, speakers, subconferences, locationIdToStreamId };
}

async function singleSourceData(event: ConferenceModel.Event, days: ConferenceModel.Day[], subconferences: ConferenceModel.Subconference[], source: ScheduleV2DataSourceFormat): Promise<SourceData> {
  const result: SourceData = {
    speakers: [],
    sessions: [],
    days,
    event,
    subconferences,
    maps: source.maps ?? [],
    pois: [],
  };

  let parsed: ParsedScheduleV2;
  try {
    console.debug(`ScheduleV2: Loading schedule from ${source.scheduleURL}`);
    const response = await axios.default.get<ScheduleV2Data>(source.scheduleURL);
    parsed = parseScheduleV2(response.data, source);
  } catch (error) {
    console.error(`ScheduleV2: Could not load data: ${error}`);
    throw new Error(`ScheduleV2: Could not load data due to source error. Refusing to import empty data.`);
  }

  result.sessions = parsed.sessions;
  result.speakers = parsed.speakers;
  result.tracks = parsed.tracks;
  result.locations = parsed.locations;

  // dedupe subconferences
  const subconferencesMap: Map<string, ConferenceModel.Subconference> = new Map();
  subconferences.forEach(s => subconferencesMap.set(s.id, s));
  parsed.subconferences.forEach(s => subconferencesMap.set(s.id, s));
  result.subconferences = Array.from(subconferencesMap.values());

  result.sessions = await addVocData(result.sessions, source, parsed.locationIdToStreamId);

  console.log(`ScheduleV2: ${result.sessions.length} sessions, ${result.speakers.length} speakers from ${source.scheduleURL}`);
  return result;
}

/**
 * Client workaround (`omitDayForSessionsWithoutLocation`): sessions without a location
 * get no `day`, as if none was found. Run after days were assigned.
 */
export function applyOmitDayWorkaround(sessions: ConferenceModel.Session[], source: ScheduleV2DataSourceFormat): ConferenceModel.Session[] {
  if (source.omitDayForSessionsWithoutLocation !== true) return sessions;
  return sessions.map(session => {
    if (session.location) return session;
    const withoutDay = { ...session };
    delete withoutDay.day;
    return withoutDay;
  });
}

/**
 * Adds VOC live streams, media.ccc.de recordings and (optionally) ReLive recordings.
 * Each step is optional: if VOC has no data for the conference yet (e.g. before the event
 * media.ccc.de answers 404) the sessions are imported without it instead of failing the import.
 */
export async function addVocData(sessions: ConferenceModel.Session[], source: ScheduleV2DataSourceFormat, locationIdToStreamId: Record<string, string>): Promise<ConferenceModel.Session[]> {
  const slug = source.voc?.slug;
  if (!slug) return sessions;
  let result = sessions;

  try {
    const vocStreams = await loadVocLiveStreams(slug, VocLiveMediaType.video, VocLiveStreamType.hls, source.voc?.liveStreamApiUrl);
    console.debug(`ScheduleV2: Loaded ${vocStreams.length} live streams from VOC for '${slug}'`);
    result = addLiveStreamEnclosures(result, vocStreams, locationIdToStreamId);
  } catch (error) {
    console.warn(`ScheduleV2: Could not load VOC live streams for '${slug}': ${error}`);
  }

  try {
    // Hub based schedules use the same GUIDs as media.ccc.de
    result = await addRecordingEnclosues(slug, result, true);
  } catch (error) {
    console.warn(`ScheduleV2: Could not load media.ccc.de recordings for '${slug}': ${error}`);
  }

  if (source.voc?.useReliveRecordings === true) {
    try {
      result = await addReliveEnclosures(slug, result);
    } catch (error) {
      console.warn(`ScheduleV2: Could not load VOC ReLive recordings for '${slug}': ${error}`);
    }
  }

  return result;
}
