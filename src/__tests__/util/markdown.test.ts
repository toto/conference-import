import { repairNestedMarkdownLinks } from "../../dataSources/util";
import { ScheduleV2Data } from "../../dataSources/scheduleV2/converters";
import { ScheduleV2DataSourceFormat } from "../../dataSources/scheduleV2/dataFormat";
import { parseScheduleV2 } from "../../dataSources/scheduleV2";

describe("repairNestedMarkdownLinks", () => {
  it("unwraps links nested in a link target", () => {
    expect(repairNestedMarkdownLinks("[A]([url](https://a.example/x)) and\n[B ]([url](https://b.example/))."))
      .toBe("[A](https://a.example/x) and\n[B ](https://b.example/).");
  });

  it("keeps parentheses that are part of the URL", () => {
    expect(repairNestedMarkdownLinks("[A]([url](https://a.example/Foo_(bar)))")).toBe("[A](https://a.example/Foo_(bar))");
  });

  it("leaves valid markdown untouched", () => {
    const valid = "[A](https://a.example/Foo_(bar)) ([B](https://b.example)) [![img](https://c.example/i.png)](https://c.example)";
    expect(repairNestedMarkdownLinks(valid)).toBe(valid);
  });

  it("is applied to schedule v2 sessions and speakers", () => {
    const broken = "[A]([url](https://a.example))";
    const fixed = "[A](https://a.example)";
    const data: ScheduleV2Data = {
      schedule: {
        version: "1",
        conference: { acronym: "x", title: "X", start: "2026-12-27", end: "2026-12-30", days: [] },
        events: [{
          guid: "e1", type: "TALK", title: "T", url: "https://x.example/t/",
          abstract: broken, description: { en: broken, de: broken },
          participants: [{ guid: "p1", name: "P" }],
        }],
        persons: [{ guid: "p1", name: "P", biography: broken }],
      },
    };
    const config: ScheduleV2DataSourceFormat = {
      format: "scheduleV2", eventId: "x", scheduleURL: "https://x.example", mainConferenceAssemblySlug: "ccc",
      defaultTrack: { id: "t", event: "x", label_en: "T", color: [0, 0, 0, 1], type: "track" },
    };
    const { sessions, speakers } = parseScheduleV2(data, config);
    expect(sessions[0].abstract).toBe(fixed);
    expect(sessions[0].description).toBe(fixed);
    expect(speakers[0].biography).toBe(fixed);
  });
});
