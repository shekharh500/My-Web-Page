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

    const { name, email, startTime, endTime, description, duration } = req.body;

    // Validation
    if (!name || !email || !startTime || !endTime) {
        return res.status(400).json({
            success: false,
            error: 'Missing required fields: name, email, startTime, endTime'
        });
    }

    // Email validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
        return res.status(400).json({
            success: false,
            error: 'Invalid email address'
        });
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
