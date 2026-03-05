import axios from "axios";

export async function getAccessToken(tenantId, clientId, clientSecret) {
    try {
        const url = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;

        const params = new URLSearchParams();
        params.append("grant_type", "client_credentials");
        params.append("client_id", clientId);
        params.append("client_secret", clientSecret);
        params.append("scope", "https://api.businesscentral.dynamics.com/.default");

        const response = await axios.post(url, params, {
            headers: {
                "Content-Type": "application/x-www-form-urlencoded"
            }
        });

        return response.data.access_token;

    } catch (error) {
        console.error("Error generating BC token:", error.response?.data || error.message);
        throw new Error("Failed to generate access token");
    }
}
