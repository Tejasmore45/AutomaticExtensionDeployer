import express from "express";
import Project from "../models/Project.js";
import { getAccessToken } from "../utils/bcAuth.js";
import uploadApp from "../middleware/uploadAppMiddleware.js";
import {
    createProject,
    getAllProjects,
    getProjectByTenant,
    updateProject,
    deleteProject
} from "../controllers/projectController.js";

const router = express.Router();

// POST → Add project
router.post("/", createProject);

// GET → List all projects
router.get("/", getAllProjects);

// GET → Get project by tenantId
router.get("/:tenantId", getProjectByTenant);

// PUT → Update project
router.put("/:tenantId", updateProject);

// DELETE → Delete project
router.delete("/:tenantId", deleteProject);

// Upload .app file
router.post("/upload-app", uploadApp.single("bcApp"), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ message: "No file uploaded" });
    }

    return res.json({
        message: "File uploaded successfully",
        filePath: req.file.path
    });
});
router.get("/:tenantId/token", async (req, res) => {
    try {
        const tenantId = req.params.tenantId;

        const project = await Project.findOne({ tenantId });
        if (!project) {
            return res.status(404).json({ message: "Project not found" });
        }

        const token = await getAccessToken(
            project.tenantId,
            project.clientId,
            project.clientSecret
        );

        res.json({
            access_token: token.substring(0, 40) + "... (truncated)"
        });

    } catch (error) {
        res.status(500).json({ message: "Failed to get token" });
    }
});

export default router;
