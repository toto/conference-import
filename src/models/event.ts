import * as moment from 'moment-timezone';


export interface Event {
  type: "event"
  id: string
  label: string
  title: string
  date: [moment.Moment, moment.Moment]
  url: string
  hashtag?: string
  locations: EventLocation[]
  /** Custom per-event configuration for clients, e.g. `{"c3hub": "https://…"}`. */
  configuration?: EventConfiguration
}

export type EventConfiguration = Record<string, string | number>;

export interface EventLocation {
  label: string
  timezone: string
  coords: [number, number]
}
