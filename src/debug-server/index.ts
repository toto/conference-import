import * as express from 'express';
import * as os from 'os';
import * as moment from 'moment-timezone';
import { ConferenceData } from '../importer/importer';
import { buildApp } from '../server';
import { EventDataStore } from '../server/eventDataStore';
import { loadResponseFilters, watchResponseFilters } from '../server/responseFilters';
import { loadSource } from './sources';
import {
  SimulationMode, SimulationOptions, SimulationShift, SimulationSummary,
  simulateConference, simulationModes, computeShift,
} from './simulate';
import { LIVE_TEST_STREAMS, VOD_TEST_STREAMS } from './test-streams';
import { debugPageHtml } from './page';

/**
 * Debug server: serves the regular API, but every event can be switched to a
 * simulated past, running or upcoming conference at `/_debug`.
 */

interface SimulatedEvent {
  source: string
  original: ConferenceData
  options: SimulationOptions
  shift: SimulationShift
  summary: SimulationSummary
  /** Changes whenever the served data changes, so clients' If-Modified-Since works. */
  dataKey: string
}

export interface DebugServerOptions {
  host?: string
  port?: number
  defaults?: SimulationOptions
  /** Response filter file, see doc/response-filters.md. */
  filtersPath?: string
}

/** Ticks this often to let live conferences progress (recordings appear, summary updates). */
const TICK_MS = 30 * 1000;

function dataKeyOf(data: ConferenceData): string {
  return data.sessions
    .map(s => `${s.id}:${String(s.begin)}:${(s.enclosures ?? []).map(e => e.type).join(',')}`)
    .join('|');
}

function parseOptions(input: Record<string, unknown>, base: SimulationOptions): SimulationOptions {
  const result: SimulationOptions = { ...base };
  const num = (key: string) => {
    const value = input[key];
    if (value === undefined || value === '' || value === null) return undefined;
    const n = Number(value);
    if (!Number.isFinite(n)) throw new Error(`${key} must be a number`);
    return n;
  };
  const bool = (key: string) => {
    const value = input[key];
    if (value === undefined || value === '') return undefined;
    return value === true || value === 'true' || value === '1' || value === 'on';
  };
  if (input.mode !== undefined) {
    if (!simulationModes.includes(input.mode as SimulationMode)) {
      throw new Error(`mode must be one of ${simulationModes.join(', ')}`);
    }
    result.mode = input.mode as SimulationMode;
  }
  const numbers: (keyof SimulationOptions)[] = ['daysAgo', 'daysUntil', 'liveDay', 'streamedLocationShare', 'recordingDelayMinutes'];
  numbers.forEach(key => {
    if (key in input) (result as unknown as Record<string, unknown>)[key] = num(key);
  });
  if ('keepWallClock' in input) result.keepWallClock = bool('keepWallClock');
  if ('liveTime' in input) {
    const liveTime = typeof input.liveTime === 'string' ? input.liveTime.trim() : '';
    if (liveTime && !/^\d{1,2}:\d{2}$/.test(liveTime)) throw new Error('liveTime must be HH:mm');
    result.liveTime = liveTime || undefined;
  }
  return result;
}

function lanAddresses(): string[] {
  const result: string[] = [];
  const interfaces = os.networkInterfaces();
  Object.keys(interfaces).forEach(name => {
    (interfaces[name] ?? []).forEach(info => {
      if (info.family === 'IPv4' && !info.internal) result.push(info.address);
    });
  });
  return result;
}

export async function serveDebug(sources: string[], options: DebugServerOptions = {}) {
  const host = options.host ?? '0.0.0.0';
  const port = options.port ?? 5001;
  const defaults: SimulationOptions = options.defaults ?? { mode: 'live' };

  const stores = new Map<string, EventDataStore>();
  const events = new Map<string, SimulatedEvent>();

  /** (Re)builds the served data. With `keepShift` a running simulation keeps its timeline. */
  function publish(id: string, sim: SimulatedEvent, keepShift: boolean) {
    const now = moment();
    const shift = keepShift ? sim.shift : computeShift(sim.original, sim.options, now);
    const result = simulateConference(sim.original, sim.options, now, shift);
    const key = dataKeyOf(result.data);
    sim.shift = result.shift;
    sim.summary = result.summary;
    if (key !== sim.dataKey || !stores.has(id)) {
      sim.dataKey = key;
      stores.set(id, new EventDataStore(result.data, undefined, new Date(), sim.source));
    }
  }

  async function load(source: string, simOptions: SimulationOptions) {
    const original = await loadSource(source);
    const id = original.event.id;
    const sim: SimulatedEvent = {
      source, original, options: simOptions, shift: { days: 0, seconds: 0 }, dataKey: '',
      summary: undefined as unknown as SimulationSummary,
    };
    events.set(id, sim);
    stores.delete(id);
    publish(id, sim, false);
    const s = sim.summary;
    console.info(`Serving ${original.event.label} (${id}) from ${source} as ${s.mode}: `
      + `${s.sessions} sessions, ${s.runningNow} running now, first session ${s.firstBegin}`);
  }

  for (const source of sources) {
    await load(source, { ...defaults });
  }

  const timer = setInterval(() => {
    events.forEach((sim, id) => {
      try {
        publish(id, sim, true);
      } catch (err) {
        console.error(`Failed to update ${id}:`, err);
      }
    });
  }, TICK_MS);
  timer.unref();

  const stateOf = (id: string, sim: SimulatedEvent) => {
    const store = stores.get(id);
    const now = moment();
    const running = store ? store.resources('sessions').filter(s =>
      !s.cancelled && s.begin && s.end && moment(String(s.begin)).isSameOrBefore(now) && moment(String(s.end)).isAfter(now))
      .sort((a, b) => (a.location?.label_en ?? '~').localeCompare(b.location?.label_en ?? '~'))
      .slice(0, 100)
      .map(s => ({
        id: s.id,
        title: s.title,
        location: s.location?.label_en,
        begin: s.begin,
        end: s.end,
        livestream: s.enclosures.find(e => e.type === 'livestream')?.url,
      })) : [];
    return {
      id,
      label: sim.original.event.label,
      title: sim.original.event.title,
      source: sim.source,
      originalDate: sim.original.event.date,
      days: sim.original.days.length,
      options: sim.options,
      summary: sim.summary,
      updatedAt: store?.updatedAt.toISOString(),
      running,
    };
  };

  const debug = express.Router();
  debug.use(express.json());

  debug.get('/', (req, res) => {
    res.type('html').send(debugPageHtml);
  });

  debug.get('/api/state', (req, res) => {
    res.json({
      port,
      lanAddresses: lanAddresses(),
      streams: { live: LIVE_TEST_STREAMS, vod: VOD_TEST_STREAMS },
      events: Array.from(events.entries()).map(([id, sim]) => stateOf(id, sim)),
    });
  });

  debug.post('/api/events/:eventId', (req, res) => {
    const sim = events.get(req.params.eventId);
    if (!sim) return res.status(404).json({ error: `Unknown event ${req.params.eventId}` });
    try {
      sim.options = parseOptions({ ...req.query, ...(req.body ?? {}) }, sim.options);
      publish(req.params.eventId, sim, false);
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message });
    }
    console.info(`${req.params.eventId} is now ${sim.options.mode} (${JSON.stringify(sim.options)}), `
      + `${sim.summary.runningNow} sessions running`);
    return res.json(stateOf(req.params.eventId, sim));
  });

  debug.post('/api/reload', async (req, res) => {
    try {
      for (const [, sim] of Array.from(events.entries())) {
        await load(sim.source, sim.options);
      }
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
    return res.json({ ok: true });
  });

  const app = express();
  app.use('/_debug', debug);
  app.get('/', (req, res) => res.redirect('/_debug/'));
  const filters = options.filtersPath ? loadResponseFilters(options.filtersPath) : undefined;
  app.use(buildApp(stores, filters));
  if (options.filtersPath && filters) watchResponseFilters(options.filtersPath, filters);

  return new Promise<void>(resolve => {
    app.listen(port, host, () => {
      console.info(`Debug API listening on http://localhost:${port} (control page: http://localhost:${port}/_debug/)`);
      lanAddresses().forEach(a => console.info(`  on your network: http://${a}:${port}/<eventId>`));
      resolve();
    });
  });
}
