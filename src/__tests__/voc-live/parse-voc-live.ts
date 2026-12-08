import { parseVocStreams, addLiveStreamEnclosures } from './../../dataSources/voc-live/voc-live';
import { sessionsFromJson } from "./../../dataSources/frab/converters";
import * as fs from 'fs';
import * as path from 'path';

describe('Import live VOC data', () => {
  const liveJson = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'voc-live', 'voc-live-camp.json'), 'utf8');
  const campScheduleJson = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'camp19', 'camp-19-schedule.json'), 'utf8');
  const parsedLiveJson = JSON.parse(liveJson);
  const campSchedule = JSON.parse(campScheduleJson);
  it('Should parse live stream', () => {
      const vocStreams = parseVocStreams(parsedLiveJson, 'camp2019');
      expect(vocStreams.length).toEqual(12);
      const [ firstStream ] = vocStreams;
      expect(firstStream.name).toEqual("Curie");
      expect(firstStream.roomSlug).toEqual("tent-1");
      expect(firstStream.translated).toEqual(false);
  });

  it('Should associate voc streams to sessions', () => {
    const vocStreams = parseVocStreams(parsedLiveJson, 'camp2019');
    const sessions = sessionsFromJson(campSchedule, {
      format: "frab",
      eventId: "camp19",
      timezone: 'Europe/Berlin',
      scheduleJson: "https://fahrplan.events.ccc.de/camp/2019/Fahrplan/schedule.json",
      frabBaseUrl: "https://fahrplan.events.ccc.de/camp/2019/Fahrplan",
      defaultTrack: { id: "track", event: "camp19", label_en: "Some Track", color: [0, 0, 0, 1], type: "track" },
      defaultLanguageCode: 'de',
    });
    const updatedSessions = addLiveStreamEnclosures(sessions, vocStreams);
    expect(updatedSessions.length).toEqual(sessions.length);
    
    const sessionsInCurie = updatedSessions.filter(s => s.location!.id === "curie");
    expect(sessionsInCurie.length).toBeGreaterThan(0);
    // video/hls only: native + translated
    sessionsInCurie.forEach(s => expect(s.enclosures.filter(e => e.type === 'livestream').length).toEqual(2) );

    const sessionsInMeitner = updatedSessions.filter(s => s.location!.id === "meitner");
    expect(sessionsInMeitner.length).toBeGreaterThan(0);
    sessionsInMeitner.forEach(s => expect(s.enclosures.filter(e => e.type === 'livestream').length).toEqual(2) );
  });

  it('Should parse audio streams', () => {
    const audioStreams = parseVocStreams(parsedLiveJson, 'camp2019', 'audio', 'mp3');
    expect(audioStreams.length).toBeGreaterThan(0);
    audioStreams.forEach(s => {
      expect(s.media).toEqual('audio');
      expect(s.mimetype).toEqual('audio/mpeg');
    });
    expect(audioStreams.some(s => s.translated)).toBe(true);
  });

  it('Should add native and translated audio and video streams with audio tracks', () => {
    const vocStreams = parseVocStreams(parsedLiveJson, 'camp2019')
      .concat(parseVocStreams(parsedLiveJson, 'camp2019', 'audio', 'mp3'));
    const sessions = sessionsFromJson(campSchedule, {
      format: "frab",
      eventId: "camp19",
      timezone: 'Europe/Berlin',
      scheduleJson: "https://fahrplan.events.ccc.de/camp/2019/Fahrplan/schedule.json",
      frabBaseUrl: "https://fahrplan.events.ccc.de/camp/2019/Fahrplan",
      defaultTrack: { id: "track", event: "camp19", label_en: "Some Track", color: [0, 0, 0, 1], type: "track" },
      defaultLanguageCode: 'de',
    });
    const updatedSessions = addLiveStreamEnclosures(sessions, vocStreams);

    const germanSession = updatedSessions.find(s => s.location!.id === "curie" && s.lang.id === 'de')!;
    expect(germanSession).toBeDefined();
    const livestreams = germanSession.enclosures.filter(e => e.type === 'livestream');
    expect(livestreams.map(e => [e.media, e.audio_tracks![0].translation])).toEqual([
      ['video', false],
      ['video', true],
      ['audio', false],
      ['audio', true],
    ]);

    const [nativeVideo, translatedVideo, nativeAudio] = livestreams;
    expect(nativeVideo.mimetype).toEqual('application/x-mpegurl');
    expect(nativeVideo.audio_tracks).toEqual([{ lang: 'de', translation: false }]);
    expect(nativeVideo.languages).toEqual(['de']);
    // prefers the FullHD stream over SD
    expect(nativeVideo.title).toEqual('Tent 1 (Curie) FullHD Video');
    expect(translatedVideo.audio_tracks).toEqual([{ lang: 'en', translation: true }]);
    expect(translatedVideo.languages).toEqual(['en']);
    expect(nativeAudio.mimetype).toEqual('audio/mpeg');

    const englishSession = updatedSessions.find(s => s.location!.id === "curie" && s.lang.id === 'en')!;
    const englishTranslated = englishSession.enclosures.find(e => e.type === 'livestream' && e.audio_tracks![0].translation)!;
    expect(englishTranslated.audio_tracks).toEqual([{ lang: 'de', translation: true }]);
  });
});