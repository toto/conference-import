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

  if (source.voc?.slug) {
    const vocStreams = await loadVocLiveStreams(source.voc.slug, VocLiveMediaType.video, VocLiveStreamType.hls, source.voc.liveStreamApiUrl);
    console.debug(`ScheduleV2: Loaded ${vocStreams.length} live streams from VOC for VOC '${source.voc.slug}'`);
    result.sessions = addLiveStreamEnclosures(result.sessions, vocStreams, parsed.locationIdToStreamId);

    // Hub based schedules use the same GUIDs as media.ccc.de
    result.sessions = await addRecordingEnclosues(source.voc.slug, result.sessions, true);
    if (source.voc.useReliveRecordings === true) {
      result.sessions = await addReliveEnclosures(source.voc.slug, result.sessions);
    }
  }

  console.log(`ScheduleV2: ${result.sessions.length} sessions, ${result.speakers.length} speakers from ${source.scheduleURL}`);
  return result;
}
