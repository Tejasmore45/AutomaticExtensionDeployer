import path from "path";
import fs from "fs";
import AdmZip from "adm-zip";

/*
    Parse .app file to extract extension information
    .app files are ZIP archives containing app.json with extension metadata
    Can accept either file path (string) or buffer (Buffer)
*/
export function parseAppFile(filePathOrBuffer) {
    try {
        let zip;
        
        // Check if it's a Buffer (from S3 or memory)
        if (Buffer.isBuffer(filePathOrBuffer)) {
            zip = new AdmZip(filePathOrBuffer);
        } else {
            // It's a file path
            const absolutePath = path.resolve(filePathOrBuffer);
            
            if (!fs.existsSync(absolutePath)) {
                throw new Error(`File not found: ${absolutePath}`);
            }

            // .app files are ZIP archives
            zip = new AdmZip(absolutePath);
        }
        const zipEntries = zip.getEntries();

        // Find app.json entry
        const appJsonEntry = zipEntries.find(entry => 
            entry.entryName === "app.json" || entry.entryName.endsWith("/app.json")
        );

        if (!appJsonEntry) {
            // Fallback: try to extract from filename
            console.log("⚠️ app.json not found in .app file, trying to parse filename");
            const filename = Buffer.isBuffer(filePathOrBuffer) 
                ? "extension.app" 
                : filePathOrBuffer;
            return parseFromFilename(filename);
        }

        // Read app.json
        const appJsonContent = zip.readAsText(appJsonEntry);
        const appData = JSON.parse(appJsonContent);

        return {
            name: appData.name || appData.displayName,
            publisher: appData.publisher,
            version: appData.version,
            id: appData.id
        };
    } catch (error) {
        console.error("Error parsing .app file:", error.message);
        // Fallback to filename parsing
        const filename = Buffer.isBuffer(filePathOrBuffer) 
            ? "extension.app" 
            : filePathOrBuffer;
        return parseFromFilename(filename);
    }
}

/*
    Fallback: Extract extension info from filename
    Pattern: Publisher_Name_version.app or Name_version.app
    Example: "Default Publisher_Hub Le Bas_1.0.0.12.app"
*/
function parseFromFilename(filePath) {
    const filename = path.basename(filePath, ".app");
    
    // Try to match pattern: Publisher_Name_version
    const parts = filename.split("_");
    
    if (parts.length >= 3) {
        // Publisher_Name_version pattern
        const version = parts[parts.length - 1];
        const name = parts.slice(1, -1).join(" ");
        const publisher = parts[0];
        
        return {
            name: name,
            publisher: publisher,
            version: version,
            id: null
        };
    } else if (parts.length === 2) {
        // Name_version pattern
        return {
            name: parts[0],
            publisher: null,
            version: parts[1],
            id: null
        };
    }
    
    // Last resort: just use filename as name
    return {
        name: filename,
        publisher: null,
        version: null,
        id: null
    };
}

