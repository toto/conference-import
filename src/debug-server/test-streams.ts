/**
 * Public HLS test streams used by the debug server. None of them belong to
 * this project; replace them here if one goes away.
 */
export interface TestStream {
  title: string
  url: string
}

/** Live (sliding-window, no EXT-X-ENDLIST) HLS streams for running sessions. */
export const LIVE_TEST_STREAMS: TestStream[] = [
  { title: "Unified Streaming live demo", url: "https://demo.unified-streaming.com/k8s/live/stable/live.isml/.m3u8" },
  { title: "Unified Streaming live demo (SCTE-35)", url: "https://demo.unified-streaming.com/k8s/live/stable/scte35.isml/.m3u8" },
];

/** Video-on-demand HLS streams used as recordings of past sessions. */
export const VOD_TEST_STREAMS: TestStream[] = [
  { title: "Big Buck Bunny (Mux)", url: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8" },
  { title: "Apple bipbop advanced (fMP4)", url: "https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8" },
  { title: "Tears of Steel (Unified Streaming)", url: "https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/.m3u8" },
  { title: "Tears of Steel with subtitles (Mux)", url: "https://test-streams.mux.dev/tos_ismc/main.m3u8" },
];

export const HLS_MIMETYPE = "application/x-mpegurl";
