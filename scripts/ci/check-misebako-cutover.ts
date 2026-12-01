import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'

const connection = new URL(process.env.TEST_DATABASE_URL ?? '')
if (!connection.pathname.endsWith('_test')) throw new Error('Use a dedicated _test database')
const schema = `test_cutover_${randomUUID().replaceAll('-', '')}`
connection.searchParams.delete('schema')
const client = new Client({ connectionString: connection.toString() })
connection.searchParams.set('schema', schema)
const baseline = execFileSync(
  'git',
  ['show', '8e3d6332953bea143ad7662af0eb414b6193dd56:prisma/init.sql'],
  { encoding: 'utf8' },
)

function run(script: string, expectedStatus: number, message: RegExp, archived = false) {
  const result = spawnSync(process.execPath, [`scripts/${script}.ts`], {
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: connection.toString(),
      PGOPTIONS: archived ? '-c store.archived_legacy_assets=yes' : '',
    },
  })
  const output = result.stdout + result.stderr
  assert.equal(result.status, expectedStatus, output)
  assert.match(output, message)
}

await client.connect()
try {
  await client.query(`CREATE SCHEMA "${schema}"`)
  await client.query(`SET search_path = "${schema}"`)
  await client.query(baseline)
  await client.query(`
    INSERT INTO products (id, name, subtitle, description, price, features, plan, upgrade, pricing_mode, pricing, rounding_step)
      VALUES ('old-sku', 'Historical plan', '', '', 100, '[]', 'plus', false, 'fixed', NULL, 100),
        ('old-upgrade', 'Historical upgrade', '', '', 120, '[]', 'pro5', true, 'markup', '{"markupBps":300}', 10);
    INSERT INTO settings (id, body) VALUES (1,
      '{"brandName":"Historical shop","paymentLimits":{"alipay":{"min":1,"max":1000}},"upgradePricing":{"markupBps":500},"manualInventoryRelease":true}');
    INSERT INTO quotes (id, browser_digest, product_id, email, amount, expires_at, pricing_snapshot)
      VALUES ('used', 'browser', 'old-upgrade', 'test@example.com', 100, now(), '{"costFloor":97}'),
        ('open', 'browser', 'old-sku', 'test@example.com', 100, now() + interval '1 hour', NULL);
    INSERT INTO orders (id, quote_id, product_id, product_name, email, status, amount, list_amount,
        external_amount, channel, provider, rate_bps, settlement_days, first_order_only)
      VALUES ('historical', 'used', 'old-upgrade', 'Historical upgrade', 'test@example.com', 'processing', 100, 100,
        100, 'alipay', 'xorpay', 0, 7, false);
    INSERT INTO inventory (id, product_id, code, fingerprint) VALUES ('asset', 'old-sku', 'fixture', 'fixture');
  `)
  run('migrate', 1, /reconcile outstanding purchases/, true)
  assert.equal(
    (await client.query('SELECT max(version) AS version FROM schema_version')).rows[0].version,
    4,
  )
  await client.query("UPDATE orders SET status='completed' WHERE id='historical'")
  run('migrate', 1, /Unspent legacy assets remain/)
  assert.equal(
    (await client.query('SELECT count(*)::int AS count FROM inventory')).rows[0].count,
    1,
  )
  assert.deepEqual(
    (await client.query("SELECT pricing_mode, pricing FROM products WHERE id='old-upgrade'"))
      .rows[0],
    { pricing_mode: 'markup', pricing: { markupBps: 300 } },
  )
  run('migrate', 0, /Applied 0005_misebako_direct/, true)
  run('migrate', 0, /0 applied, 5 already applied/)
  run('verify-database', 0, /Database verified/)
  assert.deepEqual(
    (
      await client.query(
        'SELECT quote_id, product_id, product_name, amount, status, upstream_order_id FROM orders',
      )
    ).rows,
    [
      {
        quote_id: 'used',
        product_id: 'old-upgrade',
        product_name: 'Historical upgrade',
        amount: 100,
        status: 'completed',
        upstream_order_id: null,
      },
    ],
  )
  assert.equal(
    (await client.query("SELECT status FROM quotes WHERE id='open'")).rows[0].status,
    'expired',
  )
  assert.deepEqual(
    (await client.query("SELECT amount, pricing_snapshot FROM quotes WHERE id='used'")).rows[0],
    { amount: 100, pricing_snapshot: { costFloor: 97 } },
  )
  assert.deepEqual(
    (
      await client.query(
        'SELECT id, enabled, price, pricing_mode, rounding_step FROM products ORDER BY id',
      )
    ).rows,
    [
      { id: 'old-sku', enabled: false, price: 100, pricing_mode: 'fixed', rounding_step: 100 },
      { id: 'old-upgrade', enabled: false, price: 120, pricing_mode: 'input', rounding_step: 10 },
    ],
  )
  assert.deepEqual((await client.query('SELECT body FROM settings WHERE id=1')).rows[0].body, {
    brandName: 'Historical shop',
    paymentLimits: { alipay: { min: 1, max: 1000 } },
  })
  await assert.rejects(
    client.query("UPDATE products SET pricing_mode='markup' WHERE id='old-upgrade'"),
    {
      code: '23514',
      constraint: 'products_pricing_mode_check',
    },
  )
  console.log(
    'Verified cutover guards, v0.2.2 pricing retirement, historical orders and the current database contract.',
  )
} finally {
  try {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
  } finally {
    await client.end()
  }
}
