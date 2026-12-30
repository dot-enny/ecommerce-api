/**
 * Development and isolated portfolio seed for the Plinth "Journal" storefront.
 *
 * Loads src/seed/journal-seed-data.json (the design handoff's demo data) into the
 * database named by DATABASE_URL. Development only upserts records by a
 * stable key (category slug, product id, user email, order id, audit id).
 *
 * Demo sign-ins (development only, never shown in the UI):
 *   shopper  sade.martins@example.com   / plinth-demo
 *   staff    adaeze.obi@plinth.example  / back-office-demo
 *
 * Product image_url values point at the frontend's public assets, so set
 * PLINTH_ASSET_BASE to the storefront origin (default http://localhost:3001).
 */
import 'dotenv/config';
import journal from './seed/journal-seed-data.json';
import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { initDb, pool, schema } from './db.js';
import { hashPassword } from './modules/auth/auth.utils.js';

const portfolio = process.argv.includes('--portfolio');
if (portfolio && (process.env.DEMO_MODE !== 'true' || !process.env.PLINTH_ASSET_BASE)) {
  throw new Error('Portfolio seed requires DEMO_MODE=true and PLINTH_ASSET_BASE.');
}
if (!portfolio && process.env.NODE_ENV === 'production') {
  console.error('seed-journal refuses to run with NODE_ENV=production.');
  process.exit(1);
}

type SeedAddress = {
  name: string; email: string; line1: string; line2: string;
  city: string; region: string; postal_code: string; country: string;
};
type SeedData = {
  seq: { order: number; audit: number; product: number };
  users: Record<string, Omit<SeedAddress, 'name' | 'email'> & { name: string; email: string }>;
  categories: { id: string; name: string; slug: string }[];
  products: {
    id: string; category_id: string; name: string; description: string;
    price_cents: number; stock_quantity: number; image: string; archived_at: number | null;
  }[];
  carts: Record<string, { product_id: string; quantity: number }[]>;
  orders: {
    id: string; user_id: string; status: string; created_at: number;
    total_amount_cents: number; shipping_address: SeedAddress;
    items: { product_id: string; product_name: string; quantity: number; unit_price_cents: number }[];
  }[];
  audit: {
    id: string; admin_id: string; action: string; target_type: string; target_id: string;
    old_value: number | string | null; new_value: number | string | null; note: string; timestamp: number;
  }[];
};

const data = journal as SeedData;

const ASSET_BASE = (process.env.PLINTH_ASSET_BASE ?? 'http://localhost:3001').replace(/\/$/, '');

const SHOPPER_PASSWORDS: Record<string, string> = { 'sade.martins@example.com': 'plinth-demo' };
const STAFF = [
  { key: 'adm_01', name: 'Adaeze Obi', email: 'adaeze.obi@plinth.example', password: 'back-office-demo' },
  { key: 'adm_02', name: 'Marcus Lindqvist', email: 'marcus.lindqvist@plinth.example' },
  { key: 'adm_03', name: 'Priya Raman', email: 'priya.raman@plinth.example' },
];

const COUNTRY_CODES: Record<string, string> = { 'United States': 'US' };
const numericId = (id: string) => Number(id.replace(/\D/g, ''));
const toDate = (ms: number) => new Date(ms).toISOString();

async function upsertUser(client: PoolClient, email: string, name: string, role: string, password?: string) {
  // Accounts without a demo password get an unguessable one: they exist for history only.
  const hash = portfolio ? "disabled" : await hashPassword(password ?? randomBytes(24).toString('hex'));
  const { rows: [row] } = await client.query(
    `INSERT INTO users (email, name, password_hash, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role,
       password_hash = CASE WHEN $5 THEN EXCLUDED.password_hash ELSE users.password_hash END
     RETURNING id`,
    [email, name, hash, role, password !== undefined]
  );
  return row.id as number;
}

/** Map the handoff's audit vocabulary onto the actions the API writes. */
function auditRow(entry: SeedData['audit'][number]) {
  const reason = entry.note.split(' ').slice(1).join(' ').toLowerCase();
  switch (entry.action) {
    case 'stock_adjustment': {
      const delta = Number(entry.new_value) - Number(entry.old_value);
      return {
        action: 'product.stock_adjusted',
        oldValue: { stock_quantity: entry.old_value },
        newValue: { stock_quantity: entry.new_value, delta, reason: reason.replace(/\s+/g, '_') },
      };
    }
    case 'price_update':
      return { action: 'product.updated', oldValue: { price_cents: entry.old_value }, newValue: { price_cents: entry.new_value } };
    case 'soft_delete':
      return { action: 'product.discontinued', oldValue: { deleted_at: null }, newValue: { deleted_at: toDate(entry.timestamp) } };
    case 'order_status_change':
      return {
        action: 'order.status_updated',
        oldValue: { status: entry.old_value },
        newValue: entry.note ? { status: entry.new_value, note: entry.note } : { status: entry.new_value },
      };
    default:
      throw new Error(`Unmapped audit action ${entry.action}`);
  }
}

async function seed() {
  if (portfolio) {
    const origin = new URL(ASSET_BASE);
    if (origin.protocol !== "https:" && !["localhost","127.0.0.1"].includes(origin.hostname)) {
      throw new Error("Portfolio images require an HTTPS base URL.");
    }
  }
  await initDb();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (portfolio) {
      // Only bootstrap a fresh public store. Never overwrite an existing catalogue.
      await client.query("LOCK TABLE users, products, categories, orders IN EXCLUSIVE MODE");
      const existing = await client.query("SELECT 1 FROM users UNION ALL SELECT 1 FROM products UNION ALL SELECT 1 FROM categories UNION ALL SELECT 1 FROM orders LIMIT 1");
      if (existing.rowCount) throw new Error("Portfolio seed requires a fresh, empty database.");
      await client.query("CREATE SCHEMA plinth_fixture; SET LOCAL search_path TO plinth_fixture");
      await client.query(schema);
    }
    const categoryIds = new Map<string, number>();
    for (const category of data.categories) {
      const { rows: [row] } = await client.query(
        `INSERT INTO categories (name, slug) VALUES ($1, $2)
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [category.name, category.slug]
      );
      categoryIds.set(category.id, row.id);
    }

    for (const product of data.products) {
      await client.query(
        `INSERT INTO products (id, category_id, name, description, price_cents, stock_quantity, image_url, deleted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET category_id = EXCLUDED.category_id, name = EXCLUDED.name,
           description = EXCLUDED.description, price_cents = EXCLUDED.price_cents,
           stock_quantity = EXCLUDED.stock_quantity, image_url = EXCLUDED.image_url,
           deleted_at = EXCLUDED.deleted_at`,
        [
          numericId(product.id), categoryIds.get(product.category_id), product.name, product.description,
          product.price_cents, product.stock_quantity, `${ASSET_BASE}/images/j-cut-${product.image}.webp`,
          product.archived_at ? toDate(product.archived_at) : null,
        ]
      );
    }

    if (portfolio) {
      await client.query(`INSERT INTO public.categories SELECT * FROM categories;
        INSERT INTO public.products SELECT * FROM products;
        SELECT setval('public.categories_id_seq', (SELECT max(id) FROM categories));
        SELECT setval('public.products_id_seq', (SELECT max(id) FROM products));`);
    }
    const userIds = new Map<string, number>();
    for (const [key, user] of Object.entries(data.users)) {
      userIds.set(key, await upsertUser(client, user.email, user.name, 'customer', SHOPPER_PASSWORDS[user.email]));
    }
    for (const staff of STAFF) {
      userIds.set(staff.key, await upsertUser(client, staff.email, staff.name, 'admin', staff.password));
    }

    for (const [userKey, lines] of Object.entries(data.carts)) {
      const { rows: [cart] } = await client.query(
        `INSERT INTO carts (user_id) VALUES ($1)
         ON CONFLICT (user_id) DO UPDATE SET updated_at = NOW() RETURNING id`,
        [userIds.get(userKey)]
      );
      await client.query('DELETE FROM cart_items WHERE cart_id = $1', [cart.id]);
      for (const line of lines) {
        await client.query(
          'INSERT INTO cart_items (cart_id, product_id, quantity) VALUES ($1, $2, $3)',
          [cart.id, numericId(line.product_id), line.quantity]
        );
      }
    }

    const orders = portfolio ? data.orders.filter(order => order.status !== "pending") : data.orders;
    for (const order of orders) {
      const orderId = numericId(order.id);
      const a = order.shipping_address;
      const shipping = {
        recipient_name: a.name, address_line_1: a.line1, address_line_2: a.line2 || null,
        city: a.city, region: a.region, postal_code: a.postal_code,
        country: COUNTRY_CODES[a.country] ?? 'US',
      };
      await client.query(
        `INSERT INTO orders (id, user_id, status, total_amount_cents, shipping_address, cancellation_reason, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
         ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id, status = EXCLUDED.status,
           total_amount_cents = EXCLUDED.total_amount_cents, shipping_address = EXCLUDED.shipping_address,
           cancellation_reason = EXCLUDED.cancellation_reason, created_at = EXCLUDED.created_at`,
        [
          orderId, userIds.get(order.user_id), order.status, order.total_amount_cents,
          JSON.stringify(shipping), order.status === 'cancelled' ? 'payment_timeout' : null, toDate(order.created_at),
        ]
      );
      // Prices stay frozen at what was paid, which may differ from today's price.
      await client.query('DELETE FROM order_items WHERE order_id = $1', [orderId]);
      for (const item of order.items) {
        await client.query(
          `INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents, product_name)
           VALUES ($1, $2, $3, $4, $5)`,
          [orderId, numericId(item.product_id), item.quantity, item.unit_price_cents, item.product_name]
        );
      }
    }

    // The audit log is append-only: existing rows are never rewritten.
    for (const entry of data.audit) {
      const { action, oldValue, newValue } = auditRow(entry);
      await client.query(
        `INSERT INTO admin_audit_logs (id, admin_id, action, entity_type, entity_id, old_value, new_value, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)
         ON CONFLICT (id) DO NOTHING`,
        [
          numericId(entry.id), userIds.get(entry.admin_id), action, entry.target_type,
          numericId(entry.target_id), JSON.stringify(oldValue), JSON.stringify(newValue), toDate(entry.timestamp),
        ]
      );
    }

    // Keep serial sequences ahead of the explicit ids so new rows continue the design's numbering.
    for (const [table, floor] of [['products', data.seq.product], ['orders', data.seq.order], ['admin_audit_logs', data.seq.audit]] as const) {
      await client.query(
        `SELECT setval(pg_get_serial_sequence($1, 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM ${table}), $2))`,
        [table, floor]
      );
    }

    await client.query('COMMIT');
    console.log(
      `Journal seed loaded: ${data.categories.length} categories, ${data.products.length} products, ` +
      `${userIds.size} users, ${orders.length} orders, ${data.audit.length} audit entries.`
    );
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Journal seed failed:', error);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

seed();
