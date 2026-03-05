import mongoose from "mongoose";

const ProjectSchema = new mongoose.Schema({
    projectName: {
        type: String,
        required: true,
        trim: true
    },
    tenantId: {
        type: String,
        required: true,
        trim: true,
        unique: true
    },
    clientId: {
        type: String,
        required: true,
        trim: true
    },
    clientSecret: {
        type: String,
        required: true
    },
    environment: {
        type: String,
        required: true,
        // NOTE: In this app we use `environment` to store the BC environment name
        // (e.g. "Prk_ProdCopy_29_11_2025"), so we do NOT restrict it to an enum.
    },

    // NEW FIELD (recommended)
    notificationEmails: {
        type: [String],    // array of strings (email list)
        default: []
    },

    createdAt: {
        type: Date,
        default: Date.now
    },
    companyId: { type: String, required: false }, // Can be fetched dynamically at runtime
    companyName: { type: String, required: false, trim: true }, // Optional: Company name to filter when multiple companies exist (for sandbox environments)
    
    // Configuration for deployment retry behavior
    deploymentRetryWaitMinutes: {
        type: Number,
        default: 10  // Wait 10 minutes before retry when "already exists" error occurs
    },
    maxDeploymentRetries: {
        type: Number,
        default: 3  // Maximum number of retry attempts
    }

});

export default mongoose.model("Project", ProjectSchema);
