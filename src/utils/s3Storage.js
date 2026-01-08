import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Readable } from "stream";

// Initialize S3 client
const s3Client = new S3Client({
    region: process.env.AWS_REGION || "us-east-1",
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
    }
});

const BUCKET_NAME = process.env.AWS_S3_BUCKET_NAME;

/**
 * Upload file to S3
 * @param {Buffer|Stream} fileData - File data
 * @param {string} fileName - File name (will be prefixed with timestamp)
 * @returns {Promise<string>} S3 key (path) of uploaded file
 */
export async function uploadToS3(fileData, fileName) {
    if (!BUCKET_NAME) {
        throw new Error("AWS_S3_BUCKET_NAME environment variable is not set");
    }

    const timestamp = Date.now();
    const s3Key = `uploads/${timestamp}-${fileName}`;

    try {
        const command = new PutObjectCommand({
            Bucket: BUCKET_NAME,
            Key: s3Key,
            Body: fileData,
            ContentType: "application/octet-stream"
        });

        await s3Client.send(command);
        console.log(`✅ File uploaded to S3: ${s3Key}`);
        return s3Key;
    } catch (error) {
        console.error("❌ Error uploading to S3:", error);
        throw new Error(`Failed to upload file to S3: ${error.message}`);
    }
}

/**
 * Download file from S3
 * @param {string} s3Key - S3 key (path) of the file
 * @returns {Promise<Buffer>} File data as Buffer
 */
export async function downloadFromS3(s3Key) {
    if (!BUCKET_NAME) {
        throw new Error("AWS_S3_BUCKET_NAME environment variable is not set");
    }

    try {
        const command = new GetObjectCommand({
            Bucket: BUCKET_NAME,
            Key: s3Key
        });

        const response = await s3Client.send(command);
        
        // Convert stream to buffer
        const chunks = [];
        for await (const chunk of response.Body) {
            chunks.push(chunk);
        }
        
        const buffer = Buffer.concat(chunks);
        console.log(`✅ File downloaded from S3: ${s3Key} (${buffer.length} bytes)`);
        return buffer;
    } catch (error) {
        if (error.name === "NoSuchKey") {
            throw new Error(`File not found in S3: ${s3Key}`);
        }
        console.error("❌ Error downloading from S3:", error);
        throw new Error(`Failed to download file from S3: ${error.message}`);
    }
}

/**
 * Check if file exists in S3
 * @param {string} s3Key - S3 key (path) of the file
 * @returns {Promise<boolean>} True if file exists
 */
export async function fileExistsInS3(s3Key) {
    if (!BUCKET_NAME) {
        return false;
    }

    try {
        const command = new GetObjectCommand({
            Bucket: BUCKET_NAME,
            Key: s3Key
        });
        
        await s3Client.send(command);
        return true;
    } catch (error) {
        if (error.name === "NoSuchKey") {
            return false;
        }
        console.error("❌ Error checking file in S3:", error);
        return false;
    }
}

/**
 * Delete file from S3
 * @param {string} s3Key - S3 key (path) of the file
 * @returns {Promise<void>}
 */
export async function deleteFromS3(s3Key) {
    if (!BUCKET_NAME) {
        return;
    }

    try {
        const command = new DeleteObjectCommand({
            Bucket: BUCKET_NAME,
            Key: s3Key
        });

        await s3Client.send(command);
        console.log(`✅ File deleted from S3: ${s3Key}`);
    } catch (error) {
        console.error("❌ Error deleting from S3:", error);
        // Don't throw - deletion is optional cleanup
    }
}

/**
 * Check if S3 is configured
 * @returns {boolean} True if S3 credentials are set
 */
export function isS3Configured() {
    return !!(
        process.env.AWS_ACCESS_KEY_ID &&
        process.env.AWS_SECRET_ACCESS_KEY &&
        process.env.AWS_S3_BUCKET_NAME
    );
}
