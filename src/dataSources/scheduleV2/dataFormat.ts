import { DataSourceFormat } from "../dataSource";
import * as ConferenceModel from "../../models";

export function isScheduleV2DataSourceFormat(dataSource: DataSourceFormat): dataSource is ScheduleV2DataSourceFormat {
  return dataSource.format === "scheduleV2";
}

/**
 * Config for the C3VOC schedule v2 format
 * (see https://c3voc.de/schedule/schema2.json, e.g. `https://fahrplan.events.ccc.de/congress/2026/schedules/schedule.v2.json`)
 */
export interface ScheduleV2DataSourceFormat extends DataSourceFormat {
  format: "scheduleV2"

  /** re-data event id. e.g. `40c3` */
  eventId: string;

  /** Fallback track if no track is given */
  defaultTrack: ConferenceModel.Track;

  /** URL of the schedule v2 JSON */
  scheduleURL: string;

  /**
   * Preferred language for localized texts (descriptions, room descriptions).
   * Falls back to the session language, then to any available language.
   * Defaults to `en`.
   */
  preferredLanguage?: string;

  /* Base URL for alternate session links.
  E.g. https://fahrplan.events.ccc.de/congress/2026/fahrplan/event/
  The slug of the event will be appended as alternate, once without and once with
  a trailing `/` (works around an app bug). Needs to end in a `/` */
  alternateSessionBase?: string;

  /* VOC Streams and recordings */
  voc?: {
    slug: string;
    /** Alternative live stream api url for VOC live streams
     *  Defaults to `https://streaming.media.ccc.de/streams/v2.json` if not set
     *  E.g. use `https://streaming.test.c3voc.de/streams/v2.json`
     */
    liveStreamApiUrl?: string;
    /** Enable use of voc relive streams if the processing is not yet done */
    useReliveRecordings?: boolean;

    /** will be recorded will be set to `true` for any session where the location is
     *  one of these IDs (unless the room's recording feature or the event's
     *  `DO_NOT_RECORD` flag says otherwise) */
    recordedLocationIds?: string[];
  };

  /** Set a fake enclosure for arbitray session IDs (e.g. for App Review) */
  fakeVideos?: Record<string, ConferenceModel.Enclosure>;

  /** Config for c3nav link integration */
  c3nav?: {
    /** Base Url prefix like `https://37c3.c3nav.de/l/` */
    baseUrl: string;
    /** Set location id to c3nav slug (which is not the room slug) */
    locationIdToNavSlug: Record<string, string>;
  };

  maps?: ConferenceModel.Map[]

  /** Slug of the the assembly not considered a subconference (e.g. "ccc") */
  mainConferenceAssemblySlug?: string;

  /** No events after this time will be included if set. ISO 8601 timestamp. */
  endTimestamp?: string;

  /**
   * Workaround for a client bug: export no `day` for every session without a
   * `location` (e.g. only a `location_note`), even if its day is known.
   * Remove (or set to `false`) once the apps handle these sessions.
   */
  omitDayForSessionsWithoutLocation?: boolean;

  /**
   * Links from the schedule (event `links`/`attachments` and person `links`) to drop
   * on import. A link is dropped if it matches any of the given criteria.
   */
  ignoredLinks?: {
    /** Reference types, e.g. `INTERPRETATION` */
    types?: string[];
    /** Hosts; also matches subdomains, e.g. `c3lingo.org` matches `audio.c3lingo.org` */
    hosts?: string[];
  };
}
