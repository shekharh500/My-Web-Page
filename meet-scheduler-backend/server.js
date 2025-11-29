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
    maxDaysInAdvance: 15,      // Maximum 15 days in advance
    minHoursNotice: 4,         // Minimum 4 hours before appointment
    meetingDuration: 45,       // 45 minutes per meeting
    slotInterval: 45,          // Generate slots every 45 minutes
    timezone: 'Asia/Kolkata'   // IST timezone
};

// Working hours configuration (IST)
// This will be used as fallback if calendar settings can't be fetched
const DEFAULT_WORKING_HOURS = {
    0: { start: '14:00', end: '23:00' },  // Sunday: 2 PM - 11 PM
    1: { start: '16:15', end: '23:00' },  // Monday: 4:15 PM - 11 PM
    2: { start: '16:15', end: '23:00' },  // Tuesday
    3: { start: '16:15', end: '23:00' },  // Wednesday
    4: { start: '16:15', end: '23:00' },  // Thursday
    5: { start: '16:15', end: '23:00' },  // Friday
    6: { start: '16:15', end: '23:00' }   // Saturday
};

// CORS configuration
app.use(cors({
    origin: true,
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
    const displayHour = hours > 12 ? hours - 12 : (hours === 0 ? 12 : hours);
    const period = hours >= 12 ? 'PM' : 'AM';
    return `${displayHour}:${minutes.toString().padStart(2, '0')} ${period}`;
}

// Health check
app.get('/', (req, res) => {
    const authenticated = isOwnerAuthenticated();
    res.json({
        status: 'ok',
        service: 'Meeting Scheduler API',
        ownerConnected: authenticated,
        setupUrl: authenticated ? null : '/auth/setup',
        config: {
            maxDaysInAdvance: SCHEDULING_CONFIG.maxDaysInAdvance,
            minHoursNotice: SCHEDULING_CONFIG.minHoursNotice,
            meetingDuration: SCHEDULING_CONFIG.meetingDuration
        }
    });
});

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
            'https://www.googleapis.com/auth/calendar.settings.readonly'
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

        res.send(`
            <html>
                <body style="font-family: sans-serif; padding: 40px; text-align: center;">
                    <h1 style="color: green;">Success!</h1>
                    <p>Your Google Calendar is now connected.</p>
                    <p><a href="${FRONTEND_URL}">${FRONTEND_URL}</a></p>
                </body>
            </html>
        `);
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

        while (currentMinutes + duration <= endMinutes + duration) {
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
