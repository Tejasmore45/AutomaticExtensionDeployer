import axios from "axios";

export async function getUploadStatus(environmentName, companyId, uploadId, accessToken) {
    const url = `https://api.businesscentral.dynamics.com/v2.0/${environmentName}/api/microsoft/automation/v2.0/companies(${companyId})/extensionUpload(${uploadId})`;

    try {
        const response = await axios.get(url, {
            headers: {
                "Authorization": `Bearer ${accessToken}`
            }
        });

        return response.data;
    } catch (error) {
        // If we get 404, the session might have been processed and removed by BC
        // This is common - BC removes the upload session record after processing starts
        if (error.response?.status === 404) {
            // Return a status indicating it's being processed (we can't check status via this endpoint)
            return {
                status: "Processing",
                message: "Upload session no longer available - deployment may be processing",
                is404: true
            };
        }
        throw error;
    }
}

/*
    Check extension deployment status via BC Extension Deployment Status API
    This can tell us if deployment completed/failed even after upload session is removed
*/
export async function getExtensionDeploymentStatus(environmentName, companyId, accessToken) {
    try {
        const url = `https://api.businesscentral.dynamics.com/v2.0/${environmentName}/api/microsoft/automation/v2.0/companies(${companyId})/extensionDeploymentStatus`;
        
        const response = await axios.get(url, {
            headers: {
                "Authorization": `Bearer ${accessToken}`
            }
        });

        return response.data?.value || response.data || [];
    } catch (error) {
        // If API doesn't exist or returns error, return empty array
        if (error.response?.status === 404 || error.response?.status === 501) {
            console.log("⚠️ Extension Deployment Status API not available");
            return null;
        }
        console.error("Error checking extension deployment status:", error.message);
        return null;
    }
}

/*
    Try to find deployment status by checking recent deployment status records
    This is a fallback when upload session is removed (404)
*/
export async function checkDeploymentViaStatusAPI(environmentName, companyId, accessToken, extensionName = null) {
    try {
        const statuses = await getExtensionDeploymentStatus(environmentName, companyId, accessToken);
        if (!statuses || !Array.isArray(statuses) || statuses.length === 0) {
            return null;
        }

        // If caller provided an extensionName, try to find the matching status row.
        // Field names can vary across BC versions, so check a few common ones.
        if (extensionName) {
            const needle = extensionName.toLowerCase().trim();
            const matching = statuses.find(s => {
                const candidates = [
                    s.name,
                    s.displayName,
                    s.appName,
                    s.extensionName
                ].filter(Boolean).map(v => String(v));

                return candidates.some(v => v.toLowerCase().includes(needle));
            });
            if (matching) return matching;
        }

        // Fallback: return the most recent status (BC often returns newest first)
        return statuses[0];
    } catch (error) {
        console.error("Error checking deployment via status API:", error.message);
        return null;
    }
}

/*
    Get list of installed extensions from BC
    This allows us to verify if our extension is actually installed
*/
export async function getInstalledExtensions(environmentName, companyId, accessToken) {
    try {
        const url = `https://api.businesscentral.dynamics.com/v2.0/${environmentName}/api/microsoft/automation/v2.0/companies(${companyId})/extensions`;
        
        const response = await axios.get(url, {
            headers: {
                "Authorization": `Bearer ${accessToken}`
            }
        });

        return response.data?.value || response.data || [];
    } catch (error) {
        if (error.response?.status === 404 || error.response?.status === 501) {
            console.log("⚠️ Extensions API not available");
            return null;
        }
        console.error("Error getting installed extensions:", error.message);
        return null;
    }
}

/*
    Check if extension is installed by matching name, publisher, and/or version
    Returns { found: boolean, matchedExtension: object|null, debugInfo: object } or null if API error
*/
export async function isExtensionInstalled(environmentName, companyId, accessToken, extensionInfo) {
    try {
        const installed = await getInstalledExtensions(environmentName, companyId, accessToken);
        if (!installed || !Array.isArray(installed)) {
            return null; // API error
        }

        const { name, publisher, version } = extensionInfo;
        
        // Log what we're looking for
        console.log("🔍 Searching for extension:", { name, publisher, version });
        console.log(`📋 Found ${installed.length} installed extensions in BC`);
        
        // BC API might return different field names - try multiple variations
        const found = installed.find(ext => {
            // Try different field name variations for name
            const extName = ext.name || ext.displayName || ext.appName || "";
            const extPublisher = ext.publisher || ext.appPublisher || ext.publishedBy || "";
            const extVersion = ext.version || ext.appVersion || ext.versionNumber || "";
            
            // Match by name (case insensitive, partial match)
            const nameMatch = name && extName && 
                (extName.toLowerCase().includes(name.toLowerCase()) || 
                 name.toLowerCase().includes(extName.toLowerCase()));
            
            // Match by publisher (case insensitive, exact or partial)
            const publisherMatch = publisher && extPublisher && 
                (extPublisher.toLowerCase() === publisher.toLowerCase() ||
                 extPublisher.toLowerCase().includes(publisher.toLowerCase()) ||
                 publisher.toLowerCase().includes(extPublisher.toLowerCase()));
            
            // Match by version (exact match)
            const versionMatch = version && extVersion && 
                extVersion === version;

            // More flexible matching:
            // 1. Publisher + Version match (most reliable)
            // 2. Name match (if name exists)
            // 3. Publisher match alone (if publisher is unique enough)
            if (publisherMatch && versionMatch) {
                console.log(`✅ MATCH: Publisher+Version match - ${extPublisher} ${extVersion}`);
                return true;
            }
            
            if (nameMatch) {
                console.log(`✅ MATCH: Name match - ${extName}`);
                return true;
            }
            
            if (publisherMatch && !name) {
                // If we don't have a name, publisher alone is enough
                console.log(`✅ MATCH: Publisher match (no name) - ${extPublisher}`);
                return true;
            }

            return false;
        });

        if (found) {
            console.log("✅ Extension found in BC installed list:", {
                name: found.name || found.displayName,
                publisher: found.publisher || found.appPublisher,
                version: found.version || found.appVersion
            });
        } else {
            console.log("❌ Extension NOT found in BC installed list");
            console.log("📋 Available extensions:", installed.map(ext => ({
                name: ext.name || ext.displayName || "N/A",
                publisher: ext.publisher || ext.appPublisher || "N/A",
                version: ext.version || ext.appVersion || "N/A"
            })).slice(0, 10)); // Log first 10 for debugging
        }

        return {
            found: !!found,
            matchedExtension: found || null,
            searchedFor: { name, publisher, version },
            totalInstalled: installed.length
        };
    } catch (error) {
        console.error("Error checking if extension is installed:", error.message);
        return null; // Error checking
    }
}
