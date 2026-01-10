import sgMail from '@sendgrid/mail';

let sendGridConfigured = false;

function initSendGrid() {
    if (sendGridConfigured) return true;
    
    const apiKey = process.env.SENDGRID_API_KEY;
    const fromEmail = process.env.SENDGRID_FROM_EMAIL;
    
    if (!apiKey || !fromEmail) {
        console.warn("⚠️ SendGrid not configured. Set SENDGRID_API_KEY and SENDGRID_FROM_EMAIL in environment variables.");
        console.warn("⚠️ Email notifications are disabled.");
        return false;
    }
    
    sgMail.setApiKey(apiKey);
    sendGridConfigured = true;
    console.log("✉️ Email service ready - SendGrid configured");
    return true;
}

export async function sendDeploymentEmail(toEmails, subject, text) {
    try {
        if (!initSendGrid()) {
            console.warn("⚠️ Email not sent - SendGrid not configured");
            return;
        }

        const filtered = (toEmails || []).filter(Boolean);
        if (!filtered.length) {
            console.warn("⚠️ Email not sent - no valid email addresses");
            return;
        }

        const msg = {
            to: filtered,
            from: process.env.SENDGRID_FROM_EMAIL,
            subject,
            text,
        };

        await sgMail.send(msg);
        console.log("✉️ Deployment email sent to:", filtered.join(","));
    } catch (err) {
        console.error("❌ Error sending deployment email:", err.message);
        if (err.response) {
            console.error("❌ SendGrid error details:", err.response.body);
        }
        // Don't throw - email failure shouldn't break deployment
    }
}