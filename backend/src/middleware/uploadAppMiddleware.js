import multer from "multer";
import path from "path";
import fs from "fs";
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { isS3Configured, uploadToS3 } from "../utils/s3Storage.js";

// Get __dirname for ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Check if S3 is configured (for cloud storage on free tier)
const useS3 = isS3Configured();

if (useS3) {
    console.log("☁️ Using AWS S3 for file storage");
} else {
    console.log("💾 Using local disk storage (S3 not configured)");
}

// Use environment variable for upload directory (for local development or paid tier with disk)
// Default to ./uploads for local development
let uploadDir = process.env.UPLOAD_DIR;

// If UPLOAD_DIR not set, use relative path (for local development)
if (!uploadDir && !useS3) {
    uploadDir = path.join(__dirname, '../uploads');
}

// Ensure uploads directory exists (only for local disk storage)
if (!useS3 && uploadDir && !fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
    console.log(`✅ Created uploads directory: ${uploadDir}`);
}

// Configure storage based on S3 availability
let storage;

if (useS3) {
    // Use memory storage, then upload to S3
    storage = multer.memoryStorage();
} else {
    // Use disk storage for local development
    storage = multer.diskStorage({
        destination: (req, file, cb) => {
            cb(null, uploadDir);
        },
        filename: (req, file, cb) => {
            const uniqueName = Date.now() + "-" + file.originalname;
            cb(null, uniqueName);
        }
    });
}

// File filter — allow only .app files
function fileFilter(req, file, cb) {
    const ext = path.extname(file.originalname);

    if (ext !== ".app" && ext !== ".zip") {
        return cb(new Error("Only .app files are allowed"), false);
    }

    cb(null, true);
}

// Limits
const limits = {
    fileSize: 100 * 1024 * 1024 // 100MB max
};

const uploadApp = multer({ storage, fileFilter, limits });

// Middleware to handle S3 upload after multer processes the file
export const handleS3Upload = async (req, res, next) => {
    if (!useS3 || !req.file) {
        return next();
    }

    try {
        // Upload to S3
        const s3Key = await uploadToS3(req.file.buffer, req.file.originalname);
        
        // Store S3 key in file object (replacing path)
        req.file.s3Key = s3Key;
        req.file.path = `s3://${process.env.AWS_S3_BUCKET_NAME}/${s3Key}`; // Store S3 path for compatibility
        
        console.log(`✅ File uploaded to S3: ${s3Key}`);
        next();
    } catch (error) {
        console.error("❌ Error uploading to S3:", error);
        return res.status(500).json({ 
            message: "Failed to upload file to cloud storage", 
            error: error.message 
        });
    }
};

export default uploadApp;
