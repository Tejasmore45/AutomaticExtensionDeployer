import multer from "multer";
import path from "path";
import fs from "fs";

// Ensure uploads directory exists
const uploadDir = "./uploads";
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir);
}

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
