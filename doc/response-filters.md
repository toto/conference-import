# Response filters

Response filters change what the API returns depending on the client's `User-Agent`,
without re-importing data or changing code. Use them to hide a field from clients that
can't handle it, or to patch a value for one broken app version.

```bash
node lib/index.js --serve --response-filters server-config/response-filters.json -- *.json
```

`--debug-serve` accepts the same option. The file is reloaded within a few seconds of a
change. An invalid file stops the server at startup; on reload, the previous rules stay
active and the error is logged.

## Rules

[`response-filters.json`](../server-config/response-filters.json) hides
c3nav beacon positioning from every client except Congress 1.11.2 and newer:

```json
{
  "rules": [{
    "name": "hide-ibeacon-positioning",
    "resources": ["maps"],
    "exceptUserAgent": "^Congress/([2-9]|\\d\\d|1\\.(1[2-9]|[2-9]\\d|\\d\\d\\d|11\\.([2-9]|1\\d)))",
    "omit": ["c3nav.positioning"]
  }]
}
```

| Key | Meaning |
| --- | --- |
| `name` | Required. Used in error messages. |
| `resources` | Required. Collections such as `maps` or `sessions`, or `events` for the event list. |
| `events` | Event IDs. Absent means all events. |
| `onlyUserAgent` | Apply only to user agents matching this case-insensitive regex. |
| `exceptUserAgent` | Apply to all user agents except those matching this regex. |
| `omit` | Dot paths to remove. Arrays on the way are traversed, e.g. `beacons.uuid` on `pois`. |
| `set` | Object of dot path to new value. Skipped where the parent object doesn't exist. |

All matching rules apply, in order. Without a user agent condition, a rule applies to
everyone. Objects embedded in other resources (e.g. a session's `track`) need their own rule.

Remove `c3nav.positioning` as a whole, not just `ibeacon_uuids`: the API contract requires
`ibeacon_uuids` inside `positioning`, and clients hide "locate me" when it is absent.

A `User-Agent` can be faked by anyone. Filters are for compatibility, not for secrets.

## HTTP caching

- Responses of a resource with a user agent rule carry `Vary: User-Agent`.
- `updatedAt` and `Last-Modified` are never older than the filter file, so clients
  revalidating with `If-Modified-Since` notice rule changes. To remove all filters, set
  `"rules": []` instead of dropping the option, or clients may keep old responses.
- `If-None-Match` takes precedence over `If-Modified-Since`, so an ETag from one variant
  never yields a `304` for another.

## nginx

A plain `proxy_cache` honors `Vary: User-Agent`, so it is correct but stores one copy per
distinct user agent string (every app build and OS version). Instead, reduce user agents to
classes. See [`nginx-cache.example.conf`](../server-config/nginx-cache.example.conf):

1. `map` turns `$http_user_agent` into a class, `$api_client`.
2. `$api_client` is part of `proxy_cache_key`.
3. `proxy_set_header User-Agent $api_client` sends the class to the API, so a response can
   only depend on what is in the cache key. A client missing from the `map` is treated as
   `generic`; it can never put its variant into someone else's cache entry.
4. `proxy_ignore_headers Vary` stops nginx from splitting the cache further.

When adding a rule for a new client, add it to the `map` too. The class value must match the
rule's regex. Use the same regex in both places, and a separate class for each
group of versions that rules distinguish.

nginx serves the old response until `proxy_cache_valid` expires after a rule change. If a
hotfix can't wait, append a version to `proxy_cache_key` (`...|$api_client|v2`) and reload
nginx. This also works when the cache zone is shared with other sites. If a `location` sets any
`proxy_set_header`, nginx no longer inherits the ones from `server` or `http`, so repeat them.
