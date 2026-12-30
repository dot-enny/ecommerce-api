import { Redis } from 'ioredis';
import 'dotenv/config';

export const redis = process.env.REDIS_URL
 ? new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 3 })
 : new Redis({
  host: process.env.REDIS_HOST || 'localhost',
  port: Number(process.env.REDIS_PORT) || 6379,
  maxRetriesPerRequest: 3,
});

redis.on('connect', () => {
  console.log('Redis client connected successfully.');
});

redis.on('error', (err) => {
  console.error('Redis connection error:', err);
});
