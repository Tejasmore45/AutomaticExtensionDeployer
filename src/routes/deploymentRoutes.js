import express from "express";
import { createDeployment, getDeploymentStatus, uploadAndDeploy, updateDeploymentStatus, wakeForScheduledDeployment } from "../controllers/deploymentController.js";
import { processDeployment } from "../controllers/deploymentController.js";
import uploadApp, { handleS3Upload } from "../middleware/uploadAppMiddleware.js";
import Deployment from "../models/Deployment.js";

const router = express.Router();

router.post("/", createDeployment);
router.post("/run-upload/:id", async (req, res) => {
    try {
        const deploymentId = req.params.id;
        
        // Verify deployment exists before starting
        const deployment = await Deployment.findById(deploymentId);
        if (!deployment) {
            return res.status(404).json({ 
                message: "Deployment not found",
                deploymentId: deploymentId
            });
        }
        
        // Check if already completed
        if (deployment.status === "completed") {
            return res.status(400).json({
                message: "Deployment already completed",
                deploymentId: deploymentId,
                status: deployment.status
            });
        }
        
        // Start deployment asynchronously (fire and forget)
        processDeployment(deploymentId).catch(err => {
            console.error(`Error in background deployment ${deploymentId}:`, err);
        });
        
        res.json({ 
            message: "Deployment started",
            deploymentId: deploymentId,
            currentStatus: deployment.status
        });
    } catch (error) {
        console.error("Error starting deployment:", error);
        res.status(500).json({ 
            message: "Error starting deployment",
            error: error.message
        });
    }
});
// Combined upload + deploy endpoint
// If S3 is configured, upload to S3 after multer processes the file
router.post("/upload-and-deploy", uploadApp.single("bcApp"), handleS3Upload, uploadAndDeploy);
router.get("/:id", getDeploymentStatus);
// Manual status update (useful when BC removes upload session)
router.patch("/:id/status", updateDeploymentStatus);
// Wake endpoint for free tier scheduled deployments (called by external cron)
// Accepts both GET and POST for flexibility (browsers use GET, cron services can use either)
router.get("/:id/wake", wakeForScheduledDeployment);
router.post("/:id/wake", wakeForScheduledDeployment);

export default router;