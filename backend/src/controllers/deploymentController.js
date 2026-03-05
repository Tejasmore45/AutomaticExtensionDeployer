import { getUploadStatus, isExtensionInstalled, checkDeploymentViaStatusAPI } from "../utils/bcStatus.js";
import { getAccessToken } from "../utils/bcAuth.js";
import { 
    createUploadSession, 
    uploadExtensionContent,
    deployExtension,
    clearExistingUploadSessions
}  from "../utils/bcUpload.js";
import { parseAppFile, parseFromFilename } from "../utils/appParser.js";
import { getCompanyId } from "../utils/bcCompanies.js";
import { downloadFromS3, fileExistsInS3, isS3Configured } from "../utils/s3Storage.js";
import fs from "fs";
import path from "path";
import Project from "../models/Project.js";
import Deployment from "../models/Deployment.js";
import { sendDeploymentEmail } from "../utils/email.js";

export async function createDeployment(req, res) {
    try {
        const { projectId, environmentName, filePath, scheduleTime } = req.body;

        if (!projectId || !environmentName || !filePath) {
            return res.status(400).json({ message: "Missing required fields" });
        }

        const deployment = new Deployment({
            projectId,
            filePath,
            environmentName,
            scheduleTime: scheduleTime || null,
            status: scheduleTime ? "scheduled" : "pending"
        });

        await deployment.save();

        return res.status(201).json({
            message: "Deployment job created",
            deployment
        });

    } catch (error) {
        console.error("Error creating deployment:", error);
        // Handle duplicate key error (MongoDB)
        if (error.code === 11000 || error.name === 'MongoServerError') {
            return res.status(409).json({ message: "Duplicate entry detected" });
        }
        return res.status(500).json({ message: "Server error" });
    }
}
// MAIN FUNCTION: Upload + Publish + Deploy
export async function processDeployment(deploymentId) {
    let deployment;
    try {
        deployment = await Deployment
            .findById(deploymentId)
            .populate("projectId");

        if (!deployment) {
            console.error(`Deployment ${deploymentId} not found`);
            return;
        }

        console.log("LOADED DEPLOYMENT:", deployment);
        const project = deployment.projectId;

        if (!project) {
            deployment.status = "failed";
            deployment.logs.push("Error: Project not found");
            await deployment.save();
            return;
        }

        // Ensure we have extension info (used for better status matching + verification)
        if (!deployment.extensionInfo || (!deployment.extensionInfo.name && !deployment.extensionInfo.publisher)) {
            try {
                const parsed = parseAppFile(deployment.filePath);
                if (parsed) {
                    deployment.extensionInfo = parsed;
                    deployment.logs.push(`📦 Parsed extension info: ${parsed.publisher || "N/A"} | ${parsed.name || "N/A"} | ${parsed.version || "N/A"}`);
                    await deployment.save();
                }
            } catch (e) {
                // Non-fatal: verification can still fall back to filename parsing later
            }
        }

        // 1️⃣ Get access token
        let token;
        try {
            token = await getAccessToken(
                project.tenantId,
                project.clientId,
                project.clientSecret
            );
        } catch (error) {
            deployment.status = "failed";
            deployment.logs.push(`Error getting access token: ${error.message}`);
            await deployment.save();
            return;
        }

        // 1.5️⃣ Get company ID dynamically if not stored in project
        let companyId = project.companyId;
        if (!companyId) {
            try {
                const companyNameToUse = project.companyName || null;
                if (companyNameToUse) {
                    deployment.logs.push(`🔍 Company ID not found. Fetching dynamically from BC using company name: "${companyNameToUse}"...`);
                } else {
                    deployment.logs.push("🔍 Company ID not found in project. Fetching dynamically from BC (will use first company if multiple exist)...");
                }
                await deployment.save();
                
                const result = await getCompanyId(deployment.environmentName, token, companyNameToUse);
                
                if (result.companyId) {
                    // Save it to the project for future use
                    project.companyId = result.companyId;
                    await project.save();
                    const companyInfo = companyNameToUse ? ` (matched by name: "${companyNameToUse}")` : "";
                    deployment.logs.push(`✅ Company ID fetched and saved: ${result.companyId}${companyInfo}`);
                    
                    // Log warning if multiple companies found
                    if (result.warning) {
                        deployment.logs.push(`⚠️ ${result.warning}`);
                        await deployment.save();
                    }
                } else {
                    // Build detailed error message with available companies
                    let errorMsg = companyNameToUse 
                        ? `❌ Could not find company "${companyNameToUse}" in BC environment.`
                        : "❌ Could not fetch company ID from BC. No companies found in environment.";
                    
                    if (result.availableCompanies && result.availableCompanies.length > 0) {
                        const availableNames = result.availableCompanies.map(c => c.name).join(", ");
                        errorMsg += ` Available companies: ${availableNames}`;
                    }
                    
                    deployment.status = "failed";
                    deployment.logs.push(errorMsg);
                    await deployment.save();
                    return;
                }
                
                companyId = result.companyId;
            } catch (error) {
                deployment.status = "failed";
                deployment.logs.push(`Error fetching company ID: ${error.message}`);
                await deployment.save();
                return;
            }
        }

        // 2️⃣ Clear existing upload sessions only on retries (first attempt skips this to save time)
        const isRetry = (deployment.retryCount || 0) > 0;
        if (isRetry) {
            deployment.logs.push("Clearing any existing upload sessions (DELETEAPI equivalent)...");
            await deployment.save();
            
            // Clear existing sessions on retry (similar to calling DELETEAPI() before upload in AL)
            await clearExistingUploadSessions(
                deployment.environmentName,
                companyId,
                token,
                null
            );
            
            // Delay to let BC process (though API DELETE may not work)
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
        
        // 3️⃣ Create upload session
        let uploadId;
        try {
            uploadId = await createUploadSession(
                deployment.environmentName,
                companyId,
                token
            );

            deployment.uploadSystemId = uploadId;
            deployment.status = "deploying";
            deployment.logs.push("Upload session created. Deployment started.");
            await deployment.save();

            // Notify start
            if (project.notificationEmails && project.notificationEmails.length) {
                const subject = `BC Extension deployment started - ${project.projectName}`;
                const text = [
                    `Deployment started for project: ${project.projectName}`,
                    `Environment: ${deployment.environmentName}`,
                    `Company ID: ${companyId}`,
                    `File: ${deployment.filePath}`,
                    ``,
                    `Deployment ID: ${deployment._id}`,
                    `Upload System ID: ${deployment.uploadSystemId || "N/A"}`
                ].join("\n");
                await sendDeploymentEmail(project.notificationEmails, subject, text);
            }
        } catch (error) {
            const errorCode = error.response?.data?.error?.code;
            const errorMsg = error.response?.data?.error?.message || error.message || "Unknown error";
            
            // Handle "already exists" error from BC API - multiple ways it can appear
            if (
                errorCode === "Internal_EntityWithSameKeyExists" ||
                errorCode === "EntityWithSameKeyExists" ||
                errorMsg.includes("already exists") ||
                errorMsg.includes("EntityWithSameKeyExists") ||
                errorMsg.includes("duplicate") ||
                error.response?.status === 409
            ) {
                // Check if we should retry automatically
                const currentRetryCount = deployment.retryCount || 0;
                const maxRetries = project.maxDeploymentRetries || 3;
                const waitMinutes = project.deploymentRetryWaitMinutes || 10;
                
                if (currentRetryCount < maxRetries) {
                    // Automatic retry - wait and try again
                    const retryAttempt = currentRetryCount + 1;
                    deployment.retryCount = retryAttempt;
                    deployment.logs.push(`❌ Extension upload session already exists (attempt ${retryAttempt}/${maxRetries})`);
                    deployment.logs.push(`🔄 Automatic retry attempt ${retryAttempt}: Waiting ${waitMinutes} minutes for BC to cleanup...`);
                    deployment.logs.push(`⏳ Business Central typically auto-cleans upload sessions after deployments complete.`);
                    deployment.status = "pending"; // Keep as pending for retry
                    await deployment.save();
                    
                    // Wait for configured time (convert minutes to milliseconds)
                    const waitMs = waitMinutes * 60 * 1000;
                    console.log(`⏳ Waiting ${waitMinutes} minutes before retry attempt ${retryAttempt}...`);
                    await new Promise(resolve => setTimeout(resolve, waitMs));
                    
                    deployment.logs.push(`🔄 Retrying deployment after ${waitMinutes} minute wait...`);
                    await deployment.save();
                    
                    // Retry the entire deployment process
                    return processDeployment(deploymentId);
                } else {
                    // Max retries exceeded
                    deployment.status = "failed";
                    deployment.logs.push(`❌ Extension upload session already exists in Business Central API table.`);
                    deployment.logs.push(`Error Code: ${errorCode || 'N/A'}`);
                    deployment.logs.push(`⚠️ Maximum retry attempts (${maxRetries}) exceeded.`);
                    deployment.logs.push(``);
                    deployment.logs.push(`📋 This error occurs when:`);
                    deployment.logs.push(`  1. A previous deployment is still in progress for this extension version`);
                    deployment.logs.push(`  2. The extension version already exists in the environment`);
                    deployment.logs.push(`  3. There's a stuck/abandoned upload session in BC`);
                    deployment.logs.push(`  4. BC API DELETE operations may not fully remove extensionUpload records`);
                    deployment.logs.push(``);
                    deployment.logs.push(`✅ Manual Solutions:`);
                    deployment.logs.push(`  A. Check BC Extension Management → Deployment Status for active/stuck deployments`);
                    deployment.logs.push(`  B. Wait 20-30 minutes manually, then retry this deployment`);
                    deployment.logs.push(`  C. If extension exists, delete it from BC Extensions page first`);
                    deployment.logs.push(`  D. Use AL code DELETEAPI() procedure inside BC before deploying (if available)`);
                    deployment.logs.push(``);
                    deployment.logs.push(`BC Error: ${errorMsg}`);
                    await deployment.save();
                    return;
                }
            }
            deployment.status = "failed";
            deployment.logs.push(`Error creating upload session: ${errorMsg}`);
            if (errorCode) {
                deployment.logs.push(`BC Error Code: ${errorCode}`);
            }
            await deployment.save();
            return;
        }

        // 3️⃣ Upload extension content
        // Check if file exists (S3 or local disk)
        let filePath = deployment.filePath;
        let fileExists = false;
        
        // Check if it's an S3 path
        if (filePath && filePath.startsWith("s3://")) {
            // Extract S3 key from path (format: s3://bucket/key)
            const s3Key = filePath.replace(/^s3:\/\/[^/]+\//, "");
            fileExists = await fileExistsInS3(s3Key);
            if (!fileExists) {
                deployment.status = "failed";
                deployment.logs.push(`❌ File not found in S3: ${s3Key}`);
                deployment.logs.push(`⚠️ File may have been deleted or S3 bucket is misconfigured.`);
                deployment.logs.push(`💡 Solution: Re-upload the file and try again.`);
                await deployment.save();
                return;
            }
        } else {
            // Local file system
            fileExists = fs.existsSync(filePath);
            if (!fileExists) {
                // Try absolute path
                const absolutePath = path.resolve(filePath);
                fileExists = fs.existsSync(absolutePath);
                if (fileExists) {
                    filePath = absolutePath;
                }
            }
            
            if (!fileExists) {
                deployment.status = "failed";
                deployment.logs.push(`❌ File not found: ${deployment.filePath}`);
                deployment.logs.push(`⚠️ This can happen if the server restarted and files were lost.`);
                deployment.logs.push(`💡 Solution: Re-upload the file and try again.`);
                await deployment.save();
                
                // Notify about file loss
                if (project.notificationEmails && project.notificationEmails.length) {
                    const subject = `❌ Deployment failed - File not found - ${project.projectName}`;
                    const text = [
                        `Deployment failed because the uploaded file was not found.`,
                        `This can happen if the server restarted.`,
                        ``,
                        `Deployment ID: ${deployment._id}`,
                        `File Path: ${deployment.filePath}`,
                        ``,
                        `Please re-upload the file and try again.`
                    ].join("\n");
                    await sendDeploymentEmail(project.notificationEmails, subject, text);
                }
                return;
            }
        }

        try {
            // Use the resolved filePath (local or S3)
            await uploadExtensionContent(
                deployment.environmentName,
                companyId,
                uploadId,
                filePath,
                token
            );

            deployment.logs.push("Extension content uploaded.");
            await deployment.save();
        } catch (error) {
            const errorMsg = error.response?.data?.error?.message || error.message || "Unknown error";
            deployment.status = "failed";
            deployment.logs.push(`Error uploading extension content: ${errorMsg}`);
            await deployment.save();

            // Notify failure on upload step
            if (project.notificationEmails && project.notificationEmails.length) {
                const subject = `BC Extension deployment failed (upload step) - ${project.projectName}`;
                const text = [
                    `Deployment failed during upload for project: ${project.projectName}`,
                    `Environment: ${deployment.environmentName}`,
                    `Company ID: ${companyId}`,
                    `File: ${deployment.filePath}`,
                    ``,
                    `Deployment ID: ${deployment._id}`,
                    ``,
                    `Error: ${errorMsg}`
                ].join("\n");
                await sendDeploymentEmail(project.notificationEmails, subject, text);
            }
            return;
        }

        // 4️⃣ Trigger deploy (fire-and-forget)
        try {
            await deployExtension(
                deployment.environmentName,
                companyId,
                uploadId,
                token
            );

            deployment.logs.push("Deploy request sent to Business Central.");
            await deployment.save();
        } catch (error) {
            const errorMsg = error.response?.data?.error?.message || error.message || "Unknown error";
            deployment.status = "failed";
            deployment.logs.push(`Error triggering deployment: ${errorMsg}`);
            await deployment.save();

            // Notify failure on deploy trigger
            if (project.notificationEmails && project.notificationEmails.length) {
                const subject = `BC Extension deployment failed (trigger step) - ${project.projectName}`;
                const text = [
                    `Deployment failed when triggering deploy for project: ${project.projectName}`,
                    `Environment: ${deployment.environmentName}`,
                    `Company ID: ${companyId}`,
                    `File: ${deployment.filePath}`,
                    ``,
                    `Deployment ID: ${deployment._id}`,
                    ``,
                    `Error: ${errorMsg}`
                ].join("\n");
                await sendDeploymentEmail(project.notificationEmails, subject, text);
            }
            return;
        }

        // 5️⃣ Poll BC for real status
        let attempts = 0;
        let status = "InProgress";

        while (attempts < 20 && status === "InProgress") {
            await new Promise(r => setTimeout(r, 15000)); // 15 seconds

            try {
                const statusResp = await getUploadStatus(
                    deployment.environmentName,
                    companyId,
                    uploadId,
                    token
                );

                // Handle 404 case - session removed means BC is processing
                if (statusResp?.is404) {
                    console.log(`BC STATUS (attempt ${attempts + 1}): Session no longer available - checking via Extension Deployment Status API...`);
                    deployment.logs.push(`Status check ${attempts + 1}: Upload session removed by BC, checking deployment status via Extension Deployment Status API...`);
                    
                    // Try to check via Extension Deployment Status API as fallback
                    try {
                        const extName = deployment.extensionInfo?.name || null;
                        const deploymentStatus = await checkDeploymentViaStatusAPI(
                            deployment.environmentName,
                            companyId,
                            token,
                            extName
                        );
                        
                        if (deploymentStatus) {
                            // Found deployment status via alternative API
                            const deployStatus = deploymentStatus.status || deploymentStatus.state;
                            console.log(`Found deployment status via Status API: ${deployStatus}`);
                            deployment.logs.push(`Found deployment status: ${deployStatus}`);
                            
                            if (deployStatus === "Completed" || deployStatus === "Installed") {
                                status = "Completed";
                                break;
                            } else if (deployStatus === "Failed" || deployStatus === "Error") {
                                status = "Failed";
                                break;
                            }
                        }
                    } catch (statusApiError) {
                        console.log("Could not check via Extension Deployment Status API:", statusApiError.message);
                    }
                    
                    // If we've checked multiple times and still no definitive status, mark as processing
                    if (attempts >= 5) {
                        deployment.logs.push(`Upload session removed - deployment is being processed by Business Central.`);
                        deployment.logs.push(`Please check BC Extension Management UI for deployment status.`);
                        status = "Processing"; // Special status meaning we can't check via API
                        break;
                    }
                    await deployment.save();
                    attempts++;
                    continue;
                }

                status = statusResp?.status || statusResp?.state || "InProgress";
                console.log(`BC STATUS (attempt ${attempts + 1}):`, status);
                
                deployment.logs.push(`Status check ${attempts + 1}: ${status}`);
                
                // Update status if we have a definitive result
                if (status === "Completed" || status === "Failed") {
                    break; // Exit loop early if completed or failed
                }
                
                await deployment.save();
            } catch (error) {
                // Don't log 404s as errors - they're expected when BC processes the deployment
                if (error.response?.status !== 404) {
                    console.error("Error checking status:", error);
                    deployment.logs.push(`Error checking status: ${error.message}`);
                }
                await deployment.save();
                // Continue polling despite status check error
            }

            attempts++;
        }

        // 6️⃣ Final result
        if (status === "Completed") {
            deployment.status = "completed";
            deployment.logs.push("Extension installed successfully.");

            // Notify success
            if (project.notificationEmails && project.notificationEmails.length) {
                const subject = `✅ BC Extension deployment completed - ${project.projectName}`;
                const text = [
                    `Deployment COMPLETED for project: ${project.projectName}`,
                    `Environment: ${deployment.environmentName}`,
                    `Company ID: ${companyId}`,
                    `File: ${deployment.filePath}`,
                    ``,
                    `Deployment ID: ${deployment._id}`,
                    `Upload System ID: ${deployment.uploadSystemId || "N/A"}`
                ].join("\n");
                await sendDeploymentEmail(project.notificationEmails, subject, text);
            }
        } else if (status === "Failed") {
            deployment.status = "failed";
            deployment.logs.push("Deployment failed in Business Central.");

            // Notify failure
            if (project.notificationEmails && project.notificationEmails.length) {
                const subject = `❌ BC Extension deployment failed in BC - ${project.projectName}`;
                const text = [
                    `Deployment FAILED in Business Central for project: ${project.projectName}`,
                    `Environment: ${deployment.environmentName}`,
                    `Company ID: ${companyId}`,
                    `File: ${deployment.filePath}`,
                    ``,
                    `Deployment ID: ${deployment._id}`,
                    `Upload System ID: ${deployment.uploadSystemId || "N/A"}`,
                    ``,
                    `Last known status from BC: ${status}`
                ].join("\n");
                await sendDeploymentEmail(project.notificationEmails, subject, text);
            }
        } else if (status === "Processing") {
            // Upload session was removed - BC is processing the deployment
            deployment.status = "processing";
            deployment.logs.push("✅ Deployment request successfully sent to Business Central.");
            deployment.logs.push("⚠️ Upload session record was removed by BC (this is normal).");
            deployment.logs.push("📋 Automatic verification will check installation in 4 minutes.");
            deployment.logs.push("💡 You will receive a final email with the deployment result.");

            // Schedule verification check in 4 minutes (after deployment starts)
            const verificationDelay = 4 * 60 * 1000; // 4 minutes in milliseconds
            deployment.verificationCheckTime = new Date(Date.now() + verificationDelay);
            deployment.logs.push(`🕐 Verification check scheduled for ${deployment.verificationCheckTime.toISOString()}`);
            
            await deployment.save();

            // NO EMAIL HERE - we'll send final result email after verification
        } else {
            deployment.status = "failed";
            deployment.logs.push(`Deployment timed out or ended with status: ${status}`);
            deployment.logs.push("💡 Please check Business Central Extension Management UI for actual status.");

            // Notify timeout/unknown failure
            if (project.notificationEmails && project.notificationEmails.length) {
                const subject = `⚠️ BC Extension deployment timed out - ${project.projectName}`;
                const text = [
                    `Deployment TIMED OUT or ended with unknown status for project: ${project.projectName}`,
                    `Environment: ${deployment.environmentName}`,
                    `Company ID: ${companyId}`,
                    `File: ${deployment.filePath}`,
                    ``,
                    `Deployment ID: ${deployment._id}`,
                    `Upload System ID: ${deployment.uploadSystemId || "N/A"}`,
                    ``,
                    `Last known status: ${status}`,
                    `Please verify final status in BC Extension Management.`
                ].join("\n");
                await sendDeploymentEmail(project.notificationEmails, subject, text);
            }
        }

        await deployment.save();

        return {
            deploymentId: deployment._id,
            status: deployment.status
        };

    } catch (error) {
        console.error("Unexpected error in processDeployment:", error);
        if (deployment) {
            try {
                deployment.status = "failed";
                deployment.logs.push(`Unexpected error: ${error.message}`);
                await deployment.save();
            } catch (saveError) {
                console.error("Error saving deployment error status:", saveError);
            }
        }
    }
}
export async function getDeploymentStatus(req, res) {
    try {
        const deployment = await Deployment
            .findById(req.params.id)
            .populate("projectId");

        if (!deployment) {
            return res.status(404).json({ message: "Deployment not found" });
        }

        return res.json({
            status: deployment.status,
            logs: deployment.logs,
            uploadSystemId: deployment.uploadSystemId || null,
            createdAt: deployment.createdAt,
            retryCount: deployment.retryCount || 0,
            verificationCheckTime: deployment.verificationCheckTime || null,
            extensionInfo: deployment.extensionInfo || null
        });

    } catch (error) {
        console.error("Error fetching deployment status:", error);
        res.status(500).json({ message: "Server error" });
    }
}

// Manual status update endpoint (useful when BC removes upload session and we can't check via API)
export async function updateDeploymentStatus(req, res) {
    try {
        const { status } = req.body;
        const deploymentId = req.params.id;

        const deployment = await Deployment.findById(deploymentId);
        if (!deployment) {
            return res.status(404).json({ message: "Deployment not found" });
        }

        // Validate status
        const validStatuses = ["pending", "scheduled", "running", "deploying", "processing", "completed", "failed"];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ 
                message: "Invalid status",
                validStatuses 
            });
        }

        // No-op: avoid duplicate manual logs when user clicks multiple times
        if (deployment.status === status) {
            return res.json({
                message: "Deployment status unchanged",
                deploymentId: deployment._id,
                status: deployment.status
            });
        }

        deployment.status = status;
        if (status === "completed") {
            deployment.logs.push("✅ Deployment manually marked as completed (verified in BC UI)");
        } else if (status === "failed") {
            deployment.logs.push("❌ Deployment manually marked as failed (verified in BC UI)");
        }
        await deployment.save();

        return res.json({
            message: "Deployment status updated",
            deploymentId: deployment._id,
            status: deployment.status
        });

    } catch (error) {
        console.error("Error updating deployment status:", error);
        res.status(500).json({ message: "Server error" });
    }
}

// Combined endpoint: Upload file + Create deployment + Start deployment
export async function uploadAndDeploy(req, res) {
    try {
        const { projectId, environmentName, scheduleTime } = req.body;

        if (!projectId || !environmentName) {
            return res.status(400).json({ message: "Missing required fields: projectId and environmentName" });
        }

        if (!req.file) {
            return res.status(400).json({ message: "No file uploaded" });
        }

        // Verify project exists
        const project = await Project.findById(projectId);
        if (!project) {
            return res.status(404).json({ message: "Project not found" });
        }

        const isScheduled = !!scheduleTime;

        // Parse .app file to extract extension information
        let extensionInfo = null;
        try {
            // If S3, we need to parse from buffer (already in memory)
            // If local, parse from file path
            if (req.file.s3Key && req.file.buffer) {
                // File is in S3, parse from buffer (still in memory)
                console.log("📦 Parsing .app file from S3 buffer (size:", req.file.buffer.length, "bytes)");
                extensionInfo = parseAppFile(req.file.buffer);
            } else if (req.file.path) {
                // Local file system
                extensionInfo = parseAppFile(req.file.path);
            } else if (req.file.originalname) {
                // Fallback: parse from filename only
                console.warn("⚠️ Could not parse .app file content, falling back to filename parsing");
                extensionInfo = parseFromFilename(req.file.originalname);
            }
            
            if (extensionInfo) {
                console.log("📦 Parsed extension info:", extensionInfo);
            }
        } catch (error) {
            console.error("⚠️ Could not parse .app file:", error.message);
            // Try to parse from filename as fallback
            if (req.file && req.file.originalname) {
                try {
                    extensionInfo = parseFromFilename(req.file.originalname);
                    console.log("📦 Parsed extension info from filename:", extensionInfo);
                } catch (fallbackError) {
                    console.error("⚠️ Could not parse from filename either:", fallbackError.message);
                    // Last resort: minimal info from filename
                    extensionInfo = {
                        name: req.file.originalname.replace(/\.app$/, ''),
                        publisher: null,
                        version: null,
                        id: null
                    };
                }
            }
        }

        // Store file path (S3 path or local path)
        const storedFilePath = req.file.s3Key 
            ? `s3://${process.env.AWS_S3_BUCKET_NAME}/${req.file.s3Key}`
            : req.file.path;

        // Create deployment record
        const deployment = new Deployment({
            projectId,
            filePath: storedFilePath,
            environmentName,
            scheduleTime: isScheduled ? new Date(scheduleTime) : null,
            status: isScheduled ? "scheduled" : "pending",
            extensionInfo: extensionInfo
        });

        await deployment.save();

        if (!isScheduled) {
            // Start deployment immediately (no scheduleTime provided)
            processDeployment(deployment._id.toString()).catch(err => {
                console.error(`Error in background deployment ${deployment._id}:`, err);
            });
        } else {
            console.log(`⏰ Deployment ${deployment._id} scheduled for ${deployment.scheduleTime?.toISOString()}`);
            deployment.logs.push(`Deployment scheduled for ${deployment.scheduleTime?.toISOString()}`);
            await deployment.save();
        }

        return res.status(201).json({
            message: isScheduled ? "File uploaded and deployment scheduled" : "File uploaded and deployment started",
            deploymentId: deployment._id,
            status: deployment.status,
            scheduleTime: deployment.scheduleTime
        });

    } catch (error) {
        console.error("Error in uploadAndDeploy:", error);
        // Handle duplicate key error
        if (error.code === 11000 || error.name === 'MongoServerError') {
            return res.status(409).json({ message: "Duplicate entry detected" });
        }
        return res.status(500).json({ message: "Server error" });
    }
}

/*
    Wake endpoint for free tier - triggers scheduler check for scheduled deployments
    This endpoint should be called by external cron service (e.g., cron-job.org) 
    before scheduled deployment time to wake up the service
*/
export async function wakeForScheduledDeployment(req, res) {
    try {
        const deploymentId = req.params.id;
        const deployment = await Deployment.findById(deploymentId).populate("projectId");
        
        if (!deployment) {
            return res.status(404).json({ message: "Deployment not found" });
        }
        
        const now = new Date();
        
        // Check if deployment is due
        if (deployment.status === "scheduled" && deployment.scheduleTime <= now) {
            console.log(`⏰ Wake endpoint triggered for scheduled deployment: ${deploymentId} at ${now.toISOString()}`);
            deployment.status = "pending";
            deployment.logs.push(`Service woken up by external cron at ${now.toISOString()}`);
            await deployment.save();
            
            // Start deployment asynchronously
            processDeployment(deploymentId).catch(err => {
                console.error(`Error in scheduled deployment ${deploymentId}:`, err);
            });
            
            return res.json({ 
                message: "Deployment triggered successfully",
                deploymentId: deploymentId,
                scheduleTime: deployment.scheduleTime,
                triggeredAt: now.toISOString()
            });
        }
        
        // Service is awake, scheduler will handle it
        if (deployment.status === "scheduled") {
            return res.json({ 
                message: "Service is awake. Scheduler will start deployment at scheduled time.",
                deploymentId: deploymentId,
                scheduleTime: deployment.scheduleTime,
                currentTime: now.toISOString(),
                timeUntilDeployment: Math.round((deployment.scheduleTime - now) / 1000 / 60) + " minutes"
            });
        }
        
        return res.json({ 
            message: "Deployment is not in scheduled status",
            deploymentId: deploymentId,
            currentStatus: deployment.status
        });
    } catch (error) {
        console.error("Error in wake endpoint:", error);
        return res.status(500).json({ message: "Server error", error: error.message });
    }
}

/*
    Verify if extension is installed by checking BC's installed extensions list
    Called after deployment reaches "processing" status (typically 7-8 minutes after)
*/
export async function verifyExtensionInstallation(deploymentId) {
    let deployment;
    try {
        deployment = await Deployment.findById(deploymentId).populate("projectId");
        if (!deployment) {
            console.error(`❌ Deployment ${deploymentId} not found for verification`);
            return;
        }

        // Only verify deployments in "processing" status
        if (deployment.status !== "processing") {
            console.log(`⏭️ Skipping verification for deployment ${deploymentId} - status is ${deployment.status}, not "processing"`);
            return;
        }

        // Check if verification time has arrived
        if (deployment.verificationCheckTime && new Date() < deployment.verificationCheckTime) {
            console.log(`⏳ Verification check not yet due for deployment ${deploymentId}`);
            return;
        }

        const project = deployment.projectId;
        if (!project) {
            console.error(`❌ Project not found for deployment ${deploymentId}`);
            return;
        }

        // Get access token
        const token = await getAccessToken(project.tenantId, project.clientId, project.clientSecret);
        
        // Get company ID (fetch dynamically if not stored)
        let companyId = project.companyId;
        if (!companyId) {
            try {
                const companyNameToUse = project.companyName || null;
                console.log(`🔍 Company ID not found for verification. Fetching dynamically...`);
                const result = await getCompanyId(deployment.environmentName, token, companyNameToUse);
                if (result.companyId) {
                    companyId = result.companyId;
                    // Save for future use
                    project.companyId = companyId;
                    await project.save();
                    console.log(`✅ Company ID fetched and saved: ${companyId}`);
                } else {
                    deployment.logs.push(`❌ Could not fetch company ID for verification`);
                    await deployment.save();
                    return;
                }
            } catch (error) {
                console.error(`❌ Error fetching company ID for verification: ${error.message}`);
                deployment.logs.push(`❌ Error fetching company ID: ${error.message}`);
                await deployment.save();
                return;
            }
        }
        
        // Get extension info from deployment
        const extensionInfo = deployment.extensionInfo;
        if (!extensionInfo || (!extensionInfo.name && !extensionInfo.publisher)) {
            // No extension info available - send email asking for manual check
            deployment.logs.push("⚠️ Cannot verify installation automatically - extension info not available.");
            deployment.logs.push("📋 Please manually check BC Extension Management UI to confirm installation.");
            
            if (project.notificationEmails && project.notificationEmails.length) {
                const subject = `⚠️ Manual verification required - ${project.projectName}`;
                const text = [
                    `Automatic verification could not check extension installation for project: ${project.projectName}`,
                    `Environment: ${deployment.environmentName}`,
                    `Company ID: ${companyId}`,
                    `File: ${deployment.filePath}`,
                    ``,
                    `Deployment ID: ${deployment._id}`,
                    ``,
                    `Reason: Extension information not available in deployment record.`,
                    ``,
                    `Please manually check Business Central Extension Management UI to confirm if the extension is installed.`,
                    `If installed, you can update the deployment status via API:`,
                    `PATCH /api/deployments/${deployment._id}/status`,
                    `Body: { "status": "completed" }`
                ].join("\n");
                await sendDeploymentEmail(project.notificationEmails, subject, text);
            }
            
            await deployment.save();
            return;
        }

        // Check if extension is installed
        deployment.logs.push("🔍 Checking if extension is installed in Business Central...");
        deployment.logs.push(`📦 Searching for: ${extensionInfo.name || "N/A"} | ${extensionInfo.publisher || "N/A"} | ${extensionInfo.version || "N/A"}`);
        await deployment.save();

        const verificationResult = await isExtensionInstalled(
            deployment.environmentName,
            companyId,
            token,
            extensionInfo
        );

        // Handle API error
        if (verificationResult === null) {
            deployment.logs.push("⚠️ VERIFICATION: Could not check extension installation - BC Extensions API error.");
            deployment.logs.push("📋 Please manually check BC Extension Management UI to confirm installation.");
            
            if (project.notificationEmails && project.notificationEmails.length) {
                const subject = `⚠️ Manual verification required - ${project.projectName}`;
                const text = [
                    `Automatic verification failed (API error) for project: ${project.projectName}`,
                    `Environment: ${deployment.environmentName}`,
                    `Company ID: ${companyId}`,
                    `Extension: ${extensionInfo.name || "N/A"} ${extensionInfo.version || ""}`,
                    `Publisher: ${extensionInfo.publisher || "N/A"}`,
                    ``,
                    `Deployment ID: ${deployment._id}`,
                    ``,
                    `Could not check extension installation via BC API. Please manually verify in Business Central Extension Management UI.`,
                    ``,
                    `If installed, update status: PATCH /api/deployments/${deployment._id}/status { "status": "completed" }`
                ].join("\n");
                await sendDeploymentEmail(project.notificationEmails, subject, text);
            }
            await deployment.save();
            return;
        }

        const isInstalled = verificationResult.found;
        const matchedExtension = verificationResult.matchedExtension;

        // Add debug info to logs
        if (matchedExtension) {
            deployment.logs.push(`✅ Found matching extension: ${matchedExtension.name || matchedExtension.displayName || "N/A"} | ${matchedExtension.publisher || matchedExtension.appPublisher || "N/A"} | ${matchedExtension.version || matchedExtension.appVersion || "N/A"}`);
        } else {
            deployment.logs.push(`⚠️ Extension not found in ${verificationResult.totalInstalled} installed extensions`);
            deployment.logs.push(`📋 Searched for: Name="${extensionInfo.name || "N/A"}", Publisher="${extensionInfo.publisher || "N/A"}", Version="${extensionInfo.version || "N/A"}"`);
        }

        // Check for errors in logs (any log containing "Error:" or "Failed", but exclude verification messages)
        const hasErrors = deployment.logs.some(log => {
            const isVerificationMessage = log.includes("VERIFICATION:") || log.includes("🔍") || log.includes("📋") || log.includes("📦");
            if (isVerificationMessage) return false;
            
            return (
                (log.includes("Error:") && !log.startsWith("⚠️")) ||
                (log.includes("Failed") && !log.includes("VERIFICATION")) ||
                log.toLowerCase().includes("validation failed") ||
                log.toLowerCase().includes("package validation failed")
            );
        });

        if (isInstalled === true) {
            // Extension is installed - SUCCESS!
            deployment.status = "completed";
            deployment.logs.push("✅ VERIFICATION SUCCESS: Extension is installed in Business Central!");
            await deployment.save();

            if (project.notificationEmails && project.notificationEmails.length) {
                const subject = `✅ BC Extension deployment completed - ${project.projectName}`;
                const text = [
                    `Deployment COMPLETED successfully for project: ${project.projectName}`,
                    `Environment: ${deployment.environmentName}`,
                    `Company ID: ${companyId}`,
                    `Extension: ${extensionInfo.name || "N/A"} ${extensionInfo.version || ""}`,
                    `Publisher: ${extensionInfo.publisher || "N/A"}`,
                    ``,
                    `Deployment ID: ${deployment._id}`,
                    `Upload System ID: ${deployment.uploadSystemId || "N/A"}`,
                    ``,
                    `✅ Extension verified as installed in Business Central Extension Management.`
                ].join("\n");
                await sendDeploymentEmail(project.notificationEmails, subject, text);
            }
        } else if (isInstalled === false) {
            // Extension not found in installed list
            if (hasErrors) {
                // There were errors - likely failed
                deployment.status = "failed";
                deployment.logs.push("❌ VERIFICATION: Extension not found in installed extensions, and errors were detected in deployment logs.");
                deployment.logs.push("📋 Deployment likely failed. Please check BC Extension Management UI for details.");
                
                if (project.notificationEmails && project.notificationEmails.length) {
                    const subject = `❌ BC Extension deployment failed - ${project.projectName}`;
                    const text = [
                        `Deployment FAILED for project: ${project.projectName}`,
                        `Environment: ${deployment.environmentName}`,
                        `Company ID: ${companyId}`,
                        `Extension: ${extensionInfo.name || "N/A"} ${extensionInfo.version || ""}`,
                        `Publisher: ${extensionInfo.publisher || "N/A"}`,
                        ``,
                        `Deployment ID: ${deployment._id}`,
                        `Upload System ID: ${deployment.uploadSystemId || "N/A"}`,
                        ``,
                        `❌ Extension not found in installed extensions, and errors were detected in logs.`,
                        `Please check Business Central Extension Management UI for detailed error information.`,
                        ``,
                        `Deployment logs:`,
                        deployment.logs.slice(-10).join("\n")
                    ].join("\n");
                    await sendDeploymentEmail(project.notificationEmails, subject, text);
                }
            } else {
                // No errors but extension not found - ask user to check manually
                deployment.logs.push("⚠️ VERIFICATION: Extension not found in installed extensions, but no errors detected in logs.");
                deployment.logs.push("📋 Please manually check BC Extension Management UI - extension may still be processing or installation may have failed silently.");
                
                if (project.notificationEmails && project.notificationEmails.length) {
                    const subject = `⚠️ Manual verification required - ${project.projectName}`;
                    const text = [
                        `Extension verification inconclusive for project: ${project.projectName}`,
                        `Environment: ${deployment.environmentName}`,
                        `Company ID: ${companyId}`,
                        `Extension: ${extensionInfo.name || "N/A"} ${extensionInfo.version || ""}`,
                        `Publisher: ${extensionInfo.publisher || "N/A"}`,
                        ``,
                        `Deployment ID: ${deployment._id}`,
                        `Upload System ID: ${deployment.uploadSystemId || "N/A"}`,
                        ``,
                        `⚠️ Extension not found in installed extensions list, but no errors were detected in deployment logs.`,
                        ``,
                        `Please manually check Business Central Extension Management UI to confirm:`,
                        `  - Is the extension installed?`,
                        `  - Is the extension still processing?`,
                        `  - Are there any error messages?`,
                        ``,
                        `If installed, you can update the deployment status via API:`,
                        `PATCH /api/deployments/${deployment._id}/status`,
                        `Body: { "status": "completed" }`,
                        ``,
                        `If failed, update with:`,
                        `Body: { "status": "failed" }`
                    ].join("\n");
                    await sendDeploymentEmail(project.notificationEmails, subject, text);
                }
            }
            await deployment.save();
        } else {
            // isInstalled === null (API error)
            deployment.logs.push("⚠️ VERIFICATION: Could not check extension installation - BC Extensions API error.");
            deployment.logs.push("📋 Please manually check BC Extension Management UI to confirm installation.");
            
            if (project.notificationEmails && project.notificationEmails.length) {
                const subject = `⚠️ Manual verification required - ${project.projectName}`;
                const text = [
                    `Automatic verification failed (API error) for project: ${project.projectName}`,
                    `Environment: ${deployment.environmentName}`,
                    `Company ID: ${companyId}`,
                    `Extension: ${extensionInfo.name || "N/A"} ${extensionInfo.version || ""}`,
                    `Publisher: ${extensionInfo.publisher || "N/A"}`,
                    ``,
                    `Deployment ID: ${deployment._id}`,
                    ``,
                    `Could not check extension installation via BC API. Please manually verify in Business Central Extension Management UI.`,
                    ``,
                    `If installed, update status: PATCH /api/deployments/${deployment._id}/status { "status": "completed" }`
                ].join("\n");
                await sendDeploymentEmail(project.notificationEmails, subject, text);
            }
            await deployment.save();
        }

    } catch (error) {
        console.error(`Error verifying extension installation for deployment ${deploymentId}:`, error);
        if (deployment) {
            try {
                deployment.logs.push(`❌ Error during verification: ${error.message}`);
                await deployment.save();
            } catch (saveError) {
                console.error("Error saving verification error:", saveError);
            }
        }
    }
}

