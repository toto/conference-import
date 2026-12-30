# Conference Import

Imports conference data from different sources into the unified [ocdata](https://github.com/ocdata/re-data) format. Also provides a express based server to serve the unified files from the filesystem/memory. 

The idea is to avoid a database alltogether since only static data is served. 

## Usage

### Import data for a specific conference

1. Create a config file (see `importer-config` for examples)
2. Install the dependencies `npm install`
3. Build the code `npm run build`
4. Run the importer (e.g. for 35C3) `node lib/index.js --import --config importer-config/config-35c3.json --out out-35c3.json`

### Serve the API data

Given the `out.json` that was generated before run

`node lib/index.js --serve --pid your.pid -- *.json`

This will serve all data from the JSON files in the current directory. The server will give a bit of output.

The served HTTP API is specified in [doc/server-api.md](doc/server-api.md) with a
machine-readable [OpenAPI 3.1 spec](doc/openapi.yaml). Use these to build clients or a
compatible server.

To change responses for specific clients (by `User-Agent`), pass
`--response-filters <filters.json>`. See [doc/response-filters.md](doc/response-filters.md),
which also covers nginx caching.

### Debug server for app development

`--debug-serve` serves the same API from importer output files or API event URLs,
and lets you switch each event to a simulated past, live or upcoming conference:

```bash
node lib/index.js --debug-serve -- https://api.conference.systems/api/39c3 local-data/out-40c3.json
```

Switch modes at `http://localhost:5001/_debug/`. Each switch changes `updatedAt`, so
apps pick it up on their next refresh.

| Mode | Schedule | Media (public HLS test streams) |
| --- | --- | --- |
| `past` | Ended `daysAgo` days ago (default 3) | Recordings for recorded sessions |
| `live` | Day `liveDay` is today; its busiest moment (or `liveTime`) is now | Livestreams on ~2/3 of stages; recordings once sessions end |
| `upcoming` | Starts in `daysUntil` days (default 7) | Livestreams on the streamed stages |
| `original` | Unchanged | Unchanged |

Sessions keep their wall-clock time in the event's time zone. Set defaults with
`--mode`, `--live-day`, `--live-time`, `--days-ago`, `--days-until` and `--port`
(default 5001), or switch from the command line:

```bash
curl -X POST 'http://localhost:5001/_debug/api/events/39c3?mode=live&liveDay=2'
```

### Legacy debug options for `--serve`

- Set `LIVE_DEBUG=true` to fake the conference to be currently live
- Alternatively set `TIME_START_DEBUG=<date>` where `<date>` is any format that [MomentJS](https://momentjs.com) can parse. This will be the start point of the first session.

## TODO

- Make the webserver responde to a unix-signal to reload it's files (currently it's just killed and restarted)

## Schedule v2 sources (`scheduleV2`)

Imports the [C3VOC schedule v2 format](https://c3voc.de/schedule/schema2.json)
(e.g. `https://fahrplan.events.ccc.de/congress/2026/schedules/schedule.v2.json`),
including speakers from its `persons` list. Configuration matches `scheduleJSON`
(`defaultTrack`, `alternateSessionBase`, `mainConferenceAssemblySlug`,
`endTimestamp`, `c3nav`, `fakeVideos`, `maps`) plus an optional
`preferredLanguage` (default `en`) for localized descriptions. With `voc.slug`
set, VOC live streams (matched by the room's `stream.id`, then by room name) and
media.ccc.de recordings (by GUID) are attached; `voc.useReliveRecordings`
enables ReLive. Meta/break events and `REJECTED`/`WITHDRAWN`/`DELETED` events
are skipped; `CANCELED` events are imported with `cancelled: true`. Free-text
event places (events without a room) become non-stage locations. Missing VOC
data (e.g. media.ccc.de answering 404 before the event) is logged and skipped
instead of failing the import.

`will_be_recorded` follows the room's `features.recording`. An event with the
`DO_NOT_RECORD` flag is always exported with `will_be_recorded: false`.

`omitDayForSessionsWithoutLocation: true` is a temporary client workaround: every
session without a `location` is exported without a `day`, even when its day is
known. Remove it once the apps handle these sessions (enabled for 40C3).

`ignoredLinks` drops links (session `links`/`attachments` and speaker links) from
the import, matched by reference `types` (e.g. `INTERPRETATION`) or by `hosts`
(subdomains included). 40C3 ignores interpretation links (c3lingo audio and
interpretation video streams) and any other c3lingo links for now:
`"ignoredLinks": { "types": ["INTERPRETATION"], "hosts": ["c3lingo.org"] }`.

## c3nav indoor maps

Add a top-level `maps` array to any event configuration, independently of its
schedule sources. For example:

```json
{
  "maps": [{
    "id": "my-event-c3nav",
    "provider": "c3nav",
    "label_en": "Interactive venue map",
    "is_indoor": true,
    "is_outdoor": false,
    "order_index": 0,
    "pois": [],
    "c3nav": {
      "base_url": "https://39c3.c3nav.de/",
      "location_id_to_slug": { "my-room-id": "hall-1" }
    }
  }]
}
```

The importer supplies `type`, the event ID, API base URL (`api/v2/`), guest API
header, levels endpoint (`mapdata/levels/`), settings endpoint (`map/settings/`),
and location URL template (`l/{slug}/`) relative to the configured base URL.
Each endpoint can be overridden for a different deployment. Base URLs are
normalized with trailing slashes. Importing these descriptors does not contact
c3nav and works with no schedule sources or sessions.

One c3nav map covers all floors. Optionally configure a `c3nav.floors` snapshot
and `default_level_id`; apps can also discover current floors from `levels_url`.
Floor IDs are c3nav IDs, not storey numbers, and intermediate levels carry an
`on_top_of` reference. See [the map API contract](doc/api.md#c3nav-maps) for the
complete fields and client behavior, and [39C3's configuration](importer-config/config-39c3.json)
for a verified multi-floor example with PDF fallbacks.

Set `"disabled": true` on any map (c3nav or static) that is not ready yet. The
importer publishes it unchanged, including its room navigation links; clients
decide how to handle disabled maps.

`location_id_to_slug` is exposed to apps and adds room navigation links to
sessions from any schedule format. For scheduleJSON and scheduleV2 it takes precedence over
legacy `sources[].c3nav` mappings for the same location; other legacy mappings
continue to work. Existing identical links are not duplicated. Existing
source-level maps remain supported. Identical duplicate map IDs are coalesced;
conflicting descriptors fail the import rather than silently replacing a map. A mapped room link replaces
other session links into the same c3nav instance (e.g. the schedule's own
`c3nav (room)` links); sessions in unmapped rooms keep those.
