// @ts-check
// The record of payout-server.mjs: which payouts exist, and how far each one is. Two versions with the same calls.
// Files, for one server whose disk stays. Postgres, for an app host that can replace the disk or run two copies.
//
// create     writes a new payout in one step. False when the ID exists already, also when another copy just took it
// read       one payout, or undefined
// save       a new status. In Postgres a payout that is `sent`, `failed` or `check` never changes again
// whileLocked  runs one payout at a time for one sender wallet. Only the `saveTxID` it hands over allows a broadcast
// takeOver   payouts that a stopped server left behind. `isActive` says whether this server is still working on an ID
import { randomInt } from 'node:crypto'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/** @typedef {{ id: string, recipient: string, amount: string, status: string, txID?: string, error?: string }} Payout */
/** @typedef {(payout: Payout) => Promise<void>} Save */
/**
 * @typedef {object} Store
 * @property {(payout: Payout) => Promise<boolean>} create
 * @property {(id: string) => Promise<Payout | undefined>} read
 * @property {Save} save
 * @property {<Result>(task: (saveTxID: Save) => Promise<Result>) => Promise<Result>} whileLocked
 * @property {(isActive: (id: string) => boolean) => Promise<Payout[]>} takeOver
 */

/** @param {unknown} error */
const codeOf = (error) => /** @type {NodeJS.ErrnoException} */ (error).code

/** @param {string} folder @returns {Promise<Store>} */
export async function openFiles(folder) {
  await mkdir(folder, { recursive: true })
  const fileOf = (/** @type {string} */ id) => join(folder, `${id}.json`)
  /** @type {Save} */
  const save = async (payout) => {
    const draft = `${fileOf(payout.id)}.tmp`
    await writeFile(draft, JSON.stringify(payout))
    await rename(draft, fileOf(payout.id))
  }
  return {
    save,
    async create(payout) {
      try {
        await writeFile(fileOf(payout.id), JSON.stringify(payout), { flag: 'wx' })
        return true
      } catch (error) {
        if (codeOf(error) === 'EEXIST') return false
        throw error
      }
    },
    async read(id) {
      try {
        return JSON.parse(await readFile(fileOf(id), 'utf8'))
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return undefined
        throw error
      }
    },
    whileLocked: (task) => task(save),
    takeOver: async () => [],
  }
}

const TABLE = `
  SELECT pg_advisory_xact_lock(7265001, 0);
  CREATE TABLE IF NOT EXISTS tronergy_payouts (
    id uuid PRIMARY KEY,
    sender text NOT NULL,
    recipient text NOT NULL,
    amount text NOT NULL,
    status text NOT NULL,
    tx_id text,
    error text,
    owner bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`
const COLUMNS = `id, recipient, amount, status, tx_id AS "txID", error`
const UNFINISHED = `status NOT IN ('sent', 'failed', 'check')`
/** Without an answer for this long, a query counts as failed. */
const TIMEOUT_MS = 10_000

/**
 * Every server has a random number, `owner`. It holds a lock on it for as long as its connection lives, so the others
 * can see whether the owner of an unfinished payout still runs. A second lock belongs to the sender wallet.
 * Both need one lasting connection: use the direct address of the database, not a pooler in transaction mode.
 * @param {{ url: string, sender: string, oldFolder: string }} options @returns {Promise<Store>}
 */
export async function openPostgres({ url, sender, oldFolder }) {
  const { default: pg } = await import('pg')
  const settings = {
    connectionString: url,
    connectionTimeoutMillis: TIMEOUT_MS,
    query_timeout: TIMEOUT_MS,
    keepAlive: true,
  }
  const owner = randomInt(1, 2 ** 47)
  const pool = new pg.Pool({ ...settings, max: 5 })
  // A connection that ends while nobody uses it. The pool opens a new one.
  pool.on('error', () => {})

  /** @type {Promise<import('pg').Client> | undefined} */
  let connection
  function connect() {
    if (connection) return connection
    const client = new pg.Client(settings)
    const forget = () => {
      if (connection === opening) connection = undefined
    }
    client.on('error', forget)
    client.on('end', forget)
    const opening = (async () => {
      await client.connect()
      // Postgres notices within about a minute that a server is gone, and frees its locks.
      await client.query('SET tcp_keepalives_idle = 30; SET tcp_keepalives_interval = 10; SET tcp_keepalives_count = 3')
      await client.query('SELECT pg_advisory_lock_shared($1::bigint)', [owner])
      return client
    })()
    connection = opening
    opening.catch(() => {
      forget()
      client.end().catch(() => {})
    })
    return opening
  }

  /** @param {{ query: import('pg').Pool['query'] }} database @param {Payout} payout @param {string} condition */
  const update = (database, { id, status, txID, error }, condition) =>
    database.query(
      `UPDATE tronergy_payouts
       SET status = CASE WHEN $3 = 'failed' AND tx_id IS NOT NULL THEN 'check' ELSE $3 END,
         tx_id = COALESCE(tx_id, $4), error = $5, updated_at = now()
       WHERE id = $1 AND owner = $2 AND ${condition}`,
      [id, owner, status, txID ?? null, error ?? null],
    )
  const insert = (/** @type {Payout} */ { id, recipient, amount, status, txID, error }, /** @type {number} */ by) =>
    pool.query(
      `INSERT INTO tronergy_payouts (id, sender, recipient, amount, status, tx_id, error, owner)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
      [id, sender, recipient, amount, status, txID ?? null, error ?? null, by],
    )
  const toPayout = (/** @type {Record<string, string | null>} */ row) =>
    /** @type {Payout} */ (Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)))

  await pool.query(TABLE)
  // Payouts from the time before DATABASE_URL was set. Without them the table would allow each one a second time.
  const oldFiles = await readdir(oldFolder).catch((error) => {
    if (codeOf(error) === 'ENOENT') return /** @type {string[]} */ ([])
    throw error
  })
  for (const name of oldFiles) {
    if (name.endsWith('.json')) await insert(JSON.parse(await readFile(join(oldFolder, name), 'utf8')), 0)
  }

  return {
    async create(payout) {
      await connect()
      return (await insert(payout, owner)).rowCount === 1
    },
    async read(id) {
      const { rows } = await pool.query(`SELECT ${COLUMNS} FROM tronergy_payouts WHERE id = $1`, [id])
      return rows[0] && toPayout(rows[0])
    },
    async save(payout) {
      await update(pool, payout, UNFINISHED)
    },
    async whileLocked(task) {
      const client = await connect()
      const key = [sender]
      try {
        while (true) {
          const { rows } = await client.query('SELECT pg_try_advisory_lock(7265002, hashtext($1)) AS locked', key)
          if (rows[0].locked) break
          await sleep(250)
        }
        // Goes through the connection that holds the lock, so it fails when the lock is lost. It also fails when
        // another server took the payout over. In both cases the caller must not broadcast.
        return await task(async (payout) => {
          const saved = await update(client, payout, `status = 'started' AND tx_id IS NULL`).catch(() => undefined)
          if (saved?.rowCount !== 1) throw Object.assign(new Error('Nothing was sent'), { code: 'LOCK_LOST' })
        })
      } finally {
        await client
          .query('SELECT pg_advisory_unlock(7265002, hashtext($1))', key)
          .catch(() => client.end().catch(() => {}))
      }
    },
    async takeOver(isActive) {
      await connect()
      // A payout is active before its row exists. So ask only after reading the rows: a list from before the query
      // could miss a payout that arrived in between, and this server would stop its own work.
      const own = await pool.query(`SELECT id FROM tronergy_payouts WHERE owner = $1 AND ${UNFINISHED}`, [owner])
      const left = own.rows.map(({ id }) => id).filter((id) => !isActive(id))
      const { rows } = await pool.query(
        `UPDATE tronergy_payouts
         SET owner = $1, updated_at = now(),
           status = CASE WHEN tx_id IS NULL THEN 'check' ELSE status END,
           error = CASE WHEN tx_id IS NULL THEN 'STOPPED' ELSE error END
         WHERE ${UNFINISHED} AND CASE WHEN owner = $1 THEN id = ANY ($2::uuid[]) ELSE pg_try_advisory_xact_lock(owner) END
         RETURNING ${COLUMNS}`,
        [owner, left],
      )
      return rows.map(toPayout)
    },
  }
}
