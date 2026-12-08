import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";
import * as crypto from "crypto";

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis | null = null;
  private isConnected = false;
  /** Fallback lock trong bộ nhớ khi Redis chưa sẵn sàng */
  private readonly localLocks = new Map<
    string,
    { token: string; expiresAt: number }
  >();

  constructor(private readonly configService: ConfigService) {}

  onModuleInit() {
    const host = this.configService.get<string>("REDIS_HOST", "localhost");
    const port = parseInt(
      this.configService.get<string>("REDIS_PORT", "6379"),
      10,
    );
    const password = this.configService.get<string>("REDIS_PASSWORD", undefined);

    try {
      this.client = new Redis({
        host,
        port,
        password: password || undefined,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false, // Không giữ hàng đợi treo khi Redis ngắt kết nối
        lazyConnect: true,
        connectTimeout: 5000,
        retryStrategy: (times) => {
          if (times > 3) {
            // Giới hạn retry để không spam console khi môi trường dev không có Redis
            return null;
          }
          return Math.min(times * 1000, 3000);
        },
      });

      this.client.on("connect", () => {
        this.isConnected = true;
        this.logger.log(`[Redis] Connected successfully to ${host}:${port}`);
      });

      this.client.on("ready", () => {
        this.isConnected = true;
      });

      this.client.on("error", (err) => {
        this.isConnected = false;
        // Ghi nhận cảnh báo nhẹ nhàng, không để sập tiến trình Node.js
        this.logger.warn(`[Redis] Connection warning: ${err.message}`);
      });

      this.client.on("close", () => {
        this.isConnected = false;
      });

      // Kết nối bất đồng bộ không chặn luồng khởi động
      this.client.connect().catch((err) => {
        this.logger.warn(
          `[Redis] Initial connection failed (${err.message}). Running in DB fallback mode.`,
        );
      });
    } catch (err: any) {
      this.logger.warn(
        `[Redis] Failed to initialize Redis client: ${err?.message || err}`,
      );
    }
  }

  async onModuleDestroy() {
    if (this.client) {
      try {
        await this.client.quit();
      } catch {}
    }
  }

  /**
   * Kiểm tra Redis có đang sẵn sàng hoạt động hay không
   */
  get isReady(): boolean {
    return (
      this.isConnected &&
      this.client !== null &&
      this.client.status === "ready"
    );
  }

  /**
   * Lấy instance Redis client thô nếu cần chạy pipeline/multi phức tạp
   */
  getClient(): Redis | null {
    return this.client;
  }

  async get(key: string): Promise<string | null> {
    if (!this.isReady || !this.client) return null;
    try {
      return await this.client.get(key);
    } catch (err: any) {
      this.logger.warn(`[Redis] get error for key ${key}: ${err.message}`);
      return null;
    }
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (!this.isReady || !this.client) return;
    try {
      if (ttlSeconds && ttlSeconds > 0) {
        await this.client.set(key, value, "EX", ttlSeconds);
      } else {
        await this.client.set(key, value);
      }
    } catch (err: any) {
      this.logger.warn(`[Redis] set error for key ${key}: ${err.message}`);
    }
  }

  async del(keys: string | string[]): Promise<number> {
    if (!this.isReady || !this.client) return 0;
    try {
      const keysArray = Array.isArray(keys) ? keys : [keys];
      if (keysArray.length === 0) return 0;
      return await this.client.del(...keysArray);
    } catch (err: any) {
      this.logger.warn(`[Redis] del error: ${err.message}`);
      return 0;
    }
  }

  /**
   * Đọc và xóa nguyên tử 1 key (dùng cho mã xác thực 1 lần - one-time code).
   * Tự động fallback sang pipeline MULTI/GET/DEL nếu Redis server < 6.2 chưa hỗ trợ GETDEL.
   */
  async getdel(key: string): Promise<string | null> {
    if (!this.isReady || !this.client) return null;
    try {
      return await this.client.getdel(key);
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (msg.toLowerCase().includes("unknown command")) {
        try {
          const results = await this.client.multi().get(key).del(key).exec();
          const val = results?.[0]?.[1];
          return typeof val === "string" ? val : null;
        } catch (multiErr: any) {
          this.logger.warn(
            `[Redis] multi get/del fallback error for key ${key}: ${multiErr.message}`,
          );
          return null;
        }
      }
      this.logger.warn(`[Redis] getdel error for key ${key}: ${msg}`);
      return null;
    }
  }

  async hget(key: string, field: string): Promise<string | null> {
    if (!this.isReady || !this.client) return null;
    try {
      return await this.client.hget(key, field);
    } catch (err: any) {
      this.logger.warn(`[Redis] hget error for ${key}.${field}: ${err.message}`);
      return null;
    }
  }

  async hset(key: string, field: string, value: string): Promise<number> {
    if (!this.isReady || !this.client) return 0;
    try {
      return await this.client.hset(key, field, value);
    } catch (err: any) {
      this.logger.warn(`[Redis] hset error for ${key}.${field}: ${err.message}`);
      return 0;
    }
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    if (!this.isReady || !this.client) return {};
    try {
      return await this.client.hgetall(key);
    } catch (err: any) {
      this.logger.warn(`[Redis] hgetall error for ${key}: ${err.message}`);
      return {};
    }
  }

  /**
   * Tăng/Giảm nguyên tử bộ đếm trong Hash (In-Memory Atomic Counter)
   */
  async hincrby(
    key: string,
    field: string,
    increment: number,
  ): Promise<number | null> {
    if (!this.isReady || !this.client) return null;
    try {
      return await this.client.hincrby(key, field, increment);
    } catch (err: any) {
      this.logger.warn(`[Redis] hincrby error for ${key}.${field}: ${err.message}`);
      return null;
    }
  }

  async expire(key: string, seconds: number): Promise<boolean> {
    if (!this.isReady || !this.client) return false;
    try {
      return (await this.client.expire(key, seconds)) === 1;
    } catch (err: any) {
      this.logger.warn(`[Redis] expire error for ${key}: ${err.message}`);
      return false;
    }
  }

  /**
   * Giữ distributed lock nguyên tử theo key (SET NX PX), có fallback in-memory khi Redis tắt.
   */
  async acquireLock(
    key: string,
    ttlMs = 6000,
    waitTimeoutMs = 5000,
    retryIntervalMs = 50,
  ): Promise<string | null> {
    const token = crypto.randomUUID();
    const deadline = Date.now() + waitTimeoutMs;

    while (true) {
      if (this.isReady && this.client) {
        try {
          const res = await this.client.set(key, token, "PX", ttlMs, "NX");
          if (res === "OK") return token;
        } catch (err: any) {
          this.logger.warn(`[Redis] acquireLock error for ${key}: ${err.message}`);
          return null;
        }
      } else {
        const now = Date.now();
        const existing = this.localLocks.get(key);
        if (!existing || existing.expiresAt <= now) {
          this.localLocks.set(key, { token, expiresAt: now + ttlMs });
          return token;
        }
      }

      if (Date.now() >= deadline) {
        return null;
      }

      await new Promise((resolve) => setTimeout(resolve, retryIntervalMs));
    }
  }

  /**
   * Giải phóng distributed lock an toàn (chỉ xóa nếu đúng chủ sở hữu token).
   */
  async releaseLock(key: string, token: string | null): Promise<void> {
    if (!token) return;

    if (this.isReady && this.client) {
      try {
        const lua =
          'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';
        await this.client.eval(lua, 1, key, token);
        return;
      } catch (err: any) {
        this.logger.warn(`[Redis] releaseLock error for ${key}: ${err.message}`);
      }
    }

    const existing = this.localLocks.get(key);
    if (existing?.token === token) {
      this.localLocks.delete(key);
    }
  }
}

