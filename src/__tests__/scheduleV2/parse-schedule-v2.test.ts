import * as fs from "fs";
import * as path from "path";
import { applyOmitDayWorkaround, parseScheduleV2 } from "../../dataSources/scheduleV2";
import { localizedString, absoluteUrl, ScheduleV2Data } from "../../dataSources/scheduleV2/converters";
import { ScheduleV2DataSourceFormat } from "../../dataSources/scheduleV2/dataFormat";
import { stateForSession, SessionState } from "../../models/session";
import { addLiveStreamEnclosures, audioStreamsWithFallback, parseVocStreams, VocLiveStreamType } from "../../dataSources/voc-live/voc-live";

const fixture: ScheduleV2Data = JSON.parse(fs.readFileSync(
  path.join(__dirname, "..", "fixtures", "scheduleV2", "schedule.v2.json"), "utf8"));

const config: ScheduleV2DataSourceFormat = {
  format: "scheduleV2",
  eventId: "40c3",
  scheduleURL: "https://fahrplan.events.ccc.de/congress/2026/schedules/schedule.v2.json",
  alternateSessionBase: "https://fahrplan.events.ccc.de/congress/2026/fahrplan/event/",
  mainConferenceAssemblySlug: "ccc",
  defaultTrack: { id: "congress", event: "40c3", label_en: "Congress", color: [117, 180, 75, 1], type: "track" },
};

const OPENING = "67fc59ed-a487-5e7c-97bf-1a508a460e10";
const TALK = "9aa88220-831d-57ed-bac7-7e186adae291";
const LOCATION_EVENT = "ea313428-ca13-434e-b436-b6d7fb4e96c2";
const SPAETI_EVENT = "51d11856-257d-53e3-8e52-da6a6b1d9b7e";
const CANCELED = "7b727f8c-4afc-565b-98de-b28418b3763e";
const DELETED = "b86d2c37-d623-5c84-965c-2ee97e790fed";
const ACCESS_ROOM = "1f2ddfbc-7e8c-5af7-b018-ccdac5b7f5c2";

const parse = (c: ScheduleV2DataSourceFormat = config) => parseScheduleV2(JSON.parse(JSON.stringify(fixture)), c);

describe("schedule v2", () => {
  afterEach(() => jest.useRealTimers());

  it("skips meta and deleted events", () => {
    const { sessions } = parse();
    expect(sessions.map(s => s.id)).toEqual([OPENING, TALK, LOCATION_EVENT, SPAETI_EVENT, CANCELED]);
    expect(sessions.find(s => s.id === DELETED)).toBeUndefined();
  });

  it("parses a session", () => {
    const session = parse().sessions.find(s => s.id === OPENING)!;
    expect(session.title).toBe("40C3: Opening Ceremony");
    expect(session.url).toBe("https://events.ccc.de/congress/2026/hub/event/40c3-opening-ceremony/");
    expect(session.begin?.toISOString()).toBe("2026-12-27T10:00:00.000Z");
    expect(session.end?.toISOString()).toBe("2026-12-27T10:30:00.000Z");
    expect(session.lang.id).toBe("de");
    expect(session.abstract).toBe("Model Citizens, Platz nehmen!");
    expect(session.description).toContain("vier Tage voller Ideen");
    expect(session.location).toEqual({ id: ACCESS_ROOM, label_en: "access", label_de: "access" });
    expect(session.track).toMatchObject({ id: "chaos-community-creations", label_en: "Chaos Community Creations" });
    expect(session.speakers.map(s => s.name)).toEqual(["tomate", "LJ"]);
    expect(session.will_be_recorded).toBe(true);
    expect(session.subconference).toBeUndefined();
    expect(session.cancelled).toBeUndefined();
    const alternateUrl = "https://fahrplan.events.ccc.de/congress/2026/fahrplan/event/40c3-opening-ceremony";
    expect(session.links.filter(l => l.type === "session-alternate")).toEqual(
      [alternateUrl, `${alternateUrl}/`].map(url => ({
        url,
        type: "session-alternate",
        title: session.title,
        service: "web",
      }))
    );
  });

  it("parses tracks with light and dark colors", () => {
    const { tracks } = parse();
    expect(tracks.length).toBe(7);
    expect(tracks.find(t => t.id === "hardware")).toMatchObject({ label_en: "Hardware", color: [200, 146, 214, 1], darkColor: [200, 146, 214, 1] });
  });

  it("parses rooms, stream ids and subconferences", () => {
    const { locations, locationIdToStreamId, subconferences } = parse();
    expect(locations.map(l => l.label_en)).toEqual(["access", "distribute", "fork", "inspect", "modify", "Späti x Komona"]);
    expect(locations.map(l => l.is_stage)).toEqual([true, true, true, true, true, true]);
    expect(locations.map(l => l.order_index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(locationIdToStreamId[ACCESS_ROOM]).toBe("access");
    expect(subconferences).toEqual([{ type: "subconference", id: "spaetverkauf", label: "Spätverkauf", event: "40c3" }]);

    const spaeti = parse().sessions.find(s => s.id === SPAETI_EVENT)!;
    expect(spaeti.subconference?.id).toBe("spaetverkauf");
    expect(spaeti.will_be_recorded).toBe(false);
  });

  it("turns a free-text location instead of a room into a location note", () => {
    const session = parse().sessions.find(s => s.id === LOCATION_EVENT)!;
    expect(session.location).toBeUndefined();
    expect(session.location_note).toBe("t.b.d.");
    expect(stateForSession(session)).toBe(SessionState.SCHEDULED);
    expect(session.lang.id).toBe("de");
    expect(session.will_be_recorded).toBeUndefined();
    expect(session.links.map(l => l.url)).toContain("https://events.ccc.de/congress/2026/hub/de/assembly/vegan_chaos/");
    expect(session.links.find(l => l.url === "https://chaos.social/@vegan")).toBeTruthy();
  });

  describe("DO_NOT_RECORD flag", () => {
    const willBeRecorded = (id: string, flags: string[] | null | undefined, c: ScheduleV2DataSourceFormat = config) => {
      const data: ScheduleV2Data = JSON.parse(JSON.stringify(fixture));
      data.schedule.events.find(e => e.guid === id)!.flags = flags;
      return parseScheduleV2(data, c).sessions.find(s => s.id === id)!.will_be_recorded;
    };

    it("overrides a room that is recorded by default", () => {
      expect(willBeRecorded(OPENING, ["DO_NOT_RECORD"])).toBe(false);
      expect(willBeRecorded(OPENING, ["DO_NOT_STREAM", "DO_NOT_RECORD"])).toBe(false);
    });

    it("only affects the flagged event", () => {
      const data: ScheduleV2Data = JSON.parse(JSON.stringify(fixture));
      data.schedule.events.find(e => e.guid === OPENING)!.flags = ["DO_NOT_RECORD"];
      const others = (d: ScheduleV2Data) => parseScheduleV2(d, config).sessions
        .filter(s => s.id !== OPENING).map(s => [s.id, s.will_be_recorded]);
      expect(others(data)).toEqual(others(fixture));
    });

    it("overrides recordedLocationIds", () => {
      const data: ScheduleV2Data = JSON.parse(JSON.stringify(fixture));
      delete data.schedule.conference.rooms!.find(r => r.guid === ACCESS_ROOM)!.features;
      const c = { ...config, voc: { slug: "40c3", recordedLocationIds: [ACCESS_ROOM] } };
      const opening = () => parseScheduleV2(data, c).sessions.find(s => s.id === OPENING)!;
      expect(opening().will_be_recorded).toBe(true);
      data.schedule.events.find(e => e.guid === OPENING)!.flags = ["DO_NOT_RECORD"];
      expect(opening().will_be_recorded).toBe(false);
    });

    it("marks events without a room as not recorded", () => {
      expect(willBeRecorded(LOCATION_EVENT, ["DO_NOT_RECORD"])).toBe(false);
    });

    it("falls back to the room if the flag is missing", () => {
      for (const flags of [undefined, null, [], ["SOME_OTHER_FLAG"]]) {
        expect(willBeRecorded(OPENING, flags)).toBe(true);
        expect(willBeRecorded(SPAETI_EVENT, flags)).toBe(false);
        expect(willBeRecorded(LOCATION_EVENT, flags)).toBeUndefined();
      }
    });
  });

  it("has no location note for room-only events", () => {
    const session = parse().sessions.find(s => s.id === OPENING)!;
    expect(session.location_note).toBeNull();
  });

  it("keeps the room and adds the location note if an event has both", () => {
    const data: ScheduleV2Data = JSON.parse(JSON.stringify(fixture));
    const event = data.schedule.events.find(e => e.guid === OPENING)!;
    event.location = { name: "  By the elevator to the big room " };
    const session = parseScheduleV2(data, config).sessions.find(s => s.id === OPENING)!;
    expect(session.location).toEqual({ id: ACCESS_ROOM, label_en: "access", label_de: "access" });
    expect(session.location_note).toBe("By the elevator to the big room");
  });

  it("omits the day of sessions without location only if the workaround is enabled", () => {
    const day = { id: "2026-12-27", type: "day" as const, event: "40c3", label_en: "Day 1", label_de: "Tag 1", date: "2026-12-27" };
    const sessions = parse().sessions.map(s => ({ ...s, day }));

    expect(applyOmitDayWorkaround(sessions, config)).toBe(sessions);

    const result = applyOmitDayWorkaround(sessions, { ...config, omitDayForSessionsWithoutLocation: true });
    const locationEvent = result.find(s => s.id === LOCATION_EVENT)!;
    expect(locationEvent).not.toHaveProperty("day");
    expect(result.find(s => s.id === OPENING)!.day).toEqual(day);
    // input is left untouched
    expect(sessions.find(s => s.id === LOCATION_EVENT)!.day).toEqual(day);
  });

  it("marks canceled sessions and only adds feedback after the session", () => {
    jest.useFakeTimers(); jest.setSystemTime(new Date("2026-12-27T12:00:00+01:00"));
    let session = parse().sessions.find(s => s.id === CANCELED)!;
    expect(session.cancelled).toBe(true);
    expect(session.links.find(l => l.type === "feedback-link")).toBeUndefined();

    jest.useFakeTimers(); jest.setSystemTime(new Date("2026-12-28T12:00:00+01:00"));
    session = parse().sessions.find(s => s.id === CANCELED)!;
    expect(session.links.find(l => l.type === "feedback-link")?.url).toContain("/feedback/");
  });

  it("parses speakers from persons", () => {
    const { speakers } = parse();
    // persons of the deleted event are not imported
    expect(speakers.find(s => s.id === "860e9a4d-bdb2-5a78-adb7-95a580dee39c")).toBeUndefined();
    const tomate = speakers.find(s => s.id === "79c9a1f8-a33a-5629-8635-d85f5d7102ae")!;
    expect(tomate.name).toBe("tomate");
    expect(tomate.photo).toMatch(/^https:\/\/cfp\.cccv\.de\/media\/avatars\//);
    expect(tomate.url).toBe("https://events.ccc.de/congress/2026/hub/profile/79c9a1f8-a33a-5629-8635-d85f5d7102ae/");
    expect(tomate.biography).toContain("Ich bin unbeaufsichtigt");
    expect(tomate.sessions).toEqual([{ id: OPENING, title: "40C3: Opening Ceremony" }]);
  });

  it("filters by endTimestamp", () => {
    const { sessions, speakers } = parse({ ...config, endTimestamp: "2026-12-27T12:30:00+01:00" });
    expect(sessions.map(s => s.id)).toEqual([OPENING, TALK]);
    expect(speakers.every(s => s.sessions.every(m => [OPENING, TALK].includes(m.id)))).toBe(true);
  });

  it("drops links matching ignoredLinks", () => {
    const data: ScheduleV2Data = JSON.parse(JSON.stringify(fixture));
    const event = data.schedule.events.find(e => e.guid === OPENING)!;
    event.links = [
      ...(event.links ?? []),
      { type: "INTERPRETATION", url: "https://audio.c3lingo.org/#Saal_1_1_DE_EN", title: "Interpretation (en, audio)", languages: ["en"] },
      { type: "INTERPRETATION", url: "https://streaming.media.ccc.de/40c3/access#l=eng&c=1", title: "Interpretation (en, video)", languages: ["en"] },
      { type: "WEB", url: "https://notc3lingo.org/", title: "Not c3lingo" },
    ];
    const person = data.schedule.persons!.find(p => p.guid === "79c9a1f8-a33a-5629-8635-d85f5d7102ae")!;
    person.links = [{ type: "WEB", url: "https://c3lingo.org/", title: "c3lingo" }, { type: "WEB", url: "https://example.org/", title: "Example" }];

    const urls = (c: ScheduleV2DataSourceFormat) => {
      const parsed = parseScheduleV2(JSON.parse(JSON.stringify(data)), c);
      return {
        session: parsed.sessions.find(s => s.id === OPENING)!.links.map(l => l.url),
        speaker: parsed.speakers.find(s => s.id === person.guid)!.links.map(l => l.url),
      };
    };

    // nothing is dropped without config
    expect(urls(config).session).toEqual(expect.arrayContaining(["https://audio.c3lingo.org/#Saal_1_1_DE_EN", "https://notc3lingo.org/"]));

    const byHost = urls({ ...config, ignoredLinks: { hosts: ["c3lingo.org"] } });
    expect(byHost.session).not.toContain("https://audio.c3lingo.org/#Saal_1_1_DE_EN");
    expect(byHost.session).toEqual(expect.arrayContaining(["https://streaming.media.ccc.de/40c3/access#l=eng&c=1", "https://notc3lingo.org/"]));
    expect(byHost.speaker).toEqual(["https://example.org/"]);

    const byType = urls({ ...config, ignoredLinks: { types: ["INTERPRETATION"] } });
    expect(byType.session.filter(u => u.includes("Saal_1") || u.includes("#l=eng"))).toEqual([]);
    expect(byType.session).toContain("https://notc3lingo.org/");
  });

  it("adds c3nav links", () => {
    const { sessions } = parse({
      ...config,
      c3nav: { baseUrl: "https://40c3.c3nav.de/l/", locationIdToNavSlug: { [ACCESS_ROOM]: "hall-a4" } },
    });
    const session = sessions.find(s => s.id === OPENING)!;
    expect(session.links[0]).toEqual({ url: "https://40c3.c3nav.de/l/hall-a4/", type: "session-link", title: "C3Nav: access", service: "web" });
  });

  it("matches VOC live streams via the room stream id", () => {
    const { sessions, locationIdToStreamId } = parse();
    const vocJson = [{
      slug: "40c3",
      groups: [{
        rooms: [{
          slug: "access",
          schedulename: "Hall A4", // does not match the room name
          thumb: "https://example.test/thumb.jpg",
          streams: [{ type: "video", isTranslated: false, videoSize: [1920, 1080], display: "access FullHD", urls: { hls: { url: "https://example.test/access.m3u8" } } }],
        }],
      }],
    }];
    const streams = parseVocStreams(vocJson, "40c3");
    expect(addLiveStreamEnclosures(parse().sessions, streams).find(s => s.id === OPENING)!.enclosures).toEqual([]);

    const result = addLiveStreamEnclosures(sessions, streams, locationIdToStreamId);
    const enclosures = result.find(s => s.id === OPENING)!.enclosures;
    expect(enclosures).toHaveLength(1);
    expect(enclosures[0]).toMatchObject({ type: "livestream", url: "https://example.test/access.m3u8", media: "video" });
    expect(result.find(s => s.id === SPAETI_EVENT)!.enclosures).toEqual([]);
  });
});

describe("schedule v2 helpers", () => {
  it("picks localized strings", () => {
    expect(localizedString(null, ["en"])).toBeUndefined();
    expect(localizedString("plain", ["en"])).toBe("plain");
    expect(localizedString({ de: "Hallo", en: "Hello" }, ["en", "de"])).toBe("Hello");
    expect(localizedString({ de: "Hallo" }, ["en", "fr"])).toBe("Hallo");
    expect(localizedString({ de: "Hallo", en: "Hello" }, [undefined, "de"])).toBe("Hallo");
  });

  it("resolves relative urls", () => {
    expect(absoluteUrl("/foo/", "https://events.ccc.de/congress/2026/hub/")).toBe("https://events.ccc.de/foo/");
    expect(absoluteUrl("https://a.test/x", "https://events.ccc.de/")).toBe("https://a.test/x");
    expect(absoluteUrl("/foo/", undefined)).toBe("/foo/");
  });
});

describe("VOC live audio streams", () => {
  const stream = (type: string, isTranslated: boolean, urls: Record<string, { url: string }>) => ({ type, isTranslated, display: `${type} ${isTranslated}`, urls });
  const vocJson = [{
    slug: "40c3",
    groups: [{ rooms: [{
      slug: "access", schedulename: "access", thumb: "",
      streams: [
        stream("audio", false, { hls: { url: "https://example.test/native.m3u8" }, mp3: { url: "https://example.test/native.mp3" } }),
        stream("audio", true, { hls: { url: "https://example.test/translated.m3u8" } }),
      ],
    }] }],
  }];

  it("prefers mp3 audio and falls back to HLS audio", () => {
    const streams = audioStreamsWithFallback(vocJson, "40c3", VocLiveStreamType.mp3);
    expect(streams.map(s => [s.streamUrl, s.mimetype, s.media])).toEqual([
      ["https://example.test/native.mp3", "audio/mpeg", "audio"],
      ["https://example.test/translated.m3u8", "application/x-mpegurl", "audio"],
    ]);
  });
});
