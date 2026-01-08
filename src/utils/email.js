import nodemailer from "nodemailer";

// Simple email utility using SMTP credentials from environment variables
// Required env vars:
// - SMTP_HOST
// - SMTP_PORT
// - SMTP_USER
// - SMTP_PASS
// - SMTP_FROM

let transporter = null;

function getTransporter() {
    if (transporter) return transporter;

    const {
        SMTP_HOST,
        SMTP_PORT,
        SMTP_USER,
        SMTP_PASS,
        SMTP_FROM
    } = process.env;

    if (!SMTP_HOST || !SMTP_PORT || !SMTP_USER || !SMTP_PASS || !SMTP_FROM) {
        console.warn("⚠️ SMTP env vars not fully configured. Email notifications are disabled.");
        return null;
    }

    transporter = nodemailer.createTransport({
        host: SMTP_HOST,
        port: Number(SMTP_PORT),
        secure: Number(SMTP_PORT) === 465,
        auth: {
            user: SMTP_USER,
            pass: SMTP_PASS
        }
    });

    return transporter;
}

export async function sendDeploymentEmail(toEmails, subject, text) {
    try {
        const transport = getTransporter();
        if (!transport) return;

        const filtered = (toEmails || []).filter(Boolean);
        if (!filtered.length) return;

        await transport.sendMail({
            from: process.env.SMTP_FROM,
            to: filtered.join(","),
            subject,
            text
        });

        console.log("✉️ Deployment email sent to:", filtered.join(","));
    } catch (err) {
        console.error("❌ Error sending deployment email:", err.message);
    }
}


