// What every service factory may receive. Built once in src/main/index.ts; tests build their own
// with createTestDb(), a replay transport, a fresh EventBus and test/helpers/dns.ts.
import type { Db } from '../db/database'
import type { EventBus } from '../app/events'
import type { AppPaths } from '../app/paths'
import type { PoliteClient } from '../http/polite'
import type { PrivateDns } from '../http/privateDns'
import type { SettingsService } from './settings'

export interface ServiceDeps {
  db: Db
  http: PoliteClient
  events: EventBus
  paths: AppPaths
  settings: SettingsService
  /** The app's only resolver: for helpers and sockets that do not go through fetch. */
  dns: PrivateDns
}
