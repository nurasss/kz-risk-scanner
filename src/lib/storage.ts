import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

function getS3Config() {
  const endpoint = process.env.S3_ENDPOINT;
  const bucket = process.env.S3_BUCKET;
  const accessKeyId = process.env.S3_ACCESS_KEY;
  const secretAccessKey = process.env.S3_SECRET_KEY;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return {
    endpoint,
    bucket,
    region: process.env.S3_REGION || 'kz-astana-1',
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
    credentials: { accessKeyId, secretAccessKey },
  };
}

let s3Client: S3Client | null = null;

function getClient(): { client: S3Client; bucket: string } | null {
  const cfg = getS3Config();
  if (!cfg) return null;
  if (!s3Client) {
    s3Client = new S3Client({
      endpoint: cfg.endpoint,
      region: cfg.region,
      forcePathStyle: cfg.forcePathStyle,
      credentials: cfg.credentials,
    });
  }
  return { client: s3Client, bucket: cfg.bucket };
}

function getLocalStorageDir(): string {
  return process.env.STORAGE_DIR || path.join(process.cwd(), '.storage', 'screenshots');
}

export async function saveScreenshot(key: string, data: Buffer): Promise<string> {
  const safeKey = key.replace(/[^a-zA-Z0-9._/-]/g, '_');
  const s3 = getClient();
  if (s3) {
    await s3.client.send(
      new PutObjectCommand({
        Bucket: s3.bucket,
        Key: safeKey,
        Body: data,
        ContentType: 'image/png',
      })
    );
    return safeKey;
  }

  const baseDir = getLocalStorageDir();
  const fullPath = path.join(baseDir, safeKey);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, data);
  return safeKey;
}

export async function getScreenshot(key: string): Promise<Buffer | null> {
  const safeKey = key.replace(/\.\./g, '').replace(/^\/+/, '');
  const s3 = getClient();
  if (s3) {
    try {
      const resp = await s3.client.send(
        new GetObjectCommand({ Bucket: s3.bucket, Key: safeKey })
      );
      if (!resp.Body) return null;
      const bytes = await resp.Body.transformToByteArray();
      return Buffer.from(bytes);
    } catch {
      return null;
    }
  }

  const baseDir = path.resolve(getLocalStorageDir());
  const fullPath = path.resolve(baseDir, safeKey);
  if (!fullPath.startsWith(baseDir + path.sep)) return null;
  try {
    return await fs.readFile(fullPath);
  } catch {
    return null;
  }
}

export async function deleteScreenshot(key: string): Promise<void> {
  const safeKey = key.replace(/\.\./g, '').replace(/^\/+/, '');
  const s3 = getClient();
  if (s3) {
    try {
      await s3.client.send(new DeleteObjectCommand({ Bucket: s3.bucket, Key: safeKey }));
    } catch {
      // ignore missing object
    }
    return;
  }

  const baseDir = path.resolve(getLocalStorageDir());
  const fullPath = path.resolve(baseDir, safeKey);
  if (!fullPath.startsWith(baseDir + path.sep)) return;
  try {
    await fs.unlink(fullPath);
  } catch {
    // ignore missing file
  }
}
