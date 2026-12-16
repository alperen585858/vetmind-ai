#!/usr/bin/env node
// git gives one line per pushed ref: <local ref> <local id> <remote ref> <remote id>
import { readFileSync } from 'node:fs'
import { config } from '../lib.mjs'
const refs = readFileSync(0, 'utf8').split('\n').map((line) => line.split(' ')[2]).filter(Boolean)
const blocked = refs.filter((ref) => config().guard.mainBranches.some((b) => ref === `refs/heads/${b}`))
if (blocked.length) { console.error(`Push to ${blocked.join(', ')} refused: open a pull request.`); process.exit(1) }
