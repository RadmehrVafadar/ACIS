import { readFileSync } from 'node:fs'
import { firebaseSessions } from '../server/hosted.mjs'
import { studioMachine } from '../server/studio-machine.mjs'
import { wakeApplication, wakeConfig } from '../server/wake.mjs'

const config = wakeConfig()
const sessions = await firebaseSessions(config)
const problems = JSON.parse(readFileSync(new URL('../catalog.json', import.meta.url), 'utf8'))
wakeApplication({ config, sessions, problems, start: studioMachine(config) }).listen(Number(process.env.PORT || 8080), '0.0.0.0')
