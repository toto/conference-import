import axios from "axios";
import { readFileSync } from "fs";
import { Server } from "http";
import { AddressInfo } from "net";
import { ConferenceData } from "../../importer/importer";
import { buildApp } from "../../server";
import { EventDataStore } from "../../server/eventDataStore";
import { ResponseFilters } from "../../server/responseFilters";

const config = JSON.parse(readFileSync("server-config/response-filters.json", "utf8"));
const APP = "Congress/1.11.2 (iOS)";
const DATA_DATE = new Date("2026-12-01T10:00:00.500Z");
const RULES_DATE = new Date("2026-12-02T10:00:00.500Z");

const data = {
  event: { id: "test", type: "event", label: "Test", title: "Test" },
  sessions: [], speakers: [], days: [], tracks: [], subconferences: [],
  locations: [{ id: "hall", type: "location", event: "test", label_en: "Hall" }],
  maps: [
    { id: "nav", type: "map", c3nav: { base_url: "https://nav.test/", positioning: { ibeacon_uuids: ["u"] } } },
    { id: "pdf", type: "map", floor: 0 },
  ],
  pois: [{ id: "p", type: "poi", beacons: [{ uuid: "a", major: 1 }, { uuid: "b", major: 2 }] }],
} as unknown as ConferenceData;

describe("ResponseFilters", () => {
  const rule = { name: "r", resources: ["maps"], omit: ["a"] };

  it("omits through arrays and sets values without touching the input", () => {
    const filters = new ResponseFilters({ rules: [
      { name: "r", resources: ["pois"], omit: ["beacons.uuid"], set: { hidden: false, "missing.x": 1 } },
    ] });
    const poi = { beacons: [{ uuid: "a", major: 1 }] };
    expect(filters.apply(poi, "pois", "test")).toEqual({ beacons: [{ major: 1 }], hidden: false });
    expect(poi).toEqual({ beacons: [{ uuid: "a", major: 1 }] });
    expect(filters.varies("pois", "test")).toBe(false);
  });

  it("combines onlyUserAgent, exceptUserAgent and events", () => {
    const filters = new ResponseFilters({ rules: [
      { ...rule, events: ["test"], onlyUserAgent: "^app/", exceptUserAgent: "^app/2" },
    ] });
    expect(filters.apply({ a: 1 }, "maps", "test", "App/1")).toEqual({});
    expect(filters.apply({ a: 1 }, "maps", "test", "App/2")).toEqual({ a: 1 });
    expect(filters.apply({ a: 1 }, "maps", "test")).toEqual({ a: 1 });
    expect(filters.apply({ a: 1 }, "maps", "other", "App/1")).toEqual({ a: 1 });
    expect(filters.varies("maps", "other")).toBe(false);
  });

  it.each([
    [{ ...rule, name: undefined }, /name is required/],
    [{ ...rule, unlessUserAgent: "x" }, /unknown keys unlessUserAgent/],
    [{ ...rule, resources: ["map"] }, /unknown resource 'map'/],
    [{ ...rule, onlyUserAgent: "(" }, /onlyUserAgent/],
    [{ ...rule, omit: undefined }, /needs omit or set/],
  ])("rejects invalid rule %#", (bad, message) => {
    const filters = new ResponseFilters({ rules: [rule] });
    expect(() => filters.update({ rules: [bad] })).toThrow(message);
    expect(filters.apply({ a: 1 }, "maps", "test")).toEqual({});
  });
});

describe("server with the deployed filters", () => {
  let server: Server;
  let base: string;

  beforeAll(done => {
    const stores = new Map([["test", new EventDataStore(data, undefined, DATA_DATE)]]);
    server = buildApp(stores, new ResponseFilters(config, RULES_DATE)).listen(0, "127.0.0.1", () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });
  afterAll(done => { server.close(done); });

  const get = (path: string, userAgent: string, headers = {}) =>
    axios.get(base + path, { headers: { "User-Agent": userAgent, ...headers }, validateStatus: () => true });

  it("hides beacon positioning from everyone but the app", async () => {
    for (const path of ["/test/maps", "/test/maps/nav"]) {
      const other = await get(path, "curl/8");
      const app = await get(path, APP);
      expect(other.data.data[0].c3nav).toEqual({ base_url: "https://nav.test/" });
      expect(app.data.data[0].c3nav.positioning.ibeacon_uuids).toEqual(["u"]);
      expect(other.headers.vary).toBe("User-Agent");
      expect(app.headers.vary).toBe("User-Agent");
    }
  });

  const supported = [
    "Congress/1.11.2 (iOS)", "Congress/1.11.2 (Mac Catalyst)", "Congress/1.11.2 (visionOS)",
    "Congress/1.11.10 (iOS)", "Congress/1.11.20 (iOS)", "Congress/1.12 (iOS)", "Congress/1.12.0 (iOS)",
    "Congress/1.20.1 (iOS)", "Congress/1.100.0 (iOS)", "Congress/2.0 (iOS)", "Congress/10.0 (iOS)",
  ];
  const unsupported = [
    "Congress/1.11.1 (iOS)", "Congress/1.11.1 (Mac Catalyst)", "Congress/1.11.0 (iOS)", "Congress/1.11 (iOS)",
    "Congress/1.10.9 (iOS)", "Congress/1.2.5 (iOS)", "Congress/1.9 (iOS)", "Congress/1.1.12 (iOS)",
    "generic", "NotCongress/2.0 (iOS)",
  ];

  // Mirrors the nginx map: the API must treat the class like the real User-Agent.
  const nginx = readFileSync("server-config/nginx-cache.example.conf", "utf8");
  const [, nginxRegex, nginxClass] = /"~\*(.+)"\s+"(.+)";/.exec(nginx) as RegExpExecArray;
  const viaNginx = (ua: string) => new RegExp(nginxRegex, "i").test(ua) ? nginxClass : "generic";

  it.each([
    ...supported.map(ua => [ua, true] as const),
    ...unsupported.map(ua => [ua, false] as const),
  ])("%s gets beacon positioning: %s", async (ua, expected) => {
    for (const sent of [ua, viaNginx(ua)]) {
      const map = (await get("/test/maps/nav", sent)).data.data[0];
      expect(map.c3nav.positioning !== undefined).toBe(expected);
    }
  });

  it("uses the same regex in nginx and the filters", () => {
    expect(nginxRegex).toBe(config.rules[0].exceptUserAgent);
  });

  it("leaves other resources unvaried", async () => {
    const res = await get("/test/locations", "curl/8");
    expect(res.headers.vary).toBeUndefined();
    expect(res.data.data[0].label_en).toBe("Hall");
  });

  it("reports the rule change as the update time", async () => {
    const res = await get("/test/maps", "curl/8");
    expect(res.data.updatedAt).toBe(RULES_DATE.toISOString());
    expect(res.data.data[0].updatedAt).toBe(RULES_DATE.toISOString());
    expect(res.headers["last-modified"]).toBe(RULES_DATE.toUTCString());
    const stale = await get("/test/maps", "curl/8", { "If-Modified-Since": DATA_DATE.toUTCString() });
    expect(stale.status).toBe(200);
    const fresh = await get("/test/maps", "curl/8", { "If-Modified-Since": RULES_DATE.toUTCString() });
    expect(fresh.status).toBe(304);
    expect(fresh.headers.vary).toBe("User-Agent");
  });

  it("does not answer 304 for another variant's ETag", async () => {
    const other = await get("/test/maps", "curl/8");
    const conditional = {
      "If-None-Match": other.headers.etag,
      "If-Modified-Since": other.headers["last-modified"],
    };
    expect((await get("/test/maps", "curl/8", conditional)).status).toBe(304);
    expect((await get("/test/maps", APP, conditional)).status).toBe(200);
  });
});
