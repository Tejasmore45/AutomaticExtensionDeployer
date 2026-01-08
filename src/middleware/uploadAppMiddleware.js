import multer from "multer";
import path from "path";
import fs from "fs";
import { fileURLToPath } from 'url';
import { dirname } from 'path';

// Get __dirname for ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Use environment variable for upload directory (for Render persistent disk)
// Default to ./uploads for local development
// On Render, set UPLOAD_DIR to the mounted disk path
const uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, '../uploads');

// Ensure uploads directory exists
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
    console.log(`✅ Created uploads directory: ${uploadDir}`);
}

console.log(`📁 Using upload directory: ${uploadDir}`);

// Configure storage
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const uniqueName = Date.now() + "-" + file.originalname;
        cb(null, uniqueName);
    }
});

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

export default uploadApp;
