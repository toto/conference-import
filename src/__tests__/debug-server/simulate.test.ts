import * as moment from 'moment-timezone';
import { ConferenceData } from '../../importer/importer';
import { Session } from '../../models';
import { computeShift, simulateConference, streamedLocationIds } from '../../debug-server/simulate';
import { HLS_MIMETYPE, LIVE_TEST_STREAMS, VOD_TEST_STREAMS } from '../../debug-server/test-streams';

const TZ = 'Europe/Berlin';
const NOW = moment.tz('2026-06-10T14:20:00', TZ);

function session(id: string, day: string, from: string, to: string, location: string, extra: Partial<Session> = {}): Session {
  return {
    id,
    type: 'session',
    event: 'test',
    title: `Session ${id}`,
    abstract: '',
    description: '',
    url: '',
    begin: moment.tz(`${day}T${from}`, TZ).toISOString() as unknown as moment.Moment,
    end: moment.tz(`${day}T${to}`, TZ).toISOString() as unknown as moment.Moment,
    day: { type: 'day', id: day, date: day, event: 'test' },
    location: { id: location, label_en: location.toUpperCase() },
    track: { id: 't', label_en: 'Track' },
    lang: { id: 'de', label_en: 'German' },
    speakers: [],
    enclosures: [
      { type: 'recording', url: 'https://example.org/real.mp4', mimetype: 'video/mp4' },
      { type: 'slides', url: 'https://example.org/slides.pdf', mimetype: 'application/pdf' },
    ],
    links: [],
    will_be_recorded: true,
    ...extra,
  };
}

function fixture(): ConferenceData {
  const d1 = '2025-12-27';
  const d2 = '2025-12-28';
  return {
    event: {
      type: 'event', id: 'test', label: 'Test', title: 'Test Conference', url: '',
      date: [d1, d2] as unknown as [moment.Moment, moment.Moment],
      locations: [{ label: 'Venue', timezone: TZ, coords: [0, 0] }],
    },
    days: [
      { type: 'day', id: d1, date: d1, event: 'test' },
      { type: 'day', id: d2, date: d2, event: 'test' },
    ],
    locations: ['a', 'b', 'c'].map((id, i) => ({
      type: 'location' as const, id, event: 'test', label_en: id.toUpperCase(), is_stage: true, order_index: i,
    })),
    sessions: [
      session('opening', d1, '10:00', '10:30', 'a'),
      session('a1', d1, '11:00', '12:00', 'a'),
      session('b1', d1, '11:00', '12:00', 'b'),
      session('c1', d1, '11:15', '12:15', 'c'),
      session('b-cancelled', d1, '11:00', '12:00', 'b', { cancelled: true }),
      session('a-unrecorded', d1, '12:30', '13:30', 'a', { will_be_recorded: false }),
      session('a2', d2, '11:00', '12:00', 'a'),
    ],
    speakers: [], tracks: [], subconferences: [],
  };
}

const byId = (data: ConferenceData, id: string) => data.sessions.find(s => s.id === id)!;
const types = (s: Session) => s.enclosures.map(e => e.type).sort();

describe('debug server simulation', () => {
  it('streams two of three stages, starting with the first', () => {
    const streams = streamedLocationIds(fixture());
    expect(Array.from(streams.keys())).toEqual(['a', 'b']);
    expect(streams.get('a')).toEqual(LIVE_TEST_STREAMS[0]);
  });

  it('keeps original data untouched', () => {
    const data = fixture();
    expect(simulateConference(data, { mode: 'original' }, NOW).data).toBe(data);
  });

  it('simulates a past conference with VOD recordings', () => {
    const { data } = simulateConference(fixture(), { mode: 'past', daysAgo: 2 }, NOW);
    expect(data.days.map(d => d.id)).toEqual(['2026-06-07', '2026-06-08']);
    expect(data.event.date).toEqual(['2026-06-07', '2026-06-08']);
    const a1 = byId(data, 'a1');
    expect(a1.day?.id).toBe('2026-06-07');
    // Wall-clock time is kept across the DST change (CET → CEST) and the `Z` style too.
    expect(String(a1.begin)).toBe('2026-06-07T09:00:00.000Z');
    expect(moment.tz(String(a1.begin), TZ).format('HH:mm')).toBe('11:00');
    expect(types(a1)).toEqual(['recording', 'slides']);
    const recording = a1.enclosures.find(e => e.type === 'recording')!;
    expect(recording.mimetype).toBe(HLS_MIMETYPE);
    expect(VOD_TEST_STREAMS.map(s => s.url)).toContain(recording.url);
    expect(recording.audio_tracks).toEqual([{ lang: 'de', translation: false }]);
    expect(types(byId(data, 'b-cancelled'))).toEqual(['slides']);
    expect(types(byId(data, 'a-unrecorded'))).toEqual(['slides']);
  });

  it('simulates an upcoming conference with livestreams on streamed stages only', () => {
    const { data, summary } = simulateConference(fixture(), { mode: 'upcoming', daysUntil: 5 }, NOW);
    expect(data.days[0].date).toBe('2026-06-15');
    expect(types(byId(data, 'a1'))).toEqual(['livestream', 'slides']);
    expect(types(byId(data, 'b1'))).toEqual(['livestream', 'slides']);
    expect(types(byId(data, 'c1'))).toEqual(['slides']);
    expect(types(byId(data, 'b-cancelled'))).toEqual(['slides']);
    expect(summary.withRecording).toBe(0);
    expect(summary.runningNow).toBe(0);
  });

  it('simulates a running conference at its busiest moment', () => {
    const { data, summary, shift } = simulateConference(fixture(), { mode: 'live' }, NOW);
    expect(shift.days).toBe(165);
    expect(data.days[0].date).toBe('2026-06-10');
    // Busiest moment is 11:16 on day 1 (a1, b1, c1 running), now is 14:20.
    expect(moment.tz(String(byId(data, 'c1').begin), TZ).format('YYYY-MM-DD HH:mm')).toBe('2026-06-10 14:19');
    expect(summary.runningNow).toBe(3);
    expect(summary.runningWithStream).toBe(2);
    // The opening ended long enough ago to have a recording; running sessions don't.
    expect(types(byId(data, 'opening'))).toEqual(['livestream', 'recording', 'slides']);
    expect(types(byId(data, 'a1'))).toEqual(['livestream', 'slides']);
  });

  it('can make a specific time of a specific day live', () => {
    const shift = computeShift(fixture(), { mode: 'live', liveDay: 2, liveTime: '11:30' }, NOW);
    const { data, summary } = simulateConference(fixture(), { mode: 'live', liveDay: 2, liveTime: '11:30' }, NOW, shift);
    expect(data.days[1].date).toBe('2026-06-10');
    expect(summary.runningNow).toBe(1);
    expect(moment.tz(String(byId(data, 'a2').begin), TZ).format('HH:mm')).toBe('13:50');
  });

  it('keeps the time of day when asked', () => {
    const { data, shift } = simulateConference(fixture(), { mode: 'live', keepWallClock: true }, NOW);
    expect(shift.seconds).toBe(0);
    expect(moment.tz(String(byId(data, 'a1').begin), TZ).format('YYYY-MM-DD HH:mm')).toBe('2026-06-10 11:00');
  });
});
