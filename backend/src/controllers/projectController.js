import Project from "../models/Project.js";

// Create a new project (store tenant credentials)
export async function createProject(req, res) {
    try {
        const {
            projectName,
            tenantId,
            clientId,
            clientSecret,
            environment,
            companyId,
            companyName,
            notificationEmails,
            deploymentRetryWaitMinutes,
            maxDeploymentRetries
        } = req.body;

        if (!projectName || !tenantId || !clientId || !clientSecret || !environment) {
            return res.status(400).json({ message: "Missing required fields: projectName, tenantId, clientId, clientSecret, and environment are required. companyId is optional and can be fetched dynamically." });
        }

        const existing = await Project.findOne({ tenantId });
        if (existing) {
            return res.status(409).json({ message: "A project with this tenantId already exists" });
        }

        const project = new Project({
            projectName,
            tenantId,
            clientId,
            clientSecret,
            environment,
            companyId,
            companyName: companyName || undefined,
            notificationEmails: notificationEmails || [],
            deploymentRetryWaitMinutes: deploymentRetryWaitMinutes ?? undefined,
            maxDeploymentRetries: maxDeploymentRetries ?? undefined
        });

        await project.save();

        return res.status(201).json({
            message: "Project added successfully",
            project
        });

    } catch (error) {
        console.error("Error in createProject:", error);
        // Handle duplicate key error (MongoDB)
        if (error.code === 11000 || error.name === 'MongoServerError') {
            return res.status(409).json({ message: "A project with this tenantId already exists" });
        }
        return res.status(500).json({ message: "Server error" });
    }
}

// Get all projects
export async function getAllProjects(req, res) {
    try {
        const projects = await Project.find().sort({ createdAt: -1 });
        return res.json(projects);
    } catch (error) {
        console.error("Error in getAllProjects:", error);
        return res.status(500).json({ message: "Server error" });
    }
}

// Get project by tenantId
export async function getProjectByTenant(req, res) {
    try {
        const tenantId = req.params.tenantId;

        const project = await Project.findOne({ tenantId });
        if (!project) {
            return res.status(404).json({ message: "Project not found" });
        }

        return res.json(project);
    } catch (error) {
        console.error("Error in getProjectByTenant:", error);
        return res.status(500).json({ message: "Server error" });
    }
}

// Update project
export async function updateProject(req, res) {
    try {
        const tenantId = req.params.tenantId;
        const updatedData = req.body;

        const project = await Project.findOneAndUpdate(
            { tenantId },
            updatedData,
            { new: true }
        );

        if (!project) {
            return res.status(404).json({ message: "Project not found" });
        }

        return res.json({
            message: "Project updated successfully",
            project
        });

    } catch (error) {
        console.error("Error updating project:", error);
        return res.status(500).json({ message: "Server error" });
    }
}

// Delete project
export async function deleteProject(req, res) {
    try {
        const tenantId = req.params.tenantId;

        const deleted = await Project.findOneAndDelete({ tenantId });

        if (!deleted) {
            return res.status(404).json({ message: "Project not found" });
        }

        return res.json({ message: "Project deleted successfully" });

    } catch (error) {
        console.error("Error deleting project:", error);
        return res.status(500).json({ message: "Server error" });
    }
}
