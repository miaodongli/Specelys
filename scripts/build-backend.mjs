import { fileURLToPath } from 'node:url'
import { host, buildServer } from './platform/index.mjs'
buildServer(fileURLToPath(new URL('..', import.meta.url)), host.backend)
