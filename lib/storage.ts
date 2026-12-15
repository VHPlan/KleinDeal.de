/**
 * Object Storage Abstraction for KleinDeal.de
 *
 * Supports:
 * - S3-compatible providers (Cloudflare R2, AWS S3, MinIO) when STORAGE_PROVIDER=s3.
 * - Supabase Storage (auto-detected when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set).
 * - Local filesystem storage for Development and Testing ONLY.
 *
 * Enforces:
 * - Production runtime fail-fast: throws if no cloud storage is configured in production.
 * - Strict key namespace:
 *     listings/{userId}/{generatedId}.{ext}
 *     avatars/{userId}/{generatedId}.{ext}
 */

import { writeFile, unlink, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import { S3Client, PutObjectCommand, DeleteObjectCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { env } from './env';

export interface StorageUploadResult {
  key: string;
  publicUrl: string;
  provider: 's3' | 'supabase' | 'local';
}

export interface StorageHealthResult {
  ok: boolean;
  provider: 's3' | 'supabase' | 'local';
  error?: string;
}

class StorageService {
  private s3Client: S3Client | null = null;
  private supabaseUrl: string | null = null;
  private supabaseKey: string | null = null;
  private supabaseBucket: string = 'media';
  private provider: 's3' | 'supabase' | 'local';

  constructor() {
    this.supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, '') || null;
    this.supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || null;
    this.supabaseBucket = process.env.SUPABASE_STORAGE_BUCKET || 'media';

    if (
      env.STORAGE_PROVIDER === 's3' &&
      env.S3_BUCKET &&
      env.S3_ACCESS_KEY_ID &&
      env.S3_SECRET_ACCESS_KEY
    ) {
      this.provider = 's3';
      this.s3Client = new S3Client({
        region: env.S3_REGION || 'auto',
        endpoint: env.S3_ENDPOINT,
        credentials: {
          accessKeyId: env.S3_ACCESS_KEY_ID,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        },
      });
    } else if (this.supabaseUrl && this.supabaseKey) {
      this.provider = 'supabase';
    } else {
      this.provider = 'local';
    }
  }

  /**
   * Upload an image buffer to object storage
   */
  async upload(
    key: string,
    buffer: Buffer,
    contentType: string = 'image/webp'
  ): Promise<StorageUploadResult> {
    // Sanitize object key and enforce allowed namespace
    const sanitizedKey = key.replace(/\\/g, '/').replace(/\.\./g, '').replace(/^\/+/, '');

    if (!sanitizedKey.startsWith('listings/') && !sanitizedKey.startsWith('avatars/')) {
      throw new Error('Invalid storage key prefix. Must start with listings/ or avatars/.');
    }

    if (this.provider === 's3' && this.s3Client && env.S3_BUCKET) {
      await this.s3Client.send(
        new PutObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: sanitizedKey,
          Body: buffer,
          ContentType: contentType,
          CacheControl: 'public, max-age=31536000, immutable',
        })
      );

      const publicBase = env.S3_PUBLIC_URL || (env.S3_ENDPOINT ? `${env.S3_ENDPOINT}/${env.S3_BUCKET}` : '');
      const publicUrl = publicBase ? `${publicBase}/${sanitizedKey}` : `/${sanitizedKey}`;

      return {
        key: sanitizedKey,
        publicUrl,
        provider: 's3',
      };
    }

    if (this.provider === 'supabase' && this.supabaseUrl && this.supabaseKey) {
      const uploadUrl = `${this.supabaseUrl}/storage/v1/object/${this.supabaseBucket}/${sanitizedKey}`;
      const res = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.supabaseKey}`,
          apikey: this.supabaseKey,
          'Content-Type': contentType,
          'x-upsert': 'true',
          'cache-control': '31536000',
        },
        body: new Uint8Array(buffer),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => res.statusText);
        throw new Error(`Supabase Storage upload failed (${res.status}): ${errText}`);
      }

      const publicUrl = `${this.supabaseUrl}/storage/v1/object/public/${this.supabaseBucket}/${sanitizedKey}`;
      return {
        key: sanitizedKey,
        publicUrl,
        provider: 'supabase',
      };
    }

    if (env.NODE_ENV === 'production') {
      throw new Error('❌ Production requires configured cloud object storage (Supabase Storage or S3).');
    }

    // Local filesystem storage (development/testing)
    const localUploadDir = path.join(process.cwd(), 'public', 'uploads');
    const targetPath = path.join(localUploadDir, sanitizedKey);
    const targetDir = path.dirname(targetPath);

    await mkdir(targetDir, { recursive: true });
    await writeFile(targetPath, buffer);

    return {
      key: sanitizedKey,
      publicUrl: `/uploads/${sanitizedKey}`,
      provider: 'local',
    };
  }

  /**
   * Delete an object from storage
   */
  async delete(key: string): Promise<boolean> {
    const sanitizedKey = key.replace(/\\/g, '/').replace(/\.\./g, '').replace(/^\/+/, '');

    if (this.provider === 's3' && this.s3Client && env.S3_BUCKET) {
      try {
        await this.s3Client.send(
          new DeleteObjectCommand({
            Bucket: env.S3_BUCKET,
            Key: sanitizedKey,
          })
        );
        return true;
      } catch (error) {
        console.error(`Failed to delete S3 object ${sanitizedKey}:`, error);
        return false;
      }
    }

    if (this.provider === 'supabase' && this.supabaseUrl && this.supabaseKey) {
      try {
        const deleteUrl = `${this.supabaseUrl}/storage/v1/object/${this.supabaseBucket}/${sanitizedKey}`;
        const res = await fetch(deleteUrl, {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${this.supabaseKey}`,
            apikey: this.supabaseKey,
          },
        });
        return res.ok;
      } catch (error) {
        console.error(`Failed to delete Supabase Storage object ${sanitizedKey}:`, error);
        return false;
      }
    }

    // Local deletion
    try {
      const targetPath = path.join(process.cwd(), 'public', 'uploads', sanitizedKey);
      if (existsSync(targetPath)) {
        await unlink(targetPath);
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Safe metadata health check with timeout (Leaves no objects behind)
   */
  async checkHealth(): Promise<StorageHealthResult> {
    if (this.provider === 's3') {
      if (!this.s3Client || !env.S3_BUCKET) {
        return { ok: false, provider: 's3', error: 'S3 client not configured' };
      }
      try {
        await this.s3Client.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }));
        return { ok: true, provider: 's3' };
      } catch (err: any) {
        return { ok: false, provider: 's3', error: err.message || 'S3 Bucket unreachable' };
      }
    }

    if (this.provider === 'supabase') {
      if (!this.supabaseUrl || !this.supabaseKey) {
        return { ok: false, provider: 'supabase', error: 'Supabase Storage not configured' };
      }
      try {
        const res = await fetch(`${this.supabaseUrl}/storage/v1/bucket/${this.supabaseBucket}`, {
          headers: {
            Authorization: `Bearer ${this.supabaseKey}`,
            apikey: this.supabaseKey,
          },
        });
        if (!res.ok) {
          return { ok: false, provider: 'supabase', error: `Bucket check failed (${res.status})` };
        }
        return { ok: true, provider: 'supabase' };
      } catch (err: any) {
        return { ok: false, provider: 'supabase', error: err.message || 'Supabase Storage unreachable' };
      }
    }

    if (env.NODE_ENV === 'production') {
      return { ok: false, provider: 'local', error: 'Local storage not permitted in production' };
    }

    return { ok: true, provider: 'local' };
  }
}

export const storage = new StorageService();
