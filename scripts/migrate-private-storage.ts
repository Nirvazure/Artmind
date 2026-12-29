import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { migratePrivate, migrationLog } from './lib/private-migration.ts'
import { storageAdmin } from './lib/storage-admin.ts'

const directory = '.storage-migration'
const manifest = `${directory}/private-v1.json`

async function main() {
  const { values } = parseArgs({
    options: { apply: { type: 'boolean' }, purge: { type: 'boolean' } },
  })
  if (values.apply && values.purge) throw Error('Use --apply and --purge in separate steps')
  const mode = values.apply ? 'apply' : values.purge ? 'purge' : 'preview'
  const { client, url } = storageAdmin()
  const raw = await readFile(manifest, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  const log = migrationLog(url, raw)
  const report = await migratePrivate(client, log, mode, async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const tmp = `${manifest}.${randomUUID()}.tmp`
    await writeFile(tmp, JSON.stringify(log, null, 2), { mode: 0o600, flag: 'wx', flush: true })
    await rename(tmp, manifest)
  })
  console.log(JSON.stringify(report, null, 2))
  if (report.blocked.length || (mode === 'purge' && report.pending.length)) process.exitCode = 1
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
