/**
 * Wall of Fame — public display server (read-only).
 *
 * Screens, innovations and people are managed in DF Virtual Cards
 * (Admin → Wall of Fame); that app owns the login and the database. This server
 * only serves the display templates and proxies screen data from Virtual Cards,
 * falling back to the bundled database.json snapshot if Virtual Cards is
 * unreachable. It holds no credentials and has no write endpoints.
 *
 * Env: WOF_DATA_SOURCE — Virtual Cards base URL (default https://urbncard.vercel.app)
 */
const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3001;
const ROOT = path.join(__dirname, '..');
const DB_FILE = fs.existsSync(path.join(ROOT, 'database.json'))
    ? path.join(ROOT, 'database.json')
    : path.join(__dirname, 'database.json');

const DATA_SOURCE = String(process.env.WOF_DATA_SOURCE || 'https://urbncard.vercel.app').replace(/\/+$/, '');

app.use(express.json({ limit: '256kb' }));
app.use(express.static(ROOT, { dotfiles: 'deny', index: false }));

const readSnapshot = () => {
    try {
        if (fs.existsSync(DB_FILE)) return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')).locations || [];
    } catch (e) {
        console.error('readSnapshot error:', e);
    }
    return [];
};

async function fromSource(id) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
        const url = `${DATA_SOURCE}/api/wof/public/screens${id ? '/' + encodeURIComponent(id) : ''}`;
        const r = await fetch(url, { signal: controller.signal });
        if (!r.ok) throw new Error(`Virtual Cards answered ${r.status}`);
        return await r.json();
    } finally {
        clearTimeout(timer);
    }
}

async function getLocation(id) {
    try {
        const data = await fromSource(id);
        if (data && data.id) return data;
    } catch (e) {
        console.warn('Virtual Cards unreachable, using database.json:', e.message || e);
    }
    return readSnapshot().find(l => l.id === id) || null;
}

const { translateText, translateArray } = require('./translate');

// --- API ROUTES (read-only) ---

app.get('/api/locations', async (req, res) => {
    try {
        const data = await fromSource(null);
        if (Array.isArray(data) && data.length) return res.json(data);
    } catch (e) {
        console.warn('Virtual Cards unreachable, using database.json:', e.message || e);
    }
    res.json(readSnapshot());
});

app.get('/api/locations/:id', async (req, res) => {
    const location = await getLocation(req.params.id);
    if (location) return res.json(location);
    res.status(404).json({ error: 'Location not found' });
});

// On-screen language switching for the display templates.
app.post('/api/translate', async (req, res) => {
    try {
        const { text, arr, from = 'en', to = 'lv' } = req.body || {};
        if (Array.isArray(arr)) {
            if (arr.length > 200) return res.status(400).json({ error: 'Too many items' });
            return res.json({ success: true, translated: await translateArray(arr, from, to) });
        }
        if (typeof text === 'string') {
            if (text.length > 5000) return res.status(400).json({ error: 'Text too long' });
            return res.json({ success: true, translated: await translateText(text, from, to) });
        }
        res.status(400).json({ error: "Please provide 'text' string or 'arr' array to translate." });
    } catch (err) {
        console.error('Translate endpoint error:', err);
        res.status(500).json({ error: 'Translation failed' });
    }
});

// Login, screen editing and uploads moved to Virtual Cards.
const moved = (req, res) => res.status(410).json({
    error: 'Screens are managed in DF Virtual Cards (Admin → Wall of Fame).',
    manageAt: `${DATA_SOURCE}/admin?section=wall`,
});
app.post('/api/auth', moved);
app.post('/api/locations', moved);
app.put('/api/locations/:id', moved);
app.delete('/api/locations/:id', moved);
app.post('/api/upload', moved);

// --- RENDERER ROUTE ---

app.get('/view/:id', async (req, res) => {
    const location = await getLocation(req.params.id);
    if (!location) return res.status(404).send('<h1>Screen not found</h1>');

    const templateName = String(location.template || 'designfactory').replace(/[^a-z0-9-]/gi, '');
    const templatePath = path.join(ROOT, 'templates', `${templateName}.html`);
    if (!fs.existsSync(templatePath)) return res.status(404).send('<h1>Template not found</h1>');
    res.sendFile(templatePath);
});

// JSON error handler for body-parser syntax errors
app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        return res.status(400).json({ error: 'Malformed JSON payload' });
    }
    next(err);
});

app.all('/api/*', (req, res) => {
    res.status(404).json({ error: `API route ${req.method} ${req.originalUrl} not found` });
});

app.use((err, req, res, next) => {
    console.error('Unhandled server error:', err);
    if (res.headersSent) return next(err);
    res.status(err.status || 500).json({ error: 'Internal Server Error' });
});

if (process.env.NODE_ENV !== 'production') {
    app.listen(PORT, () => {
        console.log(`Wall of Fame display server on http://localhost:${PORT} (data from ${DATA_SOURCE})`);
    });
}

module.exports = app;
