import * as fs from 'fs';
import { resourceNames } from './eventDataStore';

/**
 * Declarative per-client response changes, selected by the request's User-Agent.
 * See doc/response-filters.md, in particular for running this behind an nginx cache.
 */
export interface ResponseFilterRule {
  /** Used in log and error messages only. */
  name: string
  /** Collections the rule applies to, e.g. `["maps"]`. `events` is the event list. */
  resources: string[]
  /** Event IDs the rule applies to. Absent means all events. */
  events?: string[]
  /** Case-insensitive regex. The rule applies only to user agents matching it. */
  onlyUserAgent?: string
  /** Case-insensitive regex. The rule applies to all user agents except those matching it. */
  exceptUserAgent?: string
  /** Dot paths to remove, e.g. `c3nav.positioning`. Arrays on the way are traversed. */
  omit?: string[]
  /** Dot paths to overwrite with a value. Skipped where the parent object doesn't exist. */
  set?: Record<string, unknown>
}

interface CompiledRule {
  resources: Set<string>
  events?: Set<string>
  only?: RegExp
  except?: RegExp
  changes: { path: string[], value?: unknown }[]
}

const RULE_KEYS = ['name', 'resources', 'events', 'onlyUserAgent', 'exceptUserAgent', 'omit', 'set'];
const RESOURCES: string[] = ['events', ...resourceNames];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some(v => typeof v !== 'string' || v === '')) {
    throw new Error(`${what} must be a nonempty string array`);
  }
  return value as string[];
}

function regex(value: unknown, what: string): RegExp | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '') throw new Error(`${what} must be a nonempty string`);
  try {
    return new RegExp(value, 'i');
  } catch (err) {
    throw new Error(`${what}: ${(err as Error).message}`);
  }
}

function compileRule(rule: unknown, index: number): CompiledRule {
  const prefix = `Response filter ${isObject(rule) && rule.name ? `'${rule.name}'` : `#${index}`}`;
  if (!isObject(rule)) throw new Error(`${prefix} must be an object`);
  if (typeof rule.name !== 'string' || !rule.name) throw new Error(`${prefix}: name is required`);
  // A typo must not silently disable a condition.
  const unknown = Object.keys(rule).filter(key => !RULE_KEYS.includes(key));
  if (unknown.length > 0) throw new Error(`${prefix}: unknown keys ${unknown.join(', ')}`);

  const resources = stringArray(rule.resources, `${prefix}: resources`);
  const badResource = resources.find(r => !RESOURCES.includes(r));
  if (badResource) throw new Error(`${prefix}: unknown resource '${badResource}'`);

  const omit = rule.omit === undefined ? [] : stringArray(rule.omit, `${prefix}: omit`);
  if (rule.set !== undefined && !isObject(rule.set)) throw new Error(`${prefix}: set must be an object`);
  const set = (rule.set ?? {}) as Record<string, unknown>;
  const changes: CompiledRule['changes'] = [
    ...omit.map(path => ({ path: path.split('.') })),
    ...Object.keys(set).map(path => ({ path: path.split('.'), value: set[path] })),
  ];
  if (changes.length === 0) throw new Error(`${prefix}: needs omit or set`);

  return {
    resources: new Set(resources),
    events: rule.events === undefined ? undefined : new Set(stringArray(rule.events, `${prefix}: events`)),
    only: regex(rule.onlyUserAgent, `${prefix}: onlyUserAgent`),
    except: regex(rule.exceptUserAgent, `${prefix}: exceptUserAgent`),
    changes,
  };
}

/** Copies only the objects along the path: the input is shared by all requests. */
function change<T>(target: T, path: string[], value: unknown): T {
  if (Array.isArray(target)) return target.map(item => change(item, path, value)) as unknown as T;
  if (!isObject(target)) return target;
  const [key, ...rest] = path;
  const copy: Record<string, unknown> = { ...target };
  if (rest.length > 0) {
    if (!(key in copy)) return target;
    copy[key] = change(copy[key], rest, value);
  } else if (value === undefined) {
    delete copy[key];
  } else {
    copy[key] = value;
  }
  return copy as unknown as T;
}

export class ResponseFilters {
  private rules: CompiledRule[] = [];
  /** When the rules last changed. Responses are never reported as older than this. */
  updatedAt?: Date;

  constructor(config: unknown = { rules: [] }, updatedAt?: Date) {
    this.update(config, updatedAt);
  }

  /** Replaces all rules. Throws and keeps the current ones if the config is invalid. */
  update(config: unknown, updatedAt?: Date) {
    if (!isObject(config) || !Array.isArray(config.rules)) {
      throw new Error('Response filters must be an object with a rules array');
    }
    this.rules = config.rules.map(compileRule);
    this.updatedAt = updatedAt;
  }

  get size(): number { return this.rules.length; }

  /** True if some rule makes this resource's response depend on the User-Agent. */
  varies(resource: string, eventId?: string): boolean {
    return this.rulesFor(resource, eventId).some(rule => rule.only || rule.except);
  }

  apply<T>(item: T, resource: string, eventId: string, userAgent = ''): T {
    return this.rulesFor(resource, eventId)
      .filter(rule => (!rule.only || rule.only.test(userAgent)) && !rule.except?.test(userAgent))
      .reduce((acc, rule) => rule.changes.reduce((a, c) => change(a, c.path, c.value), acc), item);
  }

  /** Without an event ID, returns the rules that apply to any event. */
  private rulesFor(resource: string, eventId?: string): CompiledRule[] {
    return this.rules.filter(rule =>
      rule.resources.has(resource) && (!rule.events || eventId === undefined || rule.events.has(eventId)));
  }
}

function readFilters(path: string): { config: unknown, updatedAt: Date } {
  return { config: JSON.parse(fs.readFileSync(path, 'utf8')), updatedAt: fs.statSync(path).mtime };
}

export function loadResponseFilters(path: string): ResponseFilters {
  const { config, updatedAt } = readFilters(path);
  const filters = new ResponseFilters(config, updatedAt);
  console.info(`Loaded ${filters.size} response filter(s) from ${path}`);
  return filters;
}

const WATCH_INTERVAL_MS = 2000;

/** Polls, so that it survives editors and deployments that replace the file. */
export function watchResponseFilters(path: string, filters: ResponseFilters): () => void {
  const reload = () => {
    try {
      const { config, updatedAt } = readFilters(path);
      filters.update(config, updatedAt);
      console.info(`Reloaded ${filters.size} response filter(s) from ${path}`);
    } catch (err) {
      console.error(`Failed to reload ${path}, keeping the current response filters:`, err);
    }
  };
  fs.watchFile(path, { interval: WATCH_INTERVAL_MS }, reload);
  return () => fs.unwatchFile(path, reload);
}
