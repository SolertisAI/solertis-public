'use strict';

const { BoundedLruMap } = require('../lib/boundedLruMap');

const MINUTE_BUCKET_MAX_SIZE = 5000;
const MINUTE_BUCKET_TTL_MS = 2 * 60 * 1000;
const DAILY_BUCKET_MAX_SIZE = 5000;
const DAILY_BUCKET_TTL_MS = 26 * 60 * 60 * 1000;

class BaseRateLimiter {
  async checkLimit(key, limits) {
    throw new Error('Method checkLimit() must be implemented');
  }
}

class MemoryRateLimiter extends BaseRateLimiter {
  constructor() {
    super();
    this._counters = new BoundedLruMap({
      maxSize: MINUTE_BUCKET_MAX_SIZE,
      ttlMs: MINUTE_BUCKET_TTL_MS,
    });
    this._daily = new BoundedLruMap({
      maxSize: DAILY_BUCKET_MAX_SIZE,
      ttlMs: DAILY_BUCKET_TTL_MS,
    });
  }

  async checkLimit(key, limits) {
    const now = Date.now();
    const minuteKey = `${key}:minute:${Math.floor(now / 60000)}`;

    const current = this._counters.get(minuteKey) || 0;
    if (current >= limits.perMinute) {
      const err = new Error(`Rate limit exceeded: ${limits.perMinute} calls/min`);
      err.statusCode = 429;
      throw err;
    }
    this._counters.set(minuteKey, current + 1);

    const dayKey = `${key}:day:${new Date().toISOString().slice(0, 10)}`;
    const daily = this._daily.get(dayKey) || 0;
    if (daily >= limits.perDay) {
      const err = new Error(`Daily rate limit exceeded: ${limits.perDay} calls/day`);
      err.statusCode = 429;
      throw err;
    }
    this._daily.set(dayKey, daily + 1);
  }
}

class RedisRateLimiter extends BaseRateLimiter {
  constructor(redisClient) {
    super();
    this._redis = redisClient;
  }

  async checkLimit(key, limits) {
    const now = Date.now();
    const minuteKey = `ratelimit:${key}:minute:${Math.floor(now / 60000)}`;
    const dayKey = `ratelimit:${key}:day:${new Date().toISOString().slice(0, 10)}`;

    const [minuteCount, dayCount] = await Promise.all([
      this._redis.incr(minuteKey),
      this._redis.incr(dayKey),
    ]);

    if (minuteCount === 1) await this._redis.expire(minuteKey, 60);
    if (dayCount === 1) await this._redis.expire(dayKey, 86400);

    if (minuteCount > limits.perMinute) {
      const err = new Error(`Rate limit exceeded: ${limits.perMinute} calls/min`);
      err.statusCode = 429;
      throw err;
    }
    if (dayCount > limits.perDay) {
      const err = new Error(`Daily rate limit exceeded: ${limits.perDay} calls/day`);
      err.statusCode = 429;
      throw err;
    }
  }
}

module.exports = { BaseRateLimiter, MemoryRateLimiter, RedisRateLimiter };
