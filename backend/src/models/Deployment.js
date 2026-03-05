import mongoose from "mongoose";

const DeploymentSchema = new mongoose.Schema({
    projectId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Project",
        required: true
    },

    filePath: {
        type: String,
        required: true
    },

    environmentName: {
        type: String,
        required: true
    },

    scheduleTime: {
        type: Date,
        default: null   // null = immediate deployment
    },

    status: {
        type: String,
        enum: ["pending", "scheduled", "running", "deploying", "processing", "completed", "failed"],
        default: "pending"
    },

    logs: {
        type: [String],
        default: []
    },

    createdAt: {
        type: Date,
        default: Date.now
    },
    uploadSystemId: {
        type: String
    },
    retryCount: {
        type: Number,
        default: 0
    },
    extensionInfo: {
        name: { type: String },
        publisher: { type: String },
        version: { type: String },
        id: { type: String }
    },
    verificationCheckTime: {
        type: Date  // When to check if extension is installed
    }
});

export default mongoose.model("Deployment", DeploymentSchema);
