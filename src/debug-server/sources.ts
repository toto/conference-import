import * as fs from 'fs';
import axios from 'axios';
import { ConferenceData } from '../importer/importer';
import { resourceNames } from '../server/eventDataStore';

/**
 * A source is either an importer output file (`out-39c3.json`) or the base URL
 * of a running API for one event (`https://api.conference.systems/api/39c3`).
 */
export function isRemoteSource(source: string): boolean {
  return /^https?:\/\//i.test(source);
}

function stripUpdatedAt<T>(items: T[]): T[] {
  return items.map(item => {
    const copy = { ...item } as T & { updatedAt?: string };
    delete copy.updatedAt;
    return copy;
  });
}

async function loadRemote(baseUrl: string): Promise<ConferenceData> {
  const base = baseUrl.replace(/\/+$/, '');
  const eventId = base.substring(base.lastIndexOf('/') + 1);
  const apiRoot = base.substring(0, base.lastIndexOf('/'));

  const get = async (url: string) => {
    const response = await axios.get(url, { validateStatus: s => s === 200 || s === 404 });
    return (response.status === 200 ? response.data?.data : []) as unknown[];
  };

  const [events, ...collections] = await Promise.all([
    get(`${apiRoot}/events`),
    ...resourceNames.map(name => get(`${base}/${name}`)),
  ]);
  const event = (events as { id: string }[]).find(e => e.id === eventId);
  if (!event) throw new Error(`Event '${eventId}' not found in ${apiRoot}/events`);

  const byName: Record<string, unknown[]> = {};
  resourceNames.forEach((name, i) => { byName[name] = stripUpdatedAt(collections[i]); });
  return {
    event: stripUpdatedAt([event])[0],
    ...byName,
  } as unknown as ConferenceData;
}

function loadFile(path: string): ConferenceData {
  const data = JSON.parse(fs.readFileSync(path, 'utf8')) as ConferenceData;
  if (!data.event || !Array.isArray(data.sessions)) {
    throw new Error(`${path} doesn't look like importer output (no event/sessions)`);
  }
  return data;
}

export async function loadSource(source: string): Promise<ConferenceData> {
  return isRemoteSource(source) ? loadRemote(source) : loadFile(source);
}
