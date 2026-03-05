import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import deploymentRoutes from "./routes/deploymentRoutes.js";
import tokenRoutes from "./routes/tokenRoutes.js";
import Deployment from "./models/Deployment.js";
import { processDeployment, verifyExtensionInstallation } from "./controllers/deploymentController.js";

dotenv.config(); // Load .env file

const app = express();

// Get __dirname for ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Middleware
// CORS configuration - allow all origins (adjust in production if needed)
app.use(cors({
    origin: '*', // Allow all origins (for free tier with dynamic URLs)
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    credentials: false
}));

// Handle preflight requests for Edge
// app.options('/*', cors());

app.use(express.json()); // Parse JSON body
app.use(express.urlencoded({ extended: true })); // Parse URL-encoded bodies

// Serve static files from uploads directory (if needed for debugging)
app.use('/uploads', express.static(join(__dirname, '../uploads')));

app.use("/api/deployments", deploymentRoutes);


import projectRoutes from "./routes/projectRoutes.js";
app.use("/api/projects", projectRoutes);

// --- TEMP route to test server is working ---
app.get("/", (req, res) => {
    res.send("BC Deployment Backend is running...");
});
app.use("/api/token", tokenRoutes);
// MongoDB connection (we will fill MONGO_URI in .env)
mongoose
    .connect(process.env.MONGO_URI)
    .then(() => console.log("✔️ MongoDB Connected"))
    .catch((err) => console.error("❌ MongoDB Error:", err));

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
});

// Simple scheduler to process scheduled deployments and verification checks
// Runs every 60 seconds
setInterval(async () => {
    try {
        const now = new Date();
        
        // 1. Check for scheduled deployments that are due
        const dueDeployments = await Deployment.find({
            status: "scheduled",
            scheduleTime: { $lte: now }
        });

        for (const dep of dueDeployments) {
            console.log(`⏰ Starting scheduled deployment: ${dep._id} at ${now.toISOString()}`);
            dep.status = "pending";
            dep.logs.push(`Scheduled deployment starting at ${now.toISOString()}`);
            await dep.save();

            processDeployment(dep._id.toString()).catch(err => {
                console.error(`Error in scheduled deployment ${dep._id}:`, err);
            });
        }

        // 2. Check for deployments that need verification (status = "processing", verificationCheckTime <= now)
        const deploymentsToVerify = await Deployment.find({
            status: "processing",
            verificationCheckTime: { $lte: now, $ne: null }
        });

        for (const dep of deploymentsToVerify) {
            console.log(`🔍 Verifying extension installation for deployment: ${dep._id} at ${now.toISOString()}`);
            verifyExtensionInstallation(dep._id.toString()).catch(err => {
                console.error(`Error verifying deployment ${dep._id}:`, err);
            });
        }
    } catch (err) {
        console.error("Error in scheduler:", err);
    }
}, 60 * 1000);
