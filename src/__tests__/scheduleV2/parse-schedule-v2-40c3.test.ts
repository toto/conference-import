import * as fs from "fs";
import * as path from "path";
import { parseScheduleV2 } from "../../dataSources/scheduleV2";
import { ScheduleV2Data } from "../../dataSources/scheduleV2/converters";
import { ScheduleV2DataSourceFormat } from "../../dataSources/scheduleV2/dataFormat";
import { isoDayForSession } from "../../importer/importer";
import { stateForSession, SessionState } from "../../models/session";

/** Snapshot of the 40C3 schedule v2 export (fahrplan.events.ccc.de, 2026-12-11) */
const fixture: ScheduleV2Data = JSON.parse(fs.readFileSync(
  path.join(__dirname, "..", "fixtures", "scheduleV2", "schedule.v2.40c3.json"), "utf8"));

const config: ScheduleV2DataSourceFormat = {
  format: "scheduleV2",
  eventId: "40c3",
  scheduleURL: "https://fahrplan.events.ccc.de/congress/2026/schedules/schedule.v2.json",
  mainConferenceAssemblySlug: "ccc",
  defaultTrack: { id: "congress", event: "40c3", label_en: "Congress", color: [117, 180, 75, 1], type: "track" },
};

const TBA_EVENT = "bc6a2658-1967-4648-93d2-136d88aab816"; // location: "TBA"
const BALLPIT_EVENT = "545a892a-95d2-4b64-a130-dc4490c91b83"; // location: "Bällebad"
const OFFSITE_EVENT = "0193423b-8aa7-4c7f-b666-cd5281644430"; // location: "Attraktor, Hamburg"
const CANNABIS_EVENT = "d0bd2d0f-5eb8-4b86-9495-c825aad72769"; // room: Cannabis Assembly
const NO_PLACE_EVENT = "5a271964-6773-4899-ae97-a50eef5f4fd9"; // neither room nor location
const CANNABIS_ROOM = "fdd6735a-88c9-4b6e-a202-fdfe641a3fe0";

const parse = () => parseScheduleV2(JSON.parse(JSON.stringify(fixture)), config);
const { sessions, locations } = parse();
const session = (id: string) => sessions.find(s => s.id === id)!;

describe("schedule v2 (40C3 snapshot)", () => {
  it("only creates locations for the conference rooms", () => {
    expect(locations.map(l => l.label_en)).toEqual(
      ["access", "distribute", "fork", "inspect", "modify", "Späti x Komona", "Cannabis Assembly"]);
    expect(locations.map(l => l.id)).toEqual(fixture.schedule.conference.rooms!.map(r => r.guid));
  });

  it("only references conference rooms as session locations", () => {
    const roomIds = new Set(locations.map(l => l.id));
    for (const s of sessions) {
      if (s.location) expect(roomIds.has(s.location.id)).toBe(true);
    }
  });

  it("turns every free-text place into a location note", () => {
    const withNote = sessions.filter(s => s.location_note);
    expect(withNote.length).toBe(49);
    expect(withNote.every(s => s.location === undefined)).toBe(true);
    expect(sessions.filter(s => s.location).length).toBe(229);
  });

  it("keeps placeholder places like TBA as a note", () => {
    expect(session(TBA_EVENT).location).toBeUndefined();
    expect(session(TBA_EVENT).location_note).toBe("TBA");
    expect(session(BALLPIT_EVENT).location_note).toBe("Bällebad");
    expect(session(OFFSITE_EVENT).location_note).toBe("Attraktor, Hamburg");
  });

  it("keeps rooms without a note", () => {
    const cannabis = session(CANNABIS_EVENT);
    expect(cannabis.location).toEqual({ id: CANNABIS_ROOM, label_en: "Cannabis Assembly", label_de: "Cannabis Assembly" });
    expect(cannabis.location_note).toBeNull();
    expect(cannabis.subconference?.id).toBe("cannabis_assembly");
  });

  it("leaves sessions without room or place without location and note", () => {
    expect(session(NO_PLACE_EVENT).location).toBeUndefined();
    expect(session(NO_PLACE_EVENT).location_note).toBeNull();
    expect(stateForSession(session(NO_PLACE_EVENT))).toBe(SessionState.PLANNED);
  });

  it("still assigns a day to sessions that only have a location note", () => {
    const tba = session(TBA_EVENT);
    expect(stateForSession(tba)).toBe(SessionState.SCHEDULED);
    expect(isoDayForSession(tba, "Europe/Berlin", 6)).toBe("2026-12-27");
    expect(isoDayForSession(session(BALLPIT_EVENT), "Europe/Berlin", 6)).toBe("2026-12-28");
  });
});
