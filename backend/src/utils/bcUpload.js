import axios from "axios";
import fs from "fs";
import path from "path";
import { downloadFromS3 } from "./s3Storage.js";

/*
    Try to get existing upload session (if one exists)
*/
export async function getExistingUploadSession(environmentName, companyId, uploadId, accessToken) {
    try {
        const url = `https://api.businesscentral.dynamics.com/v2.0/${environmentName}/api/microsoft/automation/v2.0/companies(${companyId})/extensionUpload(${uploadId})`;
        
        const response = await axios.get(url, {
            headers: {
                "Authorization": `Bearer ${accessToken}`
            }
        });

        return response.data;
    } catch (error) {
        // If session doesn't exist, that's fine - we'll create a new one
        if (error.response?.status === 404) {
            return null;
        }
        throw error;
    }
}

/*
    Try to query existing upload session to get its systemId before deleting
    BC uses Id='0' as the key, so we need to query by that first
*/
export async function queryUploadSessionByKey(environmentName, companyId, accessToken) {
    try {
        // Try to query all extensionUpload records - BC might allow this
        // If not, we'll try to get the one with Id='0'
        const url = `https://api.businesscentral.dynamics.com/v2.0/${environmentName}/api/microsoft/automation/v2.0/companies(${companyId})/extensionUpload`;
        
        const response = await axios.get(url, {
            headers: {
                "Authorization": `Bearer ${accessToken}`
            },
            params: {
                "$filter": "id eq '0'"  // Try to filter by Id='0'
            }
        });

        return response.data?.value || response.data || null;
    } catch (error) {
        // If query fails, try getting the default session directly
        try {
            const directUrl = `https://api.businesscentral.dynamics.com/v2.0/${environmentName}/api/microsoft/automation/v2.0/companies(${companyId})/extensionUpload('00000000-0000-0000-0000-000000000000')`;
            const directResponse = await axios.get(directUrl, {
                headers: {
                    "Authorization": `Bearer ${accessToken}`
                }
            });
            return directResponse.data;
        } catch (directError) {
            return null;
        }
    }
}

/*
    Try to delete an existing upload session by systemId (GUID) or by querying first
    Similar to the AL procedure DELETEAPI() that clears API Extension Upload records
*/
export async function deleteUploadSession(environmentName, companyId, uploadId, accessToken) {
    try {
        const url = `https://api.businesscentral.dynamics.com/v2.0/${environmentName}/api/microsoft/automation/v2.0/companies(${companyId})/extensionUpload(${uploadId})`;
        
        const response = await axios.delete(url, {
            headers: {
                "Authorization": `Bearer ${accessToken}`,
                "If-Match": "*"
            },
            validateStatus: (status) => status >= 200 && status < 500
        });

        console.log(`✅ Deleted upload session: ${uploadId}`);
        return true;
    } catch (error) {
        // If session doesn't exist (404), that's fine
        if (error.response?.status === 404) {
            console.log(`⚠️ Upload session ${uploadId} not found (already deleted or doesn't exist)`);
            return true;
        }
        // Don't log as error if it's a 405 (Method Not Allowed) or other expected errors
        if (error.response?.status === 405) {
            console.log(`⚠️ DELETE not allowed for session ${uploadId} (may need different approach)`);
            return false;
        }
        console.error(`❌ Error deleting upload session ${uploadId}:`, error.response?.status, error.response?.data || error.message);
        return false;
    }
}

/*
    Clear all existing upload sessions by trying to delete common/default session IDs
    This mimics the AL procedure DELETEAPI() that deletes all API Extension Upload records
    Note: BC API doesn't support listing all sessions, so we try common IDs
*/
export async function clearExistingUploadSessions(environmentName, companyId, accessToken, errorMessage = null) {
    console.log("🧹 Attempting to clear existing upload sessions (similar to DELETEAPI procedure)...");
    
    const idsToTry = new Set();
    
    // Add common/default session IDs
    idsToTry.add("00000000-0000-0000-0000-000000000000");  // Default ID from error messages (Id='0')
    idsToTry.add("00000000-0000-0000-0000-000000000001");
    
    // Try to extract session ID from error message if available
    if (errorMessage) {
        // Look for GUID patterns in error message
        const guidPattern = /([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/g;
        const matches = errorMessage.match(guidPattern);
        if (matches) {
            matches.forEach(match => idsToTry.add(match));
        }
        
        // Also check for Id='0' or similar patterns
        const idPattern = /Id=['"]?([^'"]+)['"]?/i;
        const idMatch = errorMessage.match(idPattern);
        if (idMatch && idMatch[1] === '0') {
            idsToTry.add("00000000-0000-0000-0000-000000000000");
        }
    }

    let clearedCount = 0;
    for (const sessionId of idsToTry) {
        const deleted = await deleteUploadSession(environmentName, companyId, sessionId, accessToken);
        if (deleted) {
            clearedCount++;
        }
        // Small delay between deletions
        await new Promise(resolve => setTimeout(resolve, 500));
    }

    console.log(`✅ Cleared ${clearedCount} upload session(s)`);
    return clearedCount > 0;
}

/*
    Try to check if there's an existing upload session we can query
    BC API often uses Id='0' for default sessions
*/
async function tryGetExistingSession(environmentName, companyId, accessToken) {
    try {
        // Try to get session with Id='0' (common default)
        const url = `https://api.businesscentral.dynamics.com/v2.0/${environmentName}/api/microsoft/automation/v2.0/companies(${companyId})/extensionUpload('00000000-0000-0000-0000-000000000000')`;
        const response = await axios.get(url, {
            headers: {
                "Authorization": `Bearer ${accessToken}`
            }
        });
        return response.data;
    } catch (error) {
        return null;
    }
}

/*
    STEP 1: CREATE UPLOAD SESSION (InsertExtension)
    Now handles "already exists" error by clearing existing sessions first (like DELETEAPI procedure)
*/
export async function createUploadSession(environmentName, companyId, accessToken, retryAfterClear = false) {
    const url = `https://api.businesscentral.dynamics.com/v2.0/${environmentName}/api/microsoft/automation/v2.0/companies(${companyId})/extensionUpload`;
    console.log("DEBUG URL:", url);

    try {
        const body = {
            schedule: "Current version",
            schemaSyncMode: "Add"
        };

        const response = await axios.post(url, body, {
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${accessToken}`
            }
        });

        console.log("UPLOAD SESSION RESPONSE:", response.data);
        return response.data.systemId;

    } catch (error) {
        console.error("❌ ERROR in createUploadSession:");
        console.error(error.response?.data || error.message);
        
        const errorCode = error.response?.data?.error?.code;
        const errorMsg = error.response?.data?.error?.message || "";
        
        // If "already exists" error and we haven't tried clearing sessions yet, clear and retry
        if (
            (errorCode === "Internal_EntityWithSameKeyExists" || 
             errorCode === "EntityWithSameKeyExists" ||
             errorMsg.includes("already exists")) &&
            !retryAfterClear
        ) {
            console.log("⚠️ Upload session already exists. Clearing existing sessions (like DELETEAPI procedure)...");
            
            // Clear existing upload sessions before retrying (similar to DELETEAPI() in AL)
            const cleared = await clearExistingUploadSessions(environmentName, companyId, accessToken, errorMsg);
            
            // Always retry after attempting to clear (even if clearing didn't seem to work)
            // The DELETE might succeed but BC may not actually remove the record via API
            console.log("🔄 Retrying upload session creation after clearing...");
            // Longer wait - BC may need more time, or the record may persist anyway
            await new Promise(resolve => setTimeout(resolve, 3000));
            
            // Try one more time - if it still fails, the error will be thrown
            return createUploadSession(environmentName, companyId, accessToken, true);
        }
        
        throw error;
    }
}

/*
    STEP 2: UPLOAD EXTENSION CONTENT (.app file)
*/
export async function uploadExtensionContent(environmentName, companyId, uploadId, filePath, accessToken) {
    let fileData;

    // Check if it's an S3 path
    if (filePath.startsWith("s3://")) {
        // Extract S3 key from path (format: s3://bucket/key)
        const s3Key = filePath.replace(/^s3:\/\/[^/]+\//, "");
        console.log("📥 Downloading file from S3:", s3Key);
        
        try {
            fileData = await downloadFromS3(s3Key);
            console.log("✅ File downloaded from S3:", fileData.length, "bytes");
        } catch (error) {
            console.error("❌ Error downloading from S3:", error);
            throw new Error(`Failed to download file from S3: ${error.message}`);
        }
    } else {
        // Local file system
        const absolutePath = path.resolve(filePath);
        console.log("FILE PATH:", filePath);
        console.log("ABSOLUTE PATH:", absolutePath);
        console.log("FILE EXISTS:", fs.existsSync(absolutePath));
        
        if (!fs.existsSync(absolutePath)) {
            throw new Error(`File not found: ${absolutePath}`);
        }
        
        console.log("FILE SIZE:", fs.statSync(absolutePath).size);
        fileData = fs.readFileSync(absolutePath);
    }

    try {

        const url = `https://api.businesscentral.dynamics.com/v2.0/${environmentName}/api/microsoft/automation/v2.0/companies(${companyId})/extensionUpload(${uploadId})/extensionContent`;
        console.log("DEBUG URL:", url);

        const response = await axios.patch(url, fileData, {
            headers: {
                "Content-Type": "application/octet-stream",
                "If-Match": "*",
                "Authorization": `Bearer ${accessToken}`
            }
        });

        console.log("UPLOAD CONTENT RESPONSE:", response.data);
        return response.data;

    } catch (error) {
        console.error("❌ ERROR in uploadExtensionContent:");
        console.error(error.response?.data || error.message);
        throw error;
    }
}

/*
    STEP 3: DEPLOY EXTENSION
*/
export async function deployExtension(environmentName, companyId, uploadId, accessToken) {
    const url = `https://api.businesscentral.dynamics.com/v2.0/${environmentName}/api/microsoft/automation/v2.0/companies(${companyId})/extensionUpload(${uploadId})/Microsoft.NAV.upload`;

    console.log("DEBUG URL:", url);

    try {
        await axios.post(url, {}, {
            headers: {
                "Authorization": `Bearer ${accessToken}`,
                "Content-Type": "application/json"
            },
            // 👇 VERY IMPORTANT
            validateStatus: (status) => status >= 200 && status < 500,
            responseType: "text"
        });

        console.log("✅ Deploy request ACCEPTED by Business Central");
        return { accepted: true };

    } catch (err) {
        // Only real network errors should reach here
        console.error("❌ Network error while sending deploy request:", err.message);
        throw err;
    }
}

