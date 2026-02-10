require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { google } = require('googleapis');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// File to store owner's tokens (persisted)
const TOKENS_FILE = path.join(__dirname, 'owner-tokens.json');
const BOOKINGS_FILE = path.join(__dirname, 'bookings.json');

// Configuration
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const REDIRECT_URI = process.env.REDIRECT_URI || `http://localhost:${PORT}/auth/callback`;
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5500/meet-scheduler.html';
const OWNER_EMAIL = process.env.OWNER_EMAIL || 'himanshu@aqbee.com';
const OWNER_NAME = process.env.OWNER_NAME || 'Himanshu Shekhar';

// Scheduling window configuration (matching your Google Calendar Appointment Schedule)
const SCHEDULING_CONFIG = {
    maxDaysInAdvance: 45,      // Maximum 45 days in advance
    minHoursNotice: 0.5,       // Minimum 30 minutes before appointment
    meetingDuration: 30,       // 30 minutes per meeting
    slotInterval: 10,          // Generate slots every 10 minutes
    timezone: 'Asia/Kolkata'   // IST timezone
};

// Working hours configuration (IST)
// This will be used as fallback if calendar settings can't be fetched
const DEFAULT_WORKING_HOURS = {
    0: { start: '10:00', end: '24:00' },  // Sunday: 2 PM - 11 PM
    1: { start: '10:00', end: '24:00' },  // Monday: 4:15 PM - 11 PM
    2: { start: '10:00', end: '24:00' },  // Tuesday
    3: { start: '10:00', end: '24:00' },  // Wednesday
    4: { start: '10:00', end: '24:00' },  // Thursday
    5: { start: '10:00', end: '24:00' },  // Friday
    6: { start: '10:00', end: '24:00' }   // Saturday
};

// OTP Storage (in-memory with expiration)
const otpStore = new Map();
const OTP_EXPIRY_MINUTES = 10;

// Get authenticated OAuth2 client
async function getAuthenticatedClient() {
    const tokens = loadOwnerTokens();
    if (!tokens) return null;

    const oauth2Client = createOAuth2Client();
    oauth2Client.setCredentials(tokens);

    // Refresh token if needed
    if (tokens.expiry_date && Date.now() >= tokens.expiry_date - 60000) {
        try {
            const { credentials } = await oauth2Client.refreshAccessToken();
            saveOwnerTokens(credentials);
            oauth2Client.setCredentials(credentials);
        } catch (error) {
            console.error('Token refresh error:', error);
            return null;
        }
    }

    return oauth2Client;
}

// Send email using Gmail API (uses existing OAuth credentials)
async function sendEmailViaGmailAPI(to, subject, htmlBody) {
    const oauth2Client = await getAuthenticatedClient();
    if (!oauth2Client) {
        throw new Error('Gmail API not authenticated');
    }

    const gmail = google.gmail({ version: 'v1', auth: oauth2Client });

    // Create email in RFC 2822 format
    const emailLines = [
        `To: ${to}`,
        `From: "${OWNER_NAME}" <${OWNER_EMAIL}>`,
        `Subject: ${subject}`,
        'MIME-Version: 1.0',
        'Content-Type: text/html; charset=utf-8',
        '',
        htmlBody
    ];
    const email = emailLines.join('\r\n');

    // Encode to base64url
    const encodedEmail = Buffer.from(email)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');

    await gmail.users.messages.send({
        userId: 'me',
        requestBody: {
            raw: encodedEmail
        }
    });
}

// Generate 6-digit OTP
function generateOTP() {
    return Math.floor(100000 + Math.random() * 900000).toString();
}

// Verify OTP
function verifyOTP(email, otp) {
    const normalizedEmail = email.toLowerCase().trim();
    const stored = otpStore.get(normalizedEmail);

    if (!stored) {
        return { valid: false, error: 'No OTP found. Please request a new code.' };
    }

    if (Date.now() > stored.expiresAt) {
        otpStore.delete(normalizedEmail);
        return { valid: false, error: 'OTP has expired. Please request a new code.' };
    }

    stored.attempts++;
    if (stored.attempts > 5) {
        otpStore.delete(normalizedEmail);
        return { valid: false, error: 'Too many failed attempts. Please request a new code.' };
    }

    if (stored.otp !== otp) {
        return { valid: false, error: 'Invalid OTP. Please try again.' };
    }

    // OTP is valid - mark as verified but don't delete yet (needed for booking)
    stored.verified = true;
    return { valid: true };
}

// Check if email is verified
function isEmailVerified(email) {
    const normalizedEmail = email.toLowerCase().trim();
    const stored = otpStore.get(normalizedEmail);
    return stored && stored.verified && Date.now() <= stored.expiresAt;
}

// Clear verified OTP after successful booking
function clearOTP(email) {
    const normalizedEmail = email.toLowerCase().trim();
    otpStore.delete(normalizedEmail);
}

// CORS configuration
app.use(cors({
    origin: [
        FRONTEND_URL,
        'https://himanshu-shekhar.com',
        'https://www.himanshu-shekhar.com'
    ],
    credentials: true
}));

app.use(express.json({ limit: '10kb' }));

// Create OAuth2 client
function createOAuth2Client() {
    return new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);
}

// In-memory token cache (for Vercel serverless)
let cachedTokens = null;

// Load owner tokens (from env var for Vercel, file for local)
function loadOwnerTokens() {
    // First check in-memory cache
    if (cachedTokens) {
        return cachedTokens;
    }

    // Check environment variable (for Vercel)
    if (process.env.GOOGLE_TOKENS) {
        try {
            cachedTokens = JSON.parse(process.env.GOOGLE_TOKENS);
            return cachedTokens;
        } catch (error) {
            console.error('Error parsing GOOGLE_TOKENS env var:', error);
        }
    }

    // Fall back to file (for local development)
    try {
        if (fs.existsSync(TOKENS_FILE)) {
            const data = fs.readFileSync(TOKENS_FILE, 'utf8');
            cachedTokens = JSON.parse(data);
            return cachedTokens;
        }
    } catch (error) {
        console.error('Error loading tokens from file:', error);
    }
    return null;
}

// Save owner tokens
function saveOwnerTokens(tokens) {
    // Always update cache
    cachedTokens = tokens;

    // Try to save to file (works locally, fails silently on Vercel)
    try {
        fs.writeFileSync(TOKENS_FILE, JSON.stringify(tokens, null, 2));
        console.log('Owner tokens saved to file');
    } catch (error) {
        // On Vercel, file write fails - that's expected
        // The token will be shown to user to save as env var
        console.log('Could not save to file (expected on Vercel):', error.message);
    }
}

// Load bookings from file
function loadBookings() {
    try {
        if (fs.existsSync(BOOKINGS_FILE)) {
            const data = fs.readFileSync(BOOKINGS_FILE, 'utf8');
            return JSON.parse(data);
        }
    } catch (error) {
        console.error('Error loading bookings:', error);
    }
    return [];
}

// Save booking to file
function saveBooking(booking) {
    try {
        const bookings = loadBookings();
        bookings.push(booking);
        fs.writeFileSync(BOOKINGS_FILE, JSON.stringify(bookings, null, 2));
    } catch (error) {
        console.error('Error saving booking:', error);
    }
}

// Check if owner is authenticated
function isOwnerAuthenticated() {
    const tokens = loadOwnerTokens();
    return tokens && tokens.access_token;
}

// Get authenticated calendar client
async function getCalendarClient() {
    const tokens = loadOwnerTokens();
    if (!tokens) return null;

    const oauth2Client = createOAuth2Client();
    oauth2Client.setCredentials(tokens);

    // Refresh token if needed
    if (tokens.expiry_date && Date.now() >= tokens.expiry_date - 60000) {
        try {
            const { credentials } = await oauth2Client.refreshAccessToken();
            saveOwnerTokens(credentials);
            oauth2Client.setCredentials(credentials);
        } catch (error) {
            console.error('Token refresh error:', error);
            return null;
        }
    }

    return google.calendar({ version: 'v3', auth: oauth2Client });
}

// Convert time string to minutes from midnight
function timeToMinutes(timeStr) {
    const [hours, minutes] = timeStr.split(':').map(Number);
    return hours * 60 + minutes;
}

// Convert IST time to UTC Date
function istToUTC(year, month, day, hours, minutes) {
    // IST is UTC+5:30
    let utcHours = hours - 5;
    let utcMinutes = minutes - 30;
    let utcDay = day;

    if (utcMinutes < 0) {
        utcMinutes += 60;
        utcHours -= 1;
    }
    if (utcHours < 0) {
        utcHours += 24;
        utcDay -= 1;
    }

    return new Date(Date.UTC(year, month - 1, utcDay, utcHours, utcMinutes, 0, 0));
}

// Format time for display (IST)
function formatTimeDisplay(hours, minutes) {
    // Handle 24:00 as midnight (12 AM)
    const normalizedHours = hours === 24 ? 0 : hours;
    const displayHour = normalizedHours > 12 ? normalizedHours - 12 : (normalizedHours === 0 ? 12 : normalizedHours);
    const period = normalizedHours >= 12 ? 'PM' : 'AM';
    return `${displayHour}:${minutes.toString().padStart(2, '0')} ${period}`;
}

// Health check
app.get('/', (req, res) => {
    const tokens = loadOwnerTokens();
    const authenticated = isOwnerAuthenticated();
    res.json({
        status: 'ok',
        service: 'Meeting Scheduler API',
        ownerConnected: authenticated,
        hasTokens: !!tokens,
        hasRefreshToken: !!(tokens?.refresh_token),
        tokenScopes: tokens?.scope || null,
        setupUrl: authenticated ? null : '/auth/setup',
        config: {
            maxDaysInAdvance: SCHEDULING_CONFIG.maxDaysInAdvance,
            minHoursNotice: SCHEDULING_CONFIG.minHoursNotice,
            meetingDuration: SCHEDULING_CONFIG.meetingDuration
        }
    });
});

// Debug endpoint removed for security - use /api/status instead

// Owner setup - One time Google OAuth
app.get('/auth/setup', (req, res) => {
    if (isOwnerAuthenticated()) {
        return res.send(`
            <html>
                <body style="font-family: sans-serif; padding: 40px; text-align: center;">
                    <h1>Already Connected!</h1>
                    <p>Your Google Calendar is already connected.</p>
                    <p><a href="/auth/disconnect">Disconnect</a> | <a href="/">Back to API</a></p>
                </body>
            </html>
        `);
    }

    const oauth2Client = createOAuth2Client();
    const authUrl = oauth2Client.generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent',
        scope: [
            'https://www.googleapis.com/auth/calendar',
            'https://www.googleapis.com/auth/calendar.events',
            'https://www.googleapis.com/auth/calendar.settings.readonly',
            'https://www.googleapis.com/auth/gmail.send',
            'https://www.googleapis.com/auth/gmail.readonly'
        ]
    });

    res.redirect(authUrl);
});

// OAuth callback
app.get('/auth/callback', async (req, res) => {
    const { code, error } = req.query;

    if (error) {
        return res.send(`<html><body><h1>Error: ${error}</h1></body></html>`);
    }

    if (!code) {
        return res.send(`<html><body><h1>Error: No authorization code</h1></body></html>`);
    }

    try {
        const oauth2Client = createOAuth2Client();
        const { tokens } = await oauth2Client.getToken(code);
        saveOwnerTokens(tokens);

        // Check if we're on Vercel (read-only filesystem)
        const isVercel = process.env.VERCEL === '1';
        const tokenJson = JSON.stringify(tokens);

        if (isVercel) {
            // Show token for manual env var setup on Vercel
            res.send(`
                <html>
                    <body style="font-family: sans-serif; padding: 40px; max-width: 800px; margin: 0 auto;">
                        <h1 style="color: green;">✓ Authentication Successful!</h1>
                        <p><strong>Important:</strong> Vercel has a read-only filesystem. You need to save the token as an environment variable.</p>
                        <h3>Step 1: Copy this token:</h3>
                        <textarea id="token" style="width: 100%; height: 150px; font-family: monospace; font-size: 12px;" readonly>${tokenJson}</textarea>
                        <button onclick="navigator.clipboard.writeText(document.getElementById('token').value); this.textContent='Copied!'" style="margin-top: 10px; padding: 10px 20px; cursor: pointer;">Copy Token</button>
                        <h3>Step 2: Add to Vercel</h3>
                        <ol>
                            <li>Go to your <a href="https://vercel.com" target="_blank">Vercel Dashboard</a></li>
                            <li>Select your project → Settings → Environment Variables</li>
                            <li>Add new variable: <code>GOOGLE_TOKENS</code></li>
                            <li>Paste the token as the value</li>
                            <li>Click Save and Redeploy</li>
                        </ol>
                        <p><a href="${FRONTEND_URL}">Go to Scheduler</a></p>
                    </body>
                </html>
            `);
        } else {
            res.send(`
                <html>
                    <body style="font-family: sans-serif; padding: 40px; text-align: center;">
                        <h1 style="color: green;">Success!</h1>
                        <p>Your Google Calendar is now connected.</p>
                        <p><a href="${FRONTEND_URL}">${FRONTEND_URL}</a></p>
                    </body>
                </html>
            `);
        }
    } catch (error) {
        console.error('Token exchange error:', error);
        res.send(`<html><body><h1>Error</h1><p>${error.message}</p></body></html>`);
    }
});

// Disconnect calendar
app.get('/auth/disconnect', (req, res) => {
    try {
        if (fs.existsSync(TOKENS_FILE)) {
            fs.unlinkSync(TOKENS_FILE);
        }
        res.send(`
            <html>
                <body style="font-family: sans-serif; padding: 40px; text-align: center;">
                    <h1>Disconnected</h1>
                    <p><a href="/auth/setup">Reconnect</a></p>
                </body>
            </html>
        `);
    } catch (error) {
        res.send(`<html><body><h1>Error</h1><p>${error.message}</p></body></html>`);
    }
});

// API Status
app.get('/api/status', (req, res) => {
    res.json({
        available: isOwnerAuthenticated(),
        owner: OWNER_NAME,
        config: SCHEDULING_CONFIG
    });
});

// Get scheduling configuration
app.get('/api/config', (req, res) => {
    res.json({
        success: true,
        config: {
            maxDaysInAdvance: SCHEDULING_CONFIG.maxDaysInAdvance,
            minHoursNotice: SCHEDULING_CONFIG.minHoursNotice,
            meetingDuration: SCHEDULING_CONFIG.meetingDuration,
            timezone: SCHEDULING_CONFIG.timezone
        }
    });
});

// Get available dates for a month
app.get('/api/available-dates', async (req, res) => {
    // Prevent caching to always get fresh data
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');

    const calendar = await getCalendarClient();
    if (!calendar) {
        return res.status(503).json({
            success: false,
            error: 'Calendar not connected'
        });
    }

    const { month, year } = req.query;

    if (!month || !year) {
        return res.status(400).json({
            success: false,
            error: 'Month and year parameters required'
        });
    }

    const monthNum = parseInt(month);
    const yearNum = parseInt(year);
    const daysInMonth = new Date(yearNum, monthNum, 0).getDate();

    const now = new Date();
    const minBookingTime = new Date(now.getTime() + SCHEDULING_CONFIG.minHoursNotice * 60 * 60 * 1000);
    const maxBookingDate = new Date(now.getTime() + SCHEDULING_CONFIG.maxDaysInAdvance * 24 * 60 * 60 * 1000);

    const availableDates = [];

    for (let day = 1; day <= daysInMonth; day++) {
        const checkDate = new Date(yearNum, monthNum - 1, day);
        checkDate.setHours(23, 59, 59, 999); // End of day

        // Check if date is within booking window
        if (checkDate >= minBookingTime && checkDate <= maxBookingDate) {
            const dateStr = `${yearNum}-${String(monthNum).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            availableDates.push(dateStr);
        }
    }

    res.json({
        success: true,
        month: monthNum,
        year: yearNum,
        duration: SCHEDULING_CONFIG.meetingDuration,
        maxDaysInAdvance: SCHEDULING_CONFIG.maxDaysInAdvance,
        minHoursNotice: SCHEDULING_CONFIG.minHoursNotice,
        availableDates
    });
});

// Get available time slots for a specific date
app.get('/api/availability', async (req, res) => {
    // Prevent caching to always get fresh availability
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');

    const { date } = req.query;

    if (!date) {
        return res.status(400).json({
            success: false,
            error: 'Date parameter required (YYYY-MM-DD format)'
        });
    }

    const calendar = await getCalendarClient();
    if (!calendar) {
        return res.status(503).json({
            success: false,
            error: 'Calendar not connected'
        });
    }

    try {
        const [year, month, day] = date.split('-').map(Number);
        const now = new Date();
        const duration = SCHEDULING_CONFIG.meetingDuration;

        // Check if date is within booking window
        const requestedDate = new Date(year, month - 1, day);
        const minBookingTime = new Date(now.getTime() + SCHEDULING_CONFIG.minHoursNotice * 60 * 60 * 1000);
        const maxBookingDate = new Date(now.getTime() + SCHEDULING_CONFIG.maxDaysInAdvance * 24 * 60 * 60 * 1000);

        if (requestedDate > maxBookingDate) {
            return res.json({
                success: true,
                date,
                duration,
                availableSlots: [],
                message: `Bookings are only available up to ${SCHEDULING_CONFIG.maxDaysInAdvance} days in advance`
            });
        }

        // Get working hours for this day of week
        const dayOfWeek = new Date(year, month - 1, day).getDay();
        const workingHours = DEFAULT_WORKING_HOURS[dayOfWeek];

        if (!workingHours) {
            return res.json({
                success: true,
                date,
                duration,
                availableSlots: [],
                message: 'No availability on this day'
            });
        }

        // Create time range for the day (in UTC)
        const dayStartUTC = istToUTC(year, month, day, 0, 0);
        const dayEndUTC = istToUTC(year, month, day, 23, 59);

        // Get busy times from Google Calendar
        const freeBusyResponse = await calendar.freebusy.query({
            requestBody: {
                timeMin: dayStartUTC.toISOString(),
                timeMax: dayEndUTC.toISOString(),
                timeZone: SCHEDULING_CONFIG.timezone,
                items: [{ id: 'primary' }]
            }
        });

        const busyPeriods = freeBusyResponse.data.calendars.primary.busy || [];

        // Generate available slots
        const availableSlots = [];
        const startMinutes = timeToMinutes(workingHours.start);
        const endMinutes = timeToMinutes(workingHours.end);

        let currentMinutes = startMinutes;

        // Generate slots - last slot must END at or before endMinutes
        while (currentMinutes + duration <= endMinutes) {
            const slotHour = Math.floor(currentMinutes / 60);
            const slotMinute = currentMinutes % 60;

            const slotStartUTC = istToUTC(year, month, day, slotHour, slotMinute);
            const slotEndUTC = new Date(slotStartUTC.getTime() + duration * 60 * 1000);

            // Check minimum notice requirement
            if (slotStartUTC.getTime() > minBookingTime.getTime()) {
                // Check if slot overlaps with any busy period
                const isBusy = busyPeriods.some(busy => {
                    const busyStart = new Date(busy.start);
                    const busyEnd = new Date(busy.end);
                    return slotStartUTC < busyEnd && slotEndUTC > busyStart;
                });

                if (!isBusy) {
                    availableSlots.push({
                        start: slotStartUTC.toISOString(),
                        end: slotEndUTC.toISOString(),
                        display: formatTimeDisplay(slotHour, slotMinute)
                    });
                }
            }

            currentMinutes += SCHEDULING_CONFIG.slotInterval;
        }

        res.json({
            success: true,
            date,
            duration,
            minHoursNotice: SCHEDULING_CONFIG.minHoursNotice,
            availableSlots
        });

    } catch (error) {
        console.error('Availability check error:', error);

        if (error.code === 401 || error.message?.includes('invalid_grant')) {
            try { fs.unlinkSync(TOKENS_FILE); } catch (e) {}
            return res.status(503).json({
                success: false,
                error: 'Calendar connection expired'
            });
        }

        res.status(500).json({
            success: false,
            error: 'Failed to check availability'
        });
    }
});

// Check if a specific slot is still available (double-check before booking)
app.post('/api/check-slot', async (req, res) => {
    const { startTime, endTime } = req.body;

    if (!startTime || !endTime) {
        return res.status(400).json({
            success: false,
            error: 'startTime and endTime required'
        });
    }

    const calendar = await getCalendarClient();
    if (!calendar) {
        return res.status(503).json({
            success: false,
            error: 'Calendar not connected'
        });
    }

    try {
        const slotStart = new Date(startTime);
        const slotEnd = new Date(endTime);
        const now = new Date();

        // Check minimum notice
        const minBookingTime = new Date(now.getTime() + SCHEDULING_CONFIG.minHoursNotice * 60 * 60 * 1000);
        if (slotStart < minBookingTime) {
            return res.json({
                success: true,
                available: false,
                reason: `Bookings require at least ${SCHEDULING_CONFIG.minHoursNotice} hours notice`
            });
        }

        // Check maximum advance booking
        const maxBookingDate = new Date(now.getTime() + SCHEDULING_CONFIG.maxDaysInAdvance * 24 * 60 * 60 * 1000);
        if (slotStart > maxBookingDate) {
            return res.json({
                success: true,
                available: false,
                reason: `Bookings are only available up to ${SCHEDULING_CONFIG.maxDaysInAdvance} days in advance`
            });
        }

        // Check if slot is free
        const freeBusyResponse = await calendar.freebusy.query({
            requestBody: {
                timeMin: slotStart.toISOString(),
                timeMax: slotEnd.toISOString(),
                timeZone: SCHEDULING_CONFIG.timezone,
                items: [{ id: 'primary' }]
            }
        });

        const busyPeriods = freeBusyResponse.data.calendars.primary.busy || [];
        const isAvailable = busyPeriods.length === 0;

        res.json({
            success: true,
            available: isAvailable,
            reason: isAvailable ? null : 'This time slot has already been booked'
        });

    } catch (error) {
        console.error('Slot check error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to check slot availability'
        });
    }
});

// Blocked disposable email domains
const BLOCKED_EMAIL_DOMAINS = [
    'yopmail.com', 'tempmail.com', 'throwaway.email', 'guerrillamail.com',
    'mailinator.com', '10minutemail.com', 'temp-mail.org', 'fakeinbox.com',
    'trashmail.com', 'dispostable.com', 'maildrop.cc', 'getnada.com'
];

// Blocked public/free email domains - only business emails allowed
const BLOCKED_PUBLIC_DOMAINS = [
    'gmail.com', 'yahoo.com', 'yahoo.in', 'yahoo.co.in', 'outlook.com', 'hotmail.com',
    'live.com', 'msn.com', 'aol.com', 'icloud.com', 'me.com', 'mac.com',
    'protonmail.com', 'proton.me', 'zoho.com', 'mail.com', 'gmx.com', 'gmx.net',
    'rediffmail.com', 'yandex.com', 'tutanota.com', 'fastmail.com'
];

// Test/demo emails that bypass restrictions (loaded from env, empty in production)
const TEST_EMAILS = process.env.TEST_EMAILS ? process.env.TEST_EMAILS.split(',').map(e => e.trim().toLowerCase()) : [];

// Send OTP for email verification
app.post('/api/send-otp', async (req, res) => {
    const { email } = req.body;

    if (!email) {
        return res.status(400).json({
            success: false,
            error: 'Email is required'
        });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
        return res.status(400).json({
            success: false,
            error: 'Please enter a valid email address'
        });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const emailDomain = normalizedEmail.split('@')[1];

    // Skip domain checks for test emails
    if (!TEST_EMAILS.includes(normalizedEmail)) {
        // Block disposable email domains
        if (BLOCKED_EMAIL_DOMAINS.includes(emailDomain)) {
            return res.status(400).json({
                success: false,
                error: 'Temporary email services are not allowed. Please use your company email.'
            });
        }

        // Block public/free email domains
        if (BLOCKED_PUBLIC_DOMAINS.includes(emailDomain)) {
            return res.status(400).json({
                success: false,
                error: 'Please use your company email address. Public email domains (Gmail, Yahoo, etc.) are not allowed.'
            });
        }
    }

    // Check if this email already has a future booking (skip for test emails)
    if (!TEST_EMAILS.includes(normalizedEmail)) {
        const existingBookings = loadBookings();
        const now = new Date();

        const hasFutureBooking = existingBookings.some(booking => {
            const bookingStart = new Date(booking.startTime);
            return booking.email.toLowerCase().trim() === normalizedEmail && bookingStart > now;
        });

        if (hasFutureBooking) {
            return res.status(409).json({
                success: false,
                error: 'You already have an upcoming meeting scheduled. Only one future booking per email is allowed.'
            });
        }
    }

    // Rate limit OTP requests (max 3 per hour per email)
    const existingOtp = otpStore.get(normalizedEmail);
    const requestCount = existingOtp?.requestCount || 0;
    const firstRequestTime = existingOtp?.firstRequestTime || Date.now();

    // Reset rate limit after 1 hour
    const isRateLimitExpired = Date.now() - firstRequestTime >= 60 * 60 * 1000;

    if (!isRateLimitExpired && requestCount >= 3) {
        return res.status(429).json({
            success: false,
            error: 'Too many OTP requests. Please try again later.'
        });
    }

    try {
        const otp = generateOTP();

        // Store OTP with rate limiting info
        otpStore.set(normalizedEmail, {
            otp,
            expiresAt: Date.now() + (OTP_EXPIRY_MINUTES * 60 * 1000),
            attempts: 0,
            requestCount: isRateLimitExpired ? 1 : requestCount + 1,
            firstRequestTime: isRateLimitExpired ? Date.now() : firstRequestTime
        });

        // Send OTP email via Gmail API
        const emailHtml = `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 420px; margin: 0 auto; background: #fff;">
                <div style="padding: 16px; text-align: center; border-bottom: 1px solid #eee;">
                    <img src="https://himanshu-shekhar.com/aqbee-logo.png" alt="AQBEE Innovations" style="height: 32px; width: auto;">
                </div>
                <div style="padding: 20px 16px; text-align: center;">
                    <p style="color: #64748b; font-size: 13px; margin: 0 0 12px;">Your verification code is</p>
                    <div style="background: #f1f5f9; border-radius: 6px; padding: 12px 20px; display: inline-block;">
                        <span style="font-size: 28px; font-weight: 700; letter-spacing: 6px; color: #1e293b; font-family: monospace;">${otp}</span>
                    </div>
                    <p style="color: #94a3b8; font-size: 11px; margin: 12px 0 0;">Expires in ${OTP_EXPIRY_MINUTES} minutes</p>
                </div>
                <div style="border-top: 1px solid #eee; margin: 0 16px;"></div>
                <div style="padding: 16px; text-align: center;">
                    <p style="color: #1e293b; font-size: 13px; font-weight: 600; margin: 0 0 6px;">Himanshu Shekhar</p>
                    <p style="color: #64748b; font-size: 11px; margin: 0 0 10px; line-height: 1.4;">
                        Salesforce Architect & Developer with 7+ years building systems that scale. From complex integrations to AppExchange apps—clean, governor-limit-friendly code.
                    </p>
                    <div>
                        <a href="https://www.upwork.com/freelancers/salesforcecertifiedexpert" style="color: #14a800; text-decoration: none; font-size: 10px; font-weight: 500; margin: 0 4px;">Upwork</a>
                        <span style="color: #ddd;">|</span>
                        <a href="https://github.com/shekharh500" style="color: #333; text-decoration: none; font-size: 10px; font-weight: 500; margin: 0 4px;">GitHub</a>
                        <span style="color: #ddd;">|</span>
                        <a href="https://www.linkedin.com/in/shekharh500/" style="color: #0077b5; text-decoration: none; font-size: 10px; font-weight: 500; margin: 0 4px;">LinkedIn</a>
                        <span style="color: #ddd;">|</span>
                        <a href="https://appexchange.salesforce.com/appxConsultingListingDetail?listingId=50955f04-54da-4660-9ad1-a681333571da" style="color: #00a1e0; text-decoration: none; font-size: 10px; font-weight: 500; margin: 0 4px;">AppExchange</a>
                    </div>
                </div>
                <div style="background: #f8fafc; padding: 10px 16px; text-align: center;">
                    <p style="color: #94a3b8; font-size: 10px; margin: 0;">&copy; ${new Date().getFullYear()} AQBEE Innovations Pvt. Ltd.</p>
                </div>
            </div>
        `;

        await sendEmailViaGmailAPI(
            normalizedEmail,
            'Your Verification Code - AQBEE Meeting',
            emailHtml
        );

        res.json({
            success: true,
            message: 'Verification code sent to your email'
        });

    } catch (error) {
        console.error('Error sending OTP:', error);
        console.error('Error details:', error.message);
        console.error('Error stack:', error.stack);

        // Return more detailed error in development
        const errorMessage = process.env.NODE_ENV === 'production'
            ? 'Failed to send verification code. Please try again.'
            : `Failed to send OTP: ${error.message}`;

        res.status(500).json({
            success: false,
            error: errorMessage,
            debug: process.env.NODE_ENV !== 'production' ? error.message : undefined
        });
    }
});

// Verify OTP
app.post('/api/verify-otp', (req, res) => {
    const { email, otp } = req.body;

    if (!email || !otp) {
        return res.status(400).json({
            success: false,
            error: 'Email and OTP are required'
        });
    }

    const result = verifyOTP(email, otp);

    if (result.valid) {
        res.json({
            success: true,
            message: 'Email verified successfully'
        });
    } else {
        res.status(400).json({
            success: false,
            error: result.error
        });
    }
});

// Book a meeting
app.post('/api/book', async (req, res) => {
    const calendar = await getCalendarClient();
    if (!calendar) {
        return res.status(503).json({
            success: false,
            error: 'Booking is temporarily unavailable'
        });
    }

    const { name, email, startTime, endTime, description } = req.body;

    // Validation
    if (!name || !email || !startTime || !endTime) {
        return res.status(400).json({
            success: false,
            error: 'Missing required fields: name, email, startTime, endTime'
        });
    }

    if (name.trim().length < 2) {
        return res.status(400).json({
            success: false,
            error: 'Please enter a valid name'
        });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
        return res.status(400).json({
            success: false,
            error: 'Please enter a valid email address'
        });
    }

    // Check if this email already has max bookings (skip for test emails)
    const normalizedEmail = email.toLowerCase().trim();
    const MAX_BOOKINGS_PER_EMAIL = 3;

    if (!TEST_EMAILS.includes(normalizedEmail)) {
        const now = new Date();
        let bookingCount = 0;

        // Check Google Calendar for existing bookings by this email
        try {
            const calendar = await getCalendarClient();
            if (calendar) {
                const response = await calendar.events.list({
                    calendarId: 'primary',
                    timeMin: now.toISOString(),
                    maxResults: 100,
                    singleEvents: true,
                    orderBy: 'startTime'
                });

                const events = response.data.items || [];
                for (const event of events) {
                    const attendees = event.attendees || [];
                    const isAttendee = attendees.some(a =>
                        a.email && a.email.toLowerCase().trim() === normalizedEmail
                    );
                    const description = event.description || '';
                    const emailInDescription = description.toLowerCase().includes(`email: ${normalizedEmail}`);

                    if (isAttendee || emailInDescription) {
                        bookingCount++;
                    }
                }
            }
        } catch (error) {
            console.error('Error checking existing bookings:', error);
        }

        if (bookingCount >= MAX_BOOKINGS_PER_EMAIL) {
            return res.status(409).json({
                success: false,
                error: `You already have ${bookingCount} upcoming meetings. Maximum ${MAX_BOOKINGS_PER_EMAIL} bookings allowed per email.`
            });
        }
    }

    // Verify that email has been verified via OTP
    if (!isEmailVerified(email)) {
        return res.status(403).json({
            success: false,
            error: 'Email not verified. Please verify your email with OTP first.'
        });
    }

    try {
        const slotStart = new Date(startTime);
        const slotEnd = new Date(endTime);
        const now = new Date();

        // Double-check: Verify minimum notice
        const minBookingTime = new Date(now.getTime() + SCHEDULING_CONFIG.minHoursNotice * 60 * 60 * 1000);
        if (slotStart < minBookingTime) {
            return res.status(400).json({
                success: false,
                error: `Bookings require at least ${SCHEDULING_CONFIG.minHoursNotice} hours notice`
            });
        }

        // Double-check: Verify max advance booking
        const maxBookingDate = new Date(now.getTime() + SCHEDULING_CONFIG.maxDaysInAdvance * 24 * 60 * 60 * 1000);
        if (slotStart > maxBookingDate) {
            return res.status(400).json({
                success: false,
                error: `Bookings are only available up to ${SCHEDULING_CONFIG.maxDaysInAdvance} days in advance`
            });
        }

        // Double-check: Verify slot is still available
        const freeBusyResponse = await calendar.freebusy.query({
            requestBody: {
                timeMin: slotStart.toISOString(),
                timeMax: slotEnd.toISOString(),
                timeZone: SCHEDULING_CONFIG.timezone,
                items: [{ id: 'primary' }]
            }
        });

        const busyPeriods = freeBusyResponse.data.calendars.primary.busy || [];
        if (busyPeriods.length > 0) {
            return res.status(409).json({
                success: false,
                error: 'Sorry, this time slot was just booked by someone else. Please select a different time.'
            });
        }

        // Create the event
        const eventTitle = `Meeting with ${name}`;
        const eventDescription = `Consultation Request\n\nClient: ${name}\nEmail: ${email}\n\nTopic: ${description || 'General consultation'}`;

        const event = {
            summary: eventTitle,
            description: eventDescription,
            start: {
                dateTime: startTime,
                timeZone: 'UTC'
            },
            end: {
                dateTime: endTime,
                timeZone: 'UTC'
            },
            attendees: [
                { email: email, displayName: name }
            ],
            conferenceData: {
                createRequest: {
                    requestId: uuidv4(),
                    conferenceSolutionKey: {
                        type: 'hangoutsMeet'
                    }
                }
            },
            reminders: {
                useDefault: false,
                overrides: [
                    { method: 'email', minutes: 60 },
                    { method: 'popup', minutes: 15 }
                ]
            }
        };

        const response = await calendar.events.insert({
            calendarId: 'primary',
            resource: event,
            conferenceDataVersion: 1,
            sendUpdates: 'all'
        });

        const createdEvent = response.data;
        const meetLink = createdEvent.hangoutLink || createdEvent.conferenceData?.entryPoints?.[0]?.uri;

        // Generate ICS file
        const icsContent = generateICS({
            title: eventTitle,
            description: eventDescription,
            startTime,
            endTime,
            meetLink,
            attendeeName: name,
            attendeeEmail: email
        });

        const icsBase64 = Buffer.from(icsContent).toString('base64');
        const icsDownload = `data:text/calendar;base64,${icsBase64}`;

        console.log(`Meeting booked: ${name} (${email}) - ${new Date(startTime).toISOString()}`);

        // Save booking record
        saveBooking({
            email: email.toLowerCase(),
            name,
            startTime,
            endTime,
            eventId: createdEvent.id,
            timestamp: Date.now()
        });

        // Clear the OTP verification after successful booking
        clearOTP(email);

        res.json({
            success: true,
            eventId: createdEvent.id,
            meetLink: meetLink,
            htmlLink: createdEvent.htmlLink,
            icsDownload: icsDownload,
            message: `Meeting confirmed! A calendar invite has been sent to ${email}`
        });

    } catch (error) {
        console.error('Booking error:', error);

        if (error.code === 401 || error.message?.includes('invalid_grant')) {
            try { fs.unlinkSync(TOKENS_FILE); } catch (e) {}
            return res.status(503).json({
                success: false,
                error: 'Calendar connection expired'
            });
        }

        res.status(500).json({
            success: false,
            error: 'Failed to create meeting. Please try again.'
        });
    }
});

// Get existing bookings for a verified email (returns all future bookings)
app.post('/api/my-booking', async (req, res) => {
    const { email } = req.body;

    if (!email) {
        return res.status(400).json({ success: false, error: 'Email is required' });
    }

    // Only return bookings if email has been OTP-verified
    if (!isEmailVerified(email)) {
        return res.status(403).json({ success: false, error: 'Email not verified' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const now = new Date();
    const MAX_BOOKINGS = 3;
    let userBookings = [];

    // Search Google Calendar for all bookings by this email
    try {
        const calendar = await getCalendarClient();
        if (calendar) {
            const response = await calendar.events.list({
                calendarId: 'primary',
                timeMin: now.toISOString(),
                maxResults: 100,
                singleEvents: true,
                orderBy: 'startTime'
            });

            const events = response.data.items || [];
            for (const event of events) {
                // Check attendees
                const attendees = event.attendees || [];
                const attendee = attendees.find(a =>
                    a.email && a.email.toLowerCase().trim() === normalizedEmail
                );

                // Also check event description for email
                const description = event.description || '';
                const emailInDescription = description.toLowerCase().includes(`email: ${normalizedEmail}`);

                if (attendee || emailInDescription) {
                    userBookings.push({
                        eventId: event.id,
                        name: attendee?.displayName || normalizedEmail.split('@')[0],
                        startTime: event.start.dateTime,
                        endTime: event.end.dateTime,
                        email: normalizedEmail
                    });
                }
            }
        }
    } catch (error) {
        console.error('Error searching calendar for existing bookings:', error);
    }

    // Sort by start time
    userBookings.sort((a, b) => new Date(a.startTime) - new Date(b.startTime));

    if (userBookings.length > 0) {
        return res.json({
            success: true,
            hasBooking: true,
            bookings: userBookings,
            count: userBookings.length,
            maxAllowed: MAX_BOOKINGS,
            canBook: userBookings.length < MAX_BOOKINGS
        });
    }

    res.json({ success: true, hasBooking: false, bookings: [], count: 0, maxAllowed: MAX_BOOKINGS, canBook: true });
});

// Cancel a booking
app.post('/api/cancel', async (req, res) => {
    const { eventId, email } = req.body;

    if (!eventId || !email) {
        return res.status(400).json({
            success: false,
            error: 'Missing required fields: eventId, email'
        });
    }

    const normalizedEmail = email.toLowerCase().trim();

    try {
        const calendar = await getCalendarClient();
        if (!calendar) {
            return res.status(503).json({
                success: false,
                error: 'Calendar service temporarily unavailable'
            });
        }

        // First try to find booking in local file
        const bookings = loadBookings();
        let booking = bookings.find(b =>
            b.eventId === eventId && b.email.toLowerCase().trim() === normalizedEmail
        );

        // If not found in file (serverless env), verify from Google Calendar
        if (!booking) {
            try {
                const event = await calendar.events.get({
                    calendarId: 'primary',
                    eventId: eventId
                });

                // Verify this email is an attendee OR in the event description
                const attendees = event.data.attendees || [];
                const isAttendee = attendees.some(a =>
                    a.email && a.email.toLowerCase().trim() === normalizedEmail
                );

                // Also check description for email (fallback)
                const description = event.data.description || '';
                const emailInDescription = description.toLowerCase().includes(`email: ${normalizedEmail}`);

                console.log(`Cancel verification - eventId: ${eventId}, email: ${normalizedEmail}, isAttendee: ${isAttendee}, emailInDescription: ${emailInDescription}, attendees: ${JSON.stringify(attendees.map(a => a.email))}`);

                if (!isAttendee && !emailInDescription) {
                    return res.status(404).json({
                        success: false,
                        error: 'Booking not found or email does not match'
                    });
                }

                // Create a booking object from calendar event for validation
                booking = {
                    eventId: eventId,
                    email: normalizedEmail,
                    startTime: event.data.start.dateTime,
                    endTime: event.data.end.dateTime,
                    name: attendees.find(a => a.email && a.email.toLowerCase().trim() === normalizedEmail)?.displayName || 'Guest'
                };
            } catch (fetchError) {
                console.error('Error fetching event for cancel:', fetchError);
                if (fetchError.code === 404) {
                    return res.status(404).json({
                        success: false,
                        error: 'Booking not found or already cancelled'
                    });
                }
                throw fetchError;
            }
        }

        // Check that the meeting is in the future
        const meetingStart = new Date(booking.startTime);
        if (meetingStart <= new Date()) {
            return res.status(400).json({
                success: false,
                error: 'Cannot cancel a meeting that has already started or passed'
            });
        }

        // Delete the Google Calendar event
        await calendar.events.delete({
            calendarId: 'primary',
            eventId: eventId,
            sendUpdates: 'all' // Notify attendees
        });

        // Try to remove from bookings file (may fail on serverless - that's ok)
        try {
            const updatedBookings = bookings.filter(b => b.eventId !== eventId);
            fs.writeFileSync(BOOKINGS_FILE, JSON.stringify(updatedBookings, null, 2));
        } catch (fileError) {
            // Ignore file write errors on serverless (read-only filesystem)
            console.log('Could not update bookings file (expected on serverless):', fileError.message);
        }

        console.log(`Booking cancelled: ${booking.name} (${normalizedEmail}) - ${eventId}`);

        res.json({
            success: true,
            message: 'Booking has been cancelled successfully'
        });

    } catch (error) {
        console.error('Cancel error:', error.message, error.stack);

        if (error.code === 404 || error.code === 410) {
            // Event already deleted from calendar
            return res.json({
                success: true,
                message: 'Booking has been cancelled'
            });
        }

        // Return actual error for debugging
        res.status(500).json({
            success: false,
            error: `Cancel failed: ${error.message}`
        });
    }
});

// Generate ICS file content
function generateICS(event) {
    const formatDate = (date) => {
        return new Date(date).toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
    };

    const escapeText = (text) => {
        return (text || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
    };

    const uid = uuidv4();
    const now = formatDate(new Date());

    return [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Meeting Scheduler//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:REQUEST',
        'BEGIN:VEVENT',
        `UID:${uid}@scheduler`,
        `DTSTAMP:${now}`,
        `DTSTART:${formatDate(event.startTime)}`,
        `DTEND:${formatDate(event.endTime)}`,
        `SUMMARY:${escapeText(event.title)}`,
        `DESCRIPTION:${escapeText(event.description)}\\n\\nJoin: ${event.meetLink}`,
        `LOCATION:${event.meetLink}`,
        `ORGANIZER;CN=${OWNER_NAME}:mailto:${OWNER_EMAIL}`,
        `ATTENDEE;CN=${event.attendeeName};RSVP=TRUE:mailto:${event.attendeeEmail}`,
        'STATUS:CONFIRMED',
        'END:VEVENT',
        'END:VCALENDAR'
    ].join('\r\n');
}

// Start server
app.listen(PORT, () => {
    console.log(`\n========================================`);
    console.log(`  Meeting Scheduler API`);
    console.log(`========================================`);
    console.log(`  Port: ${PORT}`);
    console.log(`  Owner: ${OWNER_NAME}`);
    console.log(`  Duration: ${SCHEDULING_CONFIG.meetingDuration} minutes`);
    console.log(`  Max advance: ${SCHEDULING_CONFIG.maxDaysInAdvance} days`);
    console.log(`  Min notice: ${SCHEDULING_CONFIG.minHoursNotice} hours`);
    console.log(`  Connected: ${isOwnerAuthenticated() ? 'Yes' : 'No'}`);
    console.log(`========================================\n`);
});
