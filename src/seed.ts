import { pool } from './db.js';
import { faker } from '@faker-js/faker';

async function seed() {
  console.log('🌱 Starting database seed...');

  try {
    // 1. Insert Categories
    const categories = ['Electronics', 'Apparel', 'Home & Kitchen', 'Books'];
    const categoryIds: number[] = [];

    for (const catName of categories) {
      const slug = catName.toLowerCase().replace(/[^a-z0-9]/g, '-');
      const res = await pool.query(
        `INSERT INTO categories (name, slug) 
         VALUES ($1, $2) 
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name 
         RETURNING id`,
        [catName, slug]
      );
      categoryIds.push(res.rows[0].id);
    }

    // 2. Insert Products
    const productCount = 20;
    for (let i = 0; i < productCount; i++) {
      const categoryId = faker.helpers.arrayElement(categoryIds);
      const name = faker.commerce.productName();
      const description = faker.commerce.productDescription();
      const priceCents = faker.number.int({ min: 500, max: 50000 }); // $5.00 to $500.00
      const stockQuantity = faker.number.int({ min: 0, max: 150 });

      await pool.query(
        `INSERT INTO products (category_id, name, description, price_cents, stock_quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [categoryId, name, description, priceCents, stockQuantity]
      );
    }

    console.log(`✅ Successfully seeded ${categories.length} categories and ${productCount} products.`);
  } catch (error) {
    console.error('❌ Seeding failed:', error);
  } finally {
    await pool.end();
  }
}

seed();