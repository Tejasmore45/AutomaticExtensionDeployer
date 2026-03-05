import express from "express";
import Project from "../models/Project.js";
import { getAccessToken } from "../utils/bcAuth.js";

const router = express.Router();

/*
    Get FULL BC OAuth token for a specific project.
    WARNING: Only use for development/testing.
*/
router.get("/:projectId", async (req, res) => {
    try {
        const project = await Project.findById(req.params.projectId);

        if (!project) {
            return res.status(404).json({ message: "Project not found" });
        }

        const token = await getAccessToken(
            project.tenantId,
            project.clientId,
            project.clientSecret
        );

        res.json({
            project: project.projectName,
            tenant: project.tenantId,
            environment: project.environment,
            companyId: project.companyId,
            access_token: token,
        });

    } catch (error) {
        console.error("Token generation error:", error);
        res.status(500).json({ message: "Failed to generate token" });
    }
});

export default router;
