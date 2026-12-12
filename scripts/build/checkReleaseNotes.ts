import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { parse } from 'yaml'

import pkg from '../../package.json'
import { parseReleaseHistory, validateCurrentReleaseHistory } from '../../src/shared/utils/releaseNotes'

const root = resolve(__dirname, '../..')
const builder = parse(readFileSync(resolve(root, 'config/electron-builder.yml'), 'utf8'))
const releaseNotes = builder.releaseInfo?.releaseNotes
if (typeof releaseNotes !== 'string' || !releaseNotes.trim()) {
  throw new Error('electron-builder.yml must define non-empty releaseInfo.releaseNotes')
}
const history = parseReleaseHistory(readFileSync(resolve(root, 'resources/cherry-studio/release-history.json'), 'utf8'))
validateCurrentReleaseHistory({ releaseNotes, version: pkg.version }, history)
