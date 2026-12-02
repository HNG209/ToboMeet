import { Injectable } from "@nestjs/common";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

@Injectable()
export class R2StorageService {
  private readonly s3Client: S3Client;
  private readonly bucketName: string;

  constructor() {
    this.bucketName = process.env.R2_BUCKET_NAME || "tobomeet";
    this.s3Client = new S3Client({
      region: "auto",
      endpoint: process.env.R2_ENDPOINT_URL,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID || "",
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || "",
      },
      forcePathStyle: true,
    });
  }

  getBucketName(): string {
    return this.bucketName;
  }

  getPublicUrl(key: string): string {
    const cleanKey = key.replace(/^\/+/, "");
    const r2PublicUrl = (process.env.R2_PUBLIC_URL || "").replace(/\/$/, "");
    if (r2PublicUrl) {
      return `${r2PublicUrl}/${cleanKey}`;
    }
    const endpoint = (process.env.R2_ENDPOINT_URL || "").replace(/\/$/, "");
    return `${endpoint}/${this.bucketName}/${cleanKey}`;
  }

  /**
   * Tạo presigned PUT URL upload trực tiếp lên Cloudflare R2 (bucket tobomeet)
   */
  async createPresignedUploadUrl(
    key: string,
    options?: { contentType?: string; expiresIn?: number },
  ): Promise<{ signedUrl: string; publicUrl: string; key: string }> {
    const cleanKey = key.replace(/^\/+/, "");
    const command = new PutObjectCommand({
      Bucket: this.bucketName,
      Key: cleanKey,
      ...(options?.contentType ? { ContentType: options.contentType } : {}),
    });

    const signedUrl = await getSignedUrl(this.s3Client, command, {
      expiresIn: options?.expiresIn ?? 3600,
    });

    return {
      signedUrl,
      publicUrl: this.getPublicUrl(cleanKey),
      key: cleanKey,
    };
  }

  /**
   * Tạo presigned GET URL để xem hoặc tải xuống file từ Cloudflare R2
   */
  async createPresignedDownloadUrl(
    key: string,
    expiresIn = 60,
    downloadFileName?: string,
  ): Promise<string> {
    const cleanKey = key.replace(/^\/+/, "");
    const safeAsciiName = downloadFileName
      ? downloadFileName.replace(/["\\\r\n]/g, "_")
      : undefined;

    const command = new GetObjectCommand({
      Bucket: this.bucketName,
      Key: cleanKey,
      ...(downloadFileName
        ? {
            ResponseContentDisposition: `attachment; filename="${safeAsciiName}"; filename*=UTF-8''${encodeURIComponent(downloadFileName)}`,
          }
        : {}),
    });

    return getSignedUrl(this.s3Client, command, { expiresIn });
  }

  /**
   * Xóa object trên Cloudflare R2
   */
  async deleteObject(key: string): Promise<void> {
    const cleanKey = key.replace(/^\/+/, "");
    await this.s3Client.send(
      new DeleteObjectCommand({
        Bucket: this.bucketName,
        Key: cleanKey,
      }),
    );
  }

  /**
   * Tải toàn bộ nội dung object dưới dạng Buffer (dùng để nén ZIP)
   */
  async getObjectBuffer(key: string): Promise<Buffer> {
    const cleanKey = key.replace(/^\/+/, "");
    const response = await this.s3Client.send(
      new GetObjectCommand({
        Bucket: this.bucketName,
        Key: cleanKey,
      }),
    );
    if (!response.Body) {
      throw new Error(`Empty response body for R2 object: ${cleanKey}`);
    }
    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  }
}

