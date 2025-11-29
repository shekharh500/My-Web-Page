require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { google } = require('googleapis');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');
const https = require('https');

const app = express();
const PORT = process.env.PORT || 3000;

// File to store owner's tokens (persisted)
const TOKENS_FILE = path.join(__dirname, 'owner-tokens.json');
const BOOKINGS_FILE = path.join(__dirname, 'bookings.json');
const VERIFICATIONS_FILE = path.join(__dirname, 'verifications.json');

// Personal email domains to block
const PERSONAL_EMAIL_DOMAINS = [
    'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'aol.com',
    'icloud.com', 'mail.com', 'protonmail.com', 'zoho.com', 'yandex.com',
    'gmx.com', 'live.com', 'msn.com', 'me.com', 'inbox.com',
    'rediffmail.com', 'fastmail.com', 'tutanota.com', 'mailinator.com',
    'guerrillamail.com', 'tempmail.com', 'throwaway.email', '10minutemail.com'
];

// Configuration
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const REDIRECT_URI = process.env.REDIRECT_URI || `http://localhost:${PORT}/auth/callback`;
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5500/meet-scheduler.html';
const OWNER_EMAIL = process.env.OWNER_EMAIL || 'himanshu@aqbee.com';
const OWNER_NAME = process.env.OWNER_NAME || 'Himanshu Shekhar';

// CORS configuration - allow public access
app.use(cors({
    origin: true, // Allow all origins since this is a public booking page
    credentials: true
}));

app.use(express.json());

// Create OAuth2 client
function createOAuth2Client() {
    return new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);
}

// Load owner tokens from file
function loadOwnerTokens() {
    try {
        if (fs.existsSync(TOKENS_FILE)) {
            const data = fs.readFileSync(TOKENS_FILE, 'utf8');
            return JSON.parse(data);
        }
    } catch (error) {
        console.error('Error loading tokens:', error);
    }
    return null;
}

// Save owner tokens to file
function saveOwnerTokens(tokens) {
    try {
        fs.writeFileSync(TOKENS_FILE, JSON.stringify(tokens, null, 2));
        console.log('Owner tokens saved successfully');
    } catch (error) {
        console.error('Error saving tokens:', error);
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

// Check for duplicate booking
function hasDuplicateBooking(email) {
    const bookings = loadBookings();
    const oneWeekAgo = Date.now() - (7 * 24 * 60 * 60 * 1000);

    // Clean old bookings
    const recentBookings = bookings.filter(b => b.timestamp > oneWeekAgo);
    if (recentBookings.length !== bookings.length) {
        fs.writeFileSync(BOOKINGS_FILE, JSON.stringify(recentBookings, null, 2));
    }

    return recentBookings.some(b => b.email.toLowerCase() === email.toLowerCase());
}

// Check rate limiting (max 3 attempts per hour per email)
function isRateLimited(email) {
    const bookings = loadBookings();
    const oneHourAgo = Date.now() - (60 * 60 * 1000);

    const recentAttempts = bookings.filter(b =>
        b.email.toLowerCase() === email.toLowerCase() && b.timestamp > oneHourAgo
    );

    return recentAttempts.length >= 3;
}

// Load verifications from file
function loadVerifications() {
    try {
        if (fs.existsSync(VERIFICATIONS_FILE)) {
            const data = fs.readFileSync(VERIFICATIONS_FILE, 'utf8');
            return JSON.parse(data);
        }
    } catch (error) {
        console.error('Error loading verifications:', error);
    }
    return {};
}

// Save verification
function saveVerification(email, code) {
    try {
        const verifications = loadVerifications();
        verifications[email.toLowerCase()] = {
            code,
            timestamp: Date.now(),
            attempts: 0
        };
        fs.writeFileSync(VERIFICATIONS_FILE, JSON.stringify(verifications, null, 2));
    } catch (error) {
        console.error('Error saving verification:', error);
    }
}

// Validate email domain (must be business email)
function isValidBusinessEmail(email) {
    const domain = email.split('@')[1]?.toLowerCase();
    if (!domain) return false;

    // Check against personal email domains
    if (PERSONAL_EMAIL_DOMAINS.includes(domain)) {
        return false;
    }

    // Check for disposable email patterns
    const disposablePatterns = [/temp/i, /disposable/i, /throw/i, /fake/i, /trash/i];
    if (disposablePatterns.some(pattern => pattern.test(domain))) {
        return false;
    }

    return true;
}

// Check if owner is authenticated
function isOwnerAuthenticated() {
    const tokens = loadOwnerTokens();
    return tokens && tokens.access_token;
}

// Health check
app.get('/', (req, res) => {
    const authenticated = isOwnerAuthenticated();
    res.json({
        status: 'ok',
        service: 'AQBEE Meet Scheduler API',
        ownerConnected: authenticated,
        setupUrl: authenticated ? null : '/auth/setup',
        endpoints: {
            book: 'POST /api/book',
            status: 'GET /api/status'
        }
    });
});

// Owner setup - One time Google OAuth to connect YOUR calendar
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
            'https://www.googleapis.com/auth/calendar.events'
        ]
    });

    res.redirect(authUrl);
});

// OAuth callback for owner setup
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

        // Save tokens for the owner
        saveOwnerTokens(tokens);

        res.send(`
            <html>
                <body style="font-family: sans-serif; padding: 40px; text-align: center;">
                    <h1 style="color: green;">Success!</h1>
                    <p>Your Google Calendar is now connected.</p>
                    <p>Clients can now book meetings with you at:</p>
                    <p><a href="${FRONTEND_URL}">${FRONTEND_URL}</a></p>
                    <p><a href="/">Back to API</a></p>
                </body>
            </html>
        `);
    } catch (error) {
        console.error('Token exchange error:', error);
        res.send(`<html><body><h1>Error exchanging token</h1><p>${error.message}</p></body></html>`);
    }
});

// Disconnect owner's calendar
app.get('/auth/disconnect', (req, res) => {
    try {
        if (fs.existsSync(TOKENS_FILE)) {
            fs.unlinkSync(TOKENS_FILE);
        }
        res.send(`
            <html>
                <body style="font-family: sans-serif; padding: 40px; text-align: center;">
                    <h1>Disconnected</h1>
                    <p>Your Google Calendar has been disconnected.</p>
                    <p><a href="/auth/setup">Reconnect</a></p>
                </body>
            </html>
        `);
    } catch (error) {
        res.send(`<html><body><h1>Error</h1><p>${error.message}</p></body></html>`);
    }
});

// API Status - Check if booking is available
app.get('/api/status', (req, res) => {
    res.json({
        available: isOwnerAuthenticated(),
        owner: OWNER_NAME
    });
});

// Your Google Calendar Appointment Schedule ID (from the URL)
const APPOINTMENT_SCHEDULE_ID = process.env.APPOINTMENT_SCHEDULE_ID || 'AcZssZ1DPZavXtmakwel9lA6tLOuTn6ObIcQXX-hPraC6-jbb8NQhSPe4ONNcGIOGMxsfieaBumWcm8N';

// Function to fetch available slots from Google Calendar Appointment Schedule
// This calls Google's internal API that powers the appointment booking page
async function fetchGoogleAppointmentSlots(scheduleId, startDate, endDate) {
    return new Promise((resolve, reject) => {
        // Google Calendar's internal API for fetching appointment slots
        const url = `https://calendar.google.com/calendar/api/appointments/schedules/${scheduleId}/availability?start=${encodeURIComponent(startDate)}&end=${encodeURIComponent(endDate)}`;

        const options = {
            hostname: 'calendar.google.com',
            path: `/calendar/api/appointments/schedules/${scheduleId}/availability?start=${encodeURIComponent(startDate)}&end=${encodeURIComponent(endDate)}`,
            method: 'GET',
            headers: {
                'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'application/json, text/plain, */*',
                'Accept-Language': 'en-US,en;q=0.9',
                'Referer': `https://calendar.google.com/calendar/appointments/schedules/${scheduleId}`,
                'Origin': 'https://calendar.google.com'
            }
        };

        const req = https.request(options, (response) => {
            let data = '';
            response.on('data', chunk => data += chunk);
            response.on('end', () => {
                try {
                    // Try to parse as JSON
                    const parsed = JSON.parse(data);
                    resolve(parsed);
                } catch (e) {
                    // If not JSON, return raw data
                    resolve({ raw: data, status: response.statusCode });
                }
            });
        });

        req.on('error', reject);
        req.end();
    });
}

// Fetch the appointment schedule page to extract available slots
async function scrapeGoogleAppointmentPage(scheduleId, dateStr) {
    return new Promise((resolve, reject) => {
        // Fetch the booking page which contains slot data
        const options = {
            hostname: 'calendar.google.com',
            path: `/calendar/appointments/schedules/${scheduleId}?date=${dateStr}`,
            method: 'GET',
            headers: {
                'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.9'
            }
        };

        const req = https.request(options, (response) => {
            let data = '';
            response.on('data', chunk => data += chunk);
            response.on('end', () => {
                resolve({ html: data, status: response.statusCode });
            });
        });

        req.on('error', reject);
        req.end();
    });
}

// Parse slots from the Google Calendar appointment page HTML
function parseAppointmentSlotsFromHTML(html, targetDate) {
    const slots = [];

    // Google embeds the slot data in a script tag as JSON
    // Look for patterns like AF_initDataCallback with slot information
    const dataMatch = html.match(/AF_initDataCallback\(\{[^}]*key:\s*'ds:(\d+)'[^}]*data:\s*(\[[\s\S]*?\])\s*\}\)/g);

    if (dataMatch) {
        for (const match of dataMatch) {
            try {
                const dataArrayMatch = match.match(/data:\s*(\[[\s\S]*?\])\s*\}/);
                if (dataArrayMatch) {
                    // Try to extract time slots from the data
                    const timeMatches = match.match(/\d{1,2}:\d{2}(?:\s*[AP]M)?/gi);
                    if (timeMatches) {
                        for (const time of timeMatches) {
                            if (!slots.includes(time)) {
                                slots.push(time);
                            }
                        }
                    }
                }
            } catch (e) {
                // Continue parsing other matches
            }
        }
    }

    // Also try to find slots in other common patterns
    const timePattern = /(\d{1,2}):(\d{2})\s*(am|pm)/gi;
    let timeMatch;
    while ((timeMatch = timePattern.exec(html)) !== null) {
        const hour = parseInt(timeMatch[1]);
        const minute = timeMatch[2];
        const period = timeMatch[3].toUpperCase();
        const timeStr = `${hour}:${minute} ${period}`;
        if (!slots.includes(timeStr)) {
            slots.push(timeStr);
        }
    }

    return slots;
}

// Get available time slots for a specific date - fetches directly from Google Calendar
app.get('/api/availability', async (req, res) => {
    const { date } = req.query;

    if (!date) {
        return res.status(400).json({
            success: false,
            error: 'Date parameter required (YYYY-MM-DD format)'
        });
    }

    try {
        // Parse date
        const [year, month, day] = date.split('-').map(Number);

        // Create date range for the API call
        const startDate = new Date(year, month - 1, day, 0, 0, 0);
        const endDate = new Date(year, month - 1, day, 23, 59, 59);

        // Try to fetch from Google's appointment API
        let availableSlots = [];
        let duration = 45; // Default duration

        try {
            // First try the internal API
            const apiResult = await fetchGoogleAppointmentSlots(
                APPOINTMENT_SCHEDULE_ID,
                startDate.toISOString(),
                endDate.toISOString()
            );

            console.log('Google API response:', JSON.stringify(apiResult).substring(0, 500));

            // If API returns slots, use them
            if (apiResult && apiResult.slots) {
                for (const slot of apiResult.slots) {
                    const slotStart = new Date(slot.start);
                    const slotEnd = new Date(slot.end);

                    // Calculate duration from first slot
                    if (availableSlots.length === 0) {
                        duration = Math.round((slotEnd - slotStart) / (1000 * 60));
                    }

                    // Format display time in IST
                    const istHour = slotStart.getUTCHours() + 5 + Math.floor((slotStart.getUTCMinutes() + 30) / 60);
                    const istMinute = (slotStart.getUTCMinutes() + 30) % 60;
                    const displayHour = istHour > 12 ? istHour - 12 : (istHour === 0 ? 12 : istHour);
                    const period = istHour >= 12 ? 'PM' : 'AM';

                    availableSlots.push({
                        start: slot.start,
                        end: slot.end,
                        display: `${displayHour}:${istMinute.toString().padStart(2, '0')} ${period}`
                    });
                }
            }
        } catch (apiError) {
            console.log('Google API not accessible, trying page scrape:', apiError.message);
        }

        // If no slots from API, try scraping the page
        if (availableSlots.length === 0) {
            try {
                const pageResult = await scrapeGoogleAppointmentPage(APPOINTMENT_SCHEDULE_ID, date);

                if (pageResult.html) {
                    const parsedSlots = parseAppointmentSlotsFromHTML(pageResult.html, date);
                    console.log('Parsed slots from HTML:', parsedSlots);

                    // Convert parsed time strings to slot objects
                    const now = new Date();
                    for (const timeStr of parsedSlots) {
                        const timeMatch = timeStr.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
                        if (timeMatch) {
                            let hour = parseInt(timeMatch[1]);
                            const minute = parseInt(timeMatch[2]);
                            const period = timeMatch[3].toUpperCase();

                            if (period === 'PM' && hour !== 12) hour += 12;
                            if (period === 'AM' && hour === 12) hour = 0;

                            // Convert IST to UTC
                            let utcHour = hour - 5;
                            let utcMinute = minute - 30;
                            let utcDay = day;

                            if (utcMinute < 0) {
                                utcMinute += 60;
                                utcHour -= 1;
                            }
                            if (utcHour < 0) {
                                utcHour += 24;
                                utcDay -= 1;
                            }

                            const slotStartUTC = new Date(Date.UTC(year, month - 1, utcDay, utcHour, utcMinute, 0, 0));
                            const slotEndUTC = new Date(slotStartUTC.getTime() + duration * 60 * 1000);

                            // Skip past slots
                            if (slotStartUTC.getTime() > now.getTime()) {
                                availableSlots.push({
                                    start: slotStartUTC.toISOString(),
                                    end: slotEndUTC.toISOString(),
                                    display: timeStr
                                });
                            }
                        }
                    }
                }
            } catch (scrapeError) {
                console.log('Page scrape failed:', scrapeError.message);
            }
        }

        // If still no slots, fall back to checking calendar for busy times
        if (availableSlots.length === 0) {
            const tokens = loadOwnerTokens();
            if (tokens) {
                const oauth2Client = createOAuth2Client();
                oauth2Client.setCredentials(tokens);

                // Refresh token if needed
                if (tokens.expiry_date && Date.now() >= tokens.expiry_date - 60000) {
                    const { credentials } = await oauth2Client.refreshAccessToken();
                    saveOwnerTokens(credentials);
                    oauth2Client.setCredentials(credentials);
                }

                const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

                // Get busy times
                const dayStartUTC = new Date(Date.UTC(year, month - 1, day - 1, 18, 30, 0, 0));
                const dayEndUTC = new Date(Date.UTC(year, month - 1, day, 18, 29, 59, 999));

                const freeBusyResponse = await calendar.freebusy.query({
                    requestBody: {
                        timeMin: dayStartUTC.toISOString(),
                        timeMax: dayEndUTC.toISOString(),
                        timeZone: 'Asia/Kolkata',
                        items: [{ id: 'primary' }]
                    }
                });

                const busyPeriods = freeBusyResponse.data.calendars.primary.busy || [];
                const now = new Date();

                // Generate slots based on day of week (fallback)
                const dayOfWeek = new Date(year, month - 1, day).getDay();
                const weeklySchedule = {
                    0: { startHour: 14, startMinute: 0, endHour: 23, endMinute: 0 },
                    1: { startHour: 16, startMinute: 15, endHour: 23, endMinute: 0 },
                    2: { startHour: 16, startMinute: 15, endHour: 23, endMinute: 0 },
                    3: { startHour: 16, startMinute: 15, endHour: 23, endMinute: 0 },
                    4: { startHour: 16, startMinute: 15, endHour: 23, endMinute: 0 },
                    5: { startHour: 16, startMinute: 15, endHour: 23, endMinute: 0 },
                    6: { startHour: 16, startMinute: 15, endHour: 23, endMinute: 0 }
                };

                const todaySchedule = weeklySchedule[dayOfWeek];
                let currentMinutes = todaySchedule.startHour * 60 + todaySchedule.startMinute;
                const endMinutes = todaySchedule.endHour * 60 + todaySchedule.endMinute;

                while (currentMinutes <= endMinutes) {
                    const slotHour = Math.floor(currentMinutes / 60);
                    const slotMinute = currentMinutes % 60;

                    let utcHour = slotHour - 5;
                    let utcMinute = slotMinute - 30;
                    let utcDay = day;

                    if (utcMinute < 0) {
                        utcMinute += 60;
                        utcHour -= 1;
                    }
                    if (utcHour < 0) {
                        utcHour += 24;
                        utcDay -= 1;
                    }

                    const slotStartUTC = new Date(Date.UTC(year, month - 1, utcDay, utcHour, utcMinute, 0, 0));
                    const slotEndUTC = new Date(slotStartUTC.getTime() + duration * 60 * 1000);

                    if (slotStartUTC.getTime() > now.getTime() + 60 * 60 * 1000) {
                        const isBusy = busyPeriods.some(busy => {
                            const busyStart = new Date(busy.start);
                            const busyEnd = new Date(busy.end);
                            return slotStartUTC < busyEnd && slotEndUTC > busyStart;
                        });

                        if (!isBusy) {
                            const displayHour = slotHour > 12 ? slotHour - 12 : (slotHour === 0 ? 12 : slotHour);
                            const period = slotHour >= 12 ? 'PM' : 'AM';

                            availableSlots.push({
                                start: slotStartUTC.toISOString(),
                                end: slotEndUTC.toISOString(),
                                display: `${displayHour}:${slotMinute.toString().padStart(2, '0')} ${period}`
                            });
                        }
                    }

                    currentMinutes += duration;
                }
            }
        }

        // Sort slots by start time
        availableSlots.sort((a, b) => new Date(a.start) - new Date(b.start));

        res.json({
            success: true,
            date,
            duration,
            availableSlots
        });

    } catch (error) {
        console.error('Availability check error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to check availability'
        });
    }
});

// Get available dates for a month
app.get('/api/available-dates', async (req, res) => {
    const tokens = loadOwnerTokens();
    if (!tokens) {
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
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Return all future dates in the month (actual availability checked when date is clicked)
    const availableDates = [];

    for (let day = 1; day <= daysInMonth; day++) {
        const checkDate = new Date(yearNum, monthNum - 1, day);
        checkDate.setHours(0, 0, 0, 0);

        // Only include today and future dates
        if (checkDate >= today) {
            const dateStr = `${yearNum}-${String(monthNum).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            availableDates.push(dateStr);
        }
    }

    res.json({
        success: true,
        month: monthNum,
        year: yearNum,
        duration: MEETING_DURATION,
        availableDates
    });
});

// Send verification code
app.post('/api/send-verification', async (req, res) => {
    const { email, code } = req.body;

    if (!email || !code) {
        return res.status(400).json({
            success: false,
            error: 'Missing email or code'
        });
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
        return res.status(400).json({
            success: false,
            error: 'Invalid email address'
        });
    }

    // Check if it's a business email
    if (!isValidBusinessEmail(email)) {
        return res.status(400).json({
            success: false,
            error: 'Please use a business email address'
        });
    }

    // Store the verification code
    saveVerification(email, code);

    // In production, you would send an actual email here
    // For now, we just store the code and let the frontend handle it
    console.log(`Verification code for ${email}: ${code}`);

    res.json({
        success: true,
        message: 'Verification code sent'
    });
});

// Verify email code
app.post('/api/verify-code', (req, res) => {
    const { email, code } = req.body;

    if (!email || !code) {
        return res.status(400).json({
            success: false,
            error: 'Missing email or code'
        });
    }

    const verifications = loadVerifications();
    const verification = verifications[email.toLowerCase()];

    if (!verification) {
        return res.status(400).json({
            success: false,
            error: 'No verification code found. Please request a new one.'
        });
    }

    // Check if code is expired (10 minutes)
    if (Date.now() - verification.timestamp > 10 * 60 * 1000) {
        return res.status(400).json({
            success: false,
            error: 'Verification code expired. Please request a new one.'
        });
    }

    // Check attempts (max 5)
    if (verification.attempts >= 5) {
        return res.status(400).json({
            success: false,
            error: 'Too many attempts. Please request a new code.'
        });
    }

    // Update attempts
    verification.attempts++;
    fs.writeFileSync(VERIFICATIONS_FILE, JSON.stringify(verifications, null, 2));

    if (verification.code === code) {
        // Mark as verified
        verification.verified = true;
        fs.writeFileSync(VERIFICATIONS_FILE, JSON.stringify(verifications, null, 2));

        return res.json({
            success: true,
            message: 'Email verified successfully'
        });
    }

    return res.status(400).json({
        success: false,
        error: 'Invalid verification code'
    });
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

    let ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//AQBEE Innovations//Meet Scheduler//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:REQUEST',
        'BEGIN:VEVENT',
        `UID:${uid}@aqbee.com`,
        `DTSTAMP:${now}`,
        `DTSTART:${formatDate(event.startTime)}`,
        `DTEND:${formatDate(event.endTime)}`,
        `SUMMARY:${escapeText(event.title)}`,
        `DESCRIPTION:${escapeText(event.description)}\\n\\nJoin Google Meet: ${event.meetLink}`,
        `LOCATION:${event.meetLink}`,
        `ORGANIZER;CN=${OWNER_NAME}:mailto:${OWNER_EMAIL}`,
        `ATTENDEE;CN=${event.attendeeName};RSVP=TRUE:mailto:${event.attendeeEmail}`,
        'STATUS:CONFIRMED',
        'SEQUENCE:0',
        'END:VEVENT',
        'END:VCALENDAR'
    ].join('\r\n');

    return ics;
}

// Book a meeting (Public endpoint - no auth required for visitors)
app.post('/api/book', async (req, res) => {
    // Check if owner has connected their calendar
    const tokens = loadOwnerTokens();
    if (!tokens) {
        return res.status(503).json({
            success: false,
            error: 'Booking is temporarily unavailable. Please try again later.'
        });
    }

    const { name, email, startTime, endTime, description, duration, verified } = req.body;

    // Validation
    if (!name || !email || !startTime || !endTime) {
        return res.status(400).json({
            success: false,
            error: 'Missing required fields: name, email, startTime, endTime'
        });
    }

    // Name validation
    if (name.trim().length < 2) {
        return res.status(400).json({
            success: false,
            error: 'Please enter a valid name (at least 2 characters)'
        });
    }

    // Email format validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
        return res.status(400).json({
            success: false,
            error: 'Invalid email address'
        });
    }

    // Business email validation
    if (!isValidBusinessEmail(email)) {
        return res.status(400).json({
            success: false,
            error: 'Please use a business email address. Personal emails (Gmail, Yahoo, etc.) are not accepted.'
        });
    }

    // Check for duplicate booking
    if (hasDuplicateBooking(email)) {
        return res.status(400).json({
            success: false,
            error: 'You already have a booking this week. Please check your email for meeting details. (duplicate booking detected)'
        });
    }

    // Rate limiting check
    if (isRateLimited(email)) {
        return res.status(429).json({
            success: false,
            error: 'Too many booking attempts. Please try again later.'
        });
    }

    // Verify email was verified (optional but recommended)
    const verifications = loadVerifications();
    const verification = verifications[email.toLowerCase()];
    if (!verification || !verification.verified) {
        console.log(`Warning: Booking attempt with unverified email: ${email}`);
        // We'll still allow it but log it - the frontend should have verified
    }

    try {
        const oauth2Client = createOAuth2Client();
        oauth2Client.setCredentials(tokens);

        // Refresh token if needed
        if (tokens.expiry_date && Date.now() >= tokens.expiry_date - 60000) {
            console.log('Refreshing access token...');
            const { credentials } = await oauth2Client.refreshAccessToken();
            saveOwnerTokens(credentials);
            oauth2Client.setCredentials(credentials);
        }

        const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

        // Create event title
        const eventTitle = `Meeting with ${name}`;
        const eventDescription = `Booked via AQBEE Meet Scheduler\n\nClient: ${name}\nEmail: ${email}\n\n${description || 'No additional notes'}`;

        // Create event with Google Meet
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
            sendUpdates: 'all' // Send email invite to attendee
        });

        const createdEvent = response.data;
        const meetLink = createdEvent.hangoutLink || createdEvent.conferenceData?.entryPoints?.[0]?.uri;

        // Generate ICS file for download
        const icsContent = generateICS({
            title: eventTitle,
            description: eventDescription,
            startTime,
            endTime,
            meetLink,
            attendeeName: name,
            attendeeEmail: email
        });

        // Create base64 data URL for ICS download
        const icsBase64 = Buffer.from(icsContent).toString('base64');
        const icsDownload = `data:text/calendar;base64,${icsBase64}`;

        console.log(`Meeting booked: ${name} (${email}) - ${new Date(startTime).toISOString()}`);

        // Save booking to prevent duplicates
        saveBooking({
            email: email.toLowerCase(),
            name,
            startTime,
            endTime,
            eventId: createdEvent.id,
            timestamp: Date.now()
        });

        res.json({
            success: true,
            eventId: createdEvent.id,
            meetLink: meetLink,
            htmlLink: createdEvent.htmlLink,
            icsDownload: icsDownload,
            message: `Meeting confirmed! A calendar invite has been sent to ${email}`
        });

    } catch (error) {
        console.error('Calendar API error:', error);

        // Handle specific errors
        if (error.code === 401 || error.message?.includes('invalid_grant')) {
            // Token expired or revoked - need to reconnect
            try {
                fs.unlinkSync(TOKENS_FILE);
            } catch (e) {}

            return res.status(503).json({
                success: false,
                error: 'Calendar connection expired. Please contact the administrator.'
            });
        }

        res.status(500).json({
            success: false,
            error: 'Failed to create meeting. Please try again or contact support.'
        });
    }
});

// Start server
app.listen(PORT, () => {
    console.log(`\n========================================`);
    console.log(`  AQBEE Meet Scheduler API`);
    console.log(`========================================`);
    console.log(`  Port: ${PORT}`);
    console.log(`  Owner: ${OWNER_NAME} (${OWNER_EMAIL})`);
    console.log(`  Frontend: ${FRONTEND_URL}`);
    console.log(`  Calendar Connected: ${isOwnerAuthenticated() ? 'Yes' : 'No'}`);
    console.log(`========================================`);

    if (!isOwnerAuthenticated()) {
        console.log(`\n  Setup required! Visit:`);
        console.log(`  http://localhost:${PORT}/auth/setup`);
        console.log(`========================================\n`);
    }
});
