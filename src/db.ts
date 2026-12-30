import 'dotenv/config';
import pg from 'pg';
import { currentDemo, schemaName } from './scope.js';

const { Pool } = pg;

export const publicPool = new Pool({
   connectionString: process.env.DATABASE_URL,
});

// Direct Postgres connections only. Every visitor pool has a fixed search path,
// with no public fallback, including when a request uses a transaction.
const stores = new Map<string, pg.Pool>();
function activePool() {
   const id = currentDemo();
   if (!id) return publicPool;
   let store = stores.get(id);
   if (!store) {
      const schema = schemaName(id);
      store = new Pool({
         connectionString: process.env.DATABASE_URL, max: 2, idleTimeoutMillis: 5000,
         onConnect: async client => { await client.query(`SET search_path TO ${schema}`); }
      });
      stores.set(id, store);
   }
   return store;
}
export async function closeStore(id: string) {
   const store = stores.get(id);
   stores.delete(id);
   await store?.end();
}
export const pool = {
   query: (text: string, values?: unknown[]) => activePool().query(text, values),
   connect: () => activePool().connect(),
   end: async () => {
      await Promise.all([...stores.keys()].map(closeStore));
      await publicPool.end();
   },
};

export const schema = `
      CREATE TABLE IF NOT EXISTS users (
         id SERIAL PRIMARY KEY,
         email VARCHAR(255) UNIQUE NOT NULL,
         name VARCHAR(120) NOT NULL DEFAULT '',
         password_hash TEXT NOT NULL,
         role VARCHAR(20) NOT NULL DEFAULT 'customer',
         created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS password_resets (
         user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
         token_hash TEXT UNIQUE NOT NULL,
         expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE TABLE IF NOT EXISTS refresh_tokens (
         id SERIAL PRIMARY KEY,
         user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
         token_hash VARCHAR(64) NOT NULL UNIQUE,
         family_id UUID NOT NULL,
         is_revoked BOOLEAN DEFAULT FALSE,
         expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
         created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_refresh_tokens_hash ON refresh_tokens(token_hash);
      CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family ON refresh_tokens(family_id);


      CREATE TABLE IF NOT EXISTS categories (
         id SERIAL PRIMARY KEY,
         name VARCHAR NOT NULL,
         slug VARCHAR UNIQUE  NOT NULL
      );

      CREATE TABLE IF NOT EXISTS products (
         id SERIAL PRIMARY KEY,
         category_id INTEGER NOT NULL REFERENCES categories(id),
         name VARCHAR NOT NULL,
         description TEXT,
         price_cents INTEGER NOT NULL CHECK (price_cents > 0),
         stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
         image_url TEXT,
         deleted_at TIMESTAMPTZ,
         created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS carts (
         id SERIAL PRIMARY KEY,
         user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE,
         updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS cart_items (
         id SERIAL PRIMARY KEY,
         cart_id INTEGER REFERENCES carts(id) ON DELETE CASCADE,
         product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
         quantity INTEGER NOT NULL CHECK (quantity > 0),
         UNIQUE(cart_id, product_id)
      );

      CREATE TABLE IF NOT EXISTS orders (
         id SERIAL PRIMARY KEY,
         user_id INTEGER REFERENCES users(id),
         status VARCHAR(20) NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'paid', 'shipped', 'cancelled', 'delivered')),
         total_amount_cents INTEGER NOT NULL,
         payment_intent_id VARCHAR(255) UNIQUE,
         shipping_address JSONB,
         cancellation_reason VARCHAR(30),
         stripe_idempotency_key VARCHAR(255),
         reconciliation_required BOOLEAN NOT NULL DEFAULT FALSE,
         created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_orders_payment_intent ON orders(payment_intent_id);

      CREATE TABLE IF NOT EXISTS order_items (
         id SERIAL PRIMARY KEY,
         order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
         product_id INTEGER REFERENCES products(id),
         quantity INTEGER NOT NULL,
         unit_price_cents INTEGER NOT NULL,
         product_name TEXT
      );

      CREATE TABLE IF NOT EXISTS admin_audit_logs (
         id SERIAL PRIMARY KEY,
         admin_id INTEGER REFERENCES users(id),
         action VARCHAR(50) NOT NULL,
         entity_type VARCHAR(50) NOT NULL,
         entity_id INTEGER NOT NULL,
         old_value JSONB,
         new_value JSONB,
         created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
      CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
      CREATE INDEX IF NOT EXISTS idx_orders_pending_created
         ON orders (created_at) WHERE status = 'pending';
      CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
      CREATE INDEX IF NOT EXISTS idx_audit_entity ON admin_audit_logs (entity_type, entity_id, created_at DESC);
  `;

export async function initDb() {
   await publicPool.query(schema);
   if (process.env.DEMO_MODE === "true") {
      await publicPool.query(`CREATE TABLE IF NOT EXISTS public.demo_stores (
         id text PRIMARY KEY, expires_at timestamptz NOT NULL
      ); CREATE TABLE IF NOT EXISTS public.demo_images (
         store_id text REFERENCES public.demo_stores(id) ON DELETE CASCADE, asset text PRIMARY KEY,
         slot integer NOT NULL, UNIQUE(store_id,slot)
      )`);
   }
   console.log('Postgres schema verified and ready.');
}

