import axios from "axios";

/**
 * Fetch list of companies from Business Central API
 * @param {string} environmentName - BC environment name
 * @param {string} accessToken - OAuth access token
 * @returns {Promise<Array>} Array of company objects with id, name, displayName
 */
export async function getCompanies(environmentName, accessToken) {
    try {
        const url = `https://api.businesscentral.dynamics.com/v2.0/${environmentName}/api/v2.0/companies`;
        
        const response = await axios.get(url, {
            headers: {
                "Authorization": `Bearer ${accessToken}`
            }
        });

        return response.data?.value || response.data || [];
    } catch (error) {
        console.error("Error fetching companies:", error.response?.data || error.message);
        throw new Error(`Failed to fetch companies: ${error.response?.data?.error?.message || error.message}`);
    }
}

/**
 * Get company ID dynamically from BC API
 * If multiple companies exist, returns the first one (or can be filtered by name)
 * @param {string} environmentName - BC environment name
 * @param {string} accessToken - OAuth access token
 * @param {string} companyName - Optional: filter by company name/displayName (case-insensitive)
 * @returns {Promise<{companyId: string|null, availableCompanies: Array, warning?: string}>} Result object with companyId and available companies list
 */
export async function getCompanyId(environmentName, accessToken, companyName = null) {
    try {
        const companies = await getCompanies(environmentName, accessToken);
        
        if (!companies || companies.length === 0) {
            console.warn("⚠️ No companies found in BC environment");
            return { companyId: null, availableCompanies: [] };
        }

        // If companyName is provided, try to find matching company
        if (companyName) {
            const normalizedName = companyName.toLowerCase().trim();
            
            // First, try exact match (case-insensitive)
            let matching = companies.find(company => {
                const name = (company.name || "").toLowerCase();
                const displayName = (company.displayName || "").toLowerCase();
                return name === normalizedName || displayName === normalizedName;
            });
            
            // If no exact match, try partial match
            if (!matching) {
                matching = companies.find(company => {
                    const name = (company.name || "").toLowerCase();
                    const displayName = (company.displayName || "").toLowerCase();
                    return name.includes(normalizedName) || displayName.includes(normalizedName);
                });
            }
            
            if (matching) {
                console.log(`✅ Found company: ${matching.displayName || matching.name} (ID: ${matching.id})`);
                return { 
                    companyId: matching.id, 
                    availableCompanies: companies.map(c => ({ name: c.displayName || c.name, id: c.id }))
                };
            }
            
            // Company name not found - return available companies for better error message
            const availableNames = companies.map(c => c.displayName || c.name);
            console.warn(`⚠️ Company "${companyName}" not found. Available companies:`, availableNames);
            return { 
                companyId: null, 
                availableCompanies: companies.map(c => ({ name: c.displayName || c.name, id: c.id })),
                warning: `Company "${companyName}" not found. Available: ${availableNames.join(", ")}`
            };
        }

        // Default: return first company
        const firstCompany = companies[0];
        console.log(`✅ Using first company: ${firstCompany.displayName || firstCompany.name} (ID: ${firstCompany.id})`);
        
        let warning = null;
        if (companies.length > 1) {
            const availableNames = companies.map(c => c.displayName || c.name).join(", ");
            warning = `Multiple companies found (${companies.length}). Using first company: "${firstCompany.displayName || firstCompany.name}". Available: ${availableNames}`;
            console.log(`ℹ️ ${warning}`);
        }
        
        return { 
            companyId: firstCompany.id, 
            availableCompanies: companies.map(c => ({ name: c.displayName || c.name, id: c.id })),
            warning: warning
        };
    } catch (error) {
        console.error("Error getting company ID:", error.message);
        throw error;
    }
}
