# OMNIBOT — All-in-One WhatsApp Gemini AI Assistant

OMNIBOT is a lightweight, modular Node.js WhatsApp AI assistant powered by **Google Gemini**, **Baileys** (WhatsApp Web multi-device), **SQLite (`sql.js` pure WASM — zero native C++ build tools needed)**, and a responsive **Web Control Dashboard**.

Designed for seamless deployment on **Bot-Hosting.net**, **Linux servers (VPS / PM2)**, and **Android Termux**.

---

## Project Structure

```text
omnibot/
├── index.js                         # Main entry point
├── package.json                     # Dependencies & scripts (ESM, Node >= 22)
├── .env.example                     # Environment variable template (no secrets)
├── start.sh                         # Auto-restarting launcher for Linux & Termux
├── ecosystem.config.cjs             # PM2 process configuration
├── Procfile                         # PaaS process declaration
└── src/
    ├── ai/                          # Gemini AI client & built-in personalities
    ├── automation/                  # Persistent reminder & DB flush scheduler
    ├── commands/                    # Modular command handlers & router
    ├── config/                      # Env & persistent SQLite settings manager
    ├── dashboard/                   # Express 5 REST API + responsive web UI
    ├── database/                    # Pure-WASM SQLite (sql.js) persistence layer
    ├── logging/                     # Pino logger + live dashboard ring buffer
    ├── security/                    # Scrypt/HMAC dashboard auth & rate limiter
    ├── utils/                       # Web search, weather, news, FX, math, QR, PDF, TTS
    └── whatsapp/                    # Baileys v7 transport + Official Cloud API adapter
```

---

## Deploying to Bot-Hosting.net

1. **Create a Node.js Server** on Bot-Hosting.net (select **Node.js 22** in the startup/egg settings).
2. **Upload Files**: Upload the contents of `omnibot/` (excluding `node_modules/`, `.env`, `data/`, and `auth_info/`).
3. **Startup Settings**:
   - Main File: `index.js`
   - Ensure `npm install` runs (Bot-Hosting.net automatically installs packages from `package.json` on startup when `node_modules` is absent).
4. **Environment Variables** (or upload a `.env` file):
   - `GEMINI_API_KEY` — Your Google AI Studio key (`https://aistudio.google.com/apikey`).
   - `DASHBOARD_PASSWORD` — Strong password for the web dashboard (if omitted, a random one-time token is printed in the console on each boot).
   - `ADMIN_NUMBERS` — Comma-separated phone numbers with country code, digits only (e.g., `2348012345678`).
   - `PAIRING_PHONE_NUMBER` *(optional)* — Set your WhatsApp number (digits only) to generate an 8-digit pairing code in the console if scanning QR from the panel is inconvenient.
   - `PORT` — Bot-Hosting.net typically injects `SERVER_PORT` or `PORT` automatically; OMNIBOT respects both.
5. **Start & Link WhatsApp**:
   - Start the server from the Bot-Hosting.net panel.
   - Open your server's Web Dashboard URL (or read the QR / Pairing Code from the console).
   - On your phone: **WhatsApp → Linked Devices → Link a Device** (scan QR or choose *Link with phone number* and enter the 8-digit code).
   - Session keys are saved persistently inside `./auth_info/` and your database inside `./data/omnibot.db`.

---

## Running on Android Termux / Linux

```bash
# On Termux:
pkg update && pkg upgrade -y
pkg install -y nodejs-lts git

# Setup project:
cd omnibot
npm install --omit=dev
cp .env.example .env
# Edit .env with your GEMINI_API_KEY and DASHBOARD_PASSWORD

# Start directly:
npm start

# Or start with auto-restart watchdog:
chmod +x start.sh
./start.sh
```

> **Android Background Execution Note:** Android aggressively kills background Termux processes when the screen locks. Acquire a Termux wake lock (`termux-wake-lock`), disable battery optimization for Termux in Android Settings → Apps → Termux → Battery → Unrestricted, and run inside `tmux` or `./start.sh` for recovery.

---

## WhatsApp Integration & Compliance Notes

- **Personal Account (`WHATSAPP_MODE=baileys`)**: Uses `@whiskeysockets/baileys` (unofficial WhatsApp Web multi-device protocol). No credential theft or external extraction is used — you link your device officially via QR or 8-digit pairing code. Because Baileys is an unofficial library, Meta does not officially support it and excessive spam/automated bulk messaging can trigger account restrictions. Use reasonable rate limits (`RATE_LIMIT_MAX=20`).
- **Official Compliant Alternative (`WHATSAPP_MODE=cloud`)**: Set `WHATSAPP_MODE=cloud`, `WHATSAPP_CLOUD_TOKEN`, `WHATSAPP_CLOUD_PHONE_ID`, and `WHATSAPP_CLOUD_VERIFY_TOKEN` to use Meta's official WhatsApp Business Cloud API webhook at `/webhook/whatsapp`.

---

## Commands Quick Reference (default prefix `!`)

| Category | Commands |
| --- | --- |
| **AI** | `!ai <prompt>`, `!persona [name]`, `!reset`, `!translate <lang> <text>`, `!code <req>`, `!research <topic>`, `!summarize`, `!transcribe`, `!imagine <prompt>` |
| **Tools** | `!search <query>`, `!weather <city>`, `!news [topic]`, `!currency <amt> <FROM> <TO>`, `!calc <expr>`, `!qr <text>`, `!tts [lang:en] <text>`, `!url <https://...>` |
| **Productivity** | `!remind <10m\|2h\|1d> <msg>`, `!note <add\|list\|del>`, `!todo <add\|list\|done\|del>`, `!cmd <add\|list\|del>` |
| **General & Group** | `!help`, `!ping`, `!status`, `!group <welcome\|antilink\|autoai> <on\|off>`, `!group tagall`, `!ban <phone>`, `!unban <phone>` |
