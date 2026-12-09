import { addRecordingEnclosure, VocRecording } from "../../dataSources/voc-vod/voc-vod";
import { Session } from "../../models";

const session = (lang: string): Session => ({
  id: "s", type: "session", event: "e", title: "Talk", abstract: "", description: "", url: "https://example.test/s",
  track: { id: "t", label_en: "t" }, lang: { id: lang, label_en: lang }, speakers: [], enclosures: [], links: [],
});

const rec = (language: string, folder: VocRecording["folder"], high_quality: boolean, mime_type = "video/mp4"): VocRecording =>
  ({ language, folder, high_quality, mime_type, recording_url: `https://cdn.test/${folder}/${language}.mp4` });

const video = (recordings: VocRecording[]) => ({ guid: "s", poster_url: "https://cdn.test/poster.jpg", link: "", recordings });

describe("VOC VOD recording selection", () => {
  it("prefers HD recordings in the session language", () => {
    const result = addRecordingEnclosure(video([rec("eng", "h264-sd", false), rec("deu", "h264-hd", true), rec("eng", "h264-hd", true)]), session("en"));
    expect(result.enclosures.map(e => e.url)).toEqual(["https://cdn.test/h264-hd/eng.mp4"]);
  });

  it("uses multi-language recordings containing the session language", () => {
    const result = addRecordingEnclosure(video([rec("eng-deu", "h264-hd", true)]), session("de"));
    expect(result.enclosures.map(e => e.url)).toEqual(["https://cdn.test/h264-hd/eng-deu.mp4"]);
  });

  it("falls back to any mp4 if the language does not match", () => {
    const result = addRecordingEnclosure(video([rec("eng", "webm-hd" as VocRecording["folder"], true, "video/webm"), rec("eng", "h264-hd", true)]), session("de"));
    expect(result.enclosures).toEqual([{ url: "https://cdn.test/h264-hd/eng.mp4", mimetype: "video/mp4", type: "recording", title: "Talk", thumbnail: "https://cdn.test/poster.jpg" }]);
  });
});
