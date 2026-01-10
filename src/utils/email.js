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
        },
        // Add timeout to prevent hanging
        connectionTimeout: 10000, // 10 seconds
        greetingTimeout: 10000,
        socketTimeout: 10000,
        // Additional options for better reliability
        tls: {
            rejectUnauthorized: false // For self-signed certificates (if needed)
        }
    });

    // Verify connection on startup
    transporter.verify().then(() => {
        console.log("✉️ Email service ready - SMTP connection verified");
    }).catch((error) => {
        console.warn("⚠️ Email service configuration issue:", error.message);
        console.warn("⚠️ Emails may not work. Check SMTP settings in environment variables.");
    });

    return transporter;
}

export async function sendDeploymentEmail(toEmails, subject, text) {
    try {
        const transport = getTransporter();
        if (!transport) {
            console.warn("⚠️ Email not sent - SMTP not configured");
            return;
        }

        const filtered = (toEmails || []).filter(Boolean);
        if (!filtered.length) {
            console.warn("⚠️ Email not sent - no valid email addresses");
            return;
        }

        // Add timeout to sendMail operation
        const sendPromise = transport.sendMail({
            from: process.env.SMTP_FROM || process.env.SMTP_USER,
            to: filtered.join(","),
            subject,
            text
        });

        // Wrap with timeout (15 seconds)
        const timeoutPromise = new Promise((_, reject) => 
            setTimeout(() => reject(new Error("Email send timeout")), 15000)
        );

        await Promise.race([sendPromise, timeoutPromise]);

        console.log("✉️ Deployment email sent to:", filtered.join(","));
    } catch (err) {
        // More detailed error logging
        if (err.message.includes("timeout")) {
            console.error("❌ Error sending deployment email: Connection timeout. Check SMTP settings and network.");
        } else if (err.code === "EAUTH") {
            console.error("❌ Error sending deployment email: Authentication failed. Check SMTP_USER and SMTP_PASS.");
        } else if (err.code === "ECONNECTION") {
            console.error("❌ Error sending deployment email: Connection failed. Check SMTP_HOST and SMTP_PORT.");
        } else {
            console.error("❌ Error sending deployment email:", err.message);
            console.error("❌ Error details:", err.code || "Unknown");
        }
        // Don't throw - email failure shouldn't break deployment
    }
}


