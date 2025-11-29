# AQBEE Meet Scheduler Backend

Node.js backend API for scheduling Google Meet meetings.

## Setup

### 1. Google Cloud Console Setup

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project or select existing one
3. Enable **Google Calendar API**
4. Go to **Credentials** → **Create Credentials** → **OAuth client ID**
5. Select **Web application**
6. Add Authorized redirect URIs:
   - For local: `http://localhost:3000/auth/callback`
   - For Render: `https://your-app-name.onrender.com/auth/callback`
7. Copy the Client ID and Client Secret

### 2. Local Development

```bash
# Install dependencies
npm install

# Create .env file
cp .env.example .env

# Edit .env with your credentials
GOOGLE_CLIENT_ID=your-client-id
GOOGLE_CLIENT_SECRET=your-client-secret
REDIRECT_URI=http://localhost:3000/auth/callback
FRONTEND_URL=http://localhost:5500/meet-scheduler.html

# Start server
npm start
```

### 3. Deploy to Render

1. Push this folder to a GitHub repository
2. Go to [Render Dashboard](https://dashboard.render.com/)
3. Click **New** → **Web Service**
4. Connect your GitHub repo
5. Configure:
   - **Name**: `aqbee-meet-scheduler`
   - **Runtime**: Node
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
6. Add Environment Variables:
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `REDIRECT_URI` = `https://aqbee-meet-scheduler.onrender.com/auth/callback`
   - `FRONTEND_URL` = `https://shekharh500.github.io/My-Web-Page/meet-scheduler.html`
7. Deploy!

### 4. Update Google Cloud Console

After deploying to Render, add the production redirect URI:
- `https://aqbee-meet-scheduler.onrender.com/auth/callback`

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/` | Health check |
| GET | `/auth/google` | Start OAuth flow |
| GET | `/auth/callback` | OAuth callback (internal) |
| GET | `/api/auth-status` | Check if authenticated |
| POST | `/api/schedule` | Create a meeting |
| POST | `/api/logout` | Clear session |

## Environment Variables

| Variable | Description |
|----------|-------------|
| `GOOGLE_CLIENT_ID` | OAuth Client ID from Google Cloud |
| `GOOGLE_CLIENT_SECRET` | OAuth Client Secret |
| `REDIRECT_URI` | OAuth callback URL |
| `FRONTEND_URL` | Frontend URL to redirect after auth |
| `PORT` | Server port (auto-set by Render) |
