/**
 * Wall of Fame — read-only data shim for the public screens.
 *
 * Screens, innovations and people are managed in DF Virtual Cards
 * (Admin → Wall of Fame), which is now the single source of truth and the only
 * place with a login. This shim wraps window.fetch so the templates' existing
 * calls keep working on any hosting (Node, Vercel or plain static files):
 *
 *   GET /api/locations       → <Virtual Cards>/api/wof/public/screens
 *   GET /api/locations/:id   → <Virtual Cards>/api/wof/public/screens/:id
 *
 * If Virtual Cards can't be reached, it falls back to the bundled database.json
 * snapshot so a screen never goes blank. There are no credentials in this file
 * and nothing here can write data.
 *
 * To point at another Virtual Cards deployment, set window.WOF_DATA_SOURCE
 * before this script loads, e.g. <script>window.WOF_DATA_SOURCE='https://…'</script>
 *
 * Also exposes:
 *   window.APP_ROOT             — subfolder-safe app root, e.g. "/wall-of-fame/"
 *   window.viewUrlFor(id,tmpl)  — public viewer URL for a screen
 *   window.resolvePhotoUrl(p)   — absolute or app-relative photo URL
 */
(function () {
    'use strict';

    var DEFAULT_SOURCE = 'https://urbncard.vercel.app';
    var DATA_SOURCE = String(window.WOF_DATA_SOURCE || DEFAULT_SOURCE).replace(/\/+$/, '');
    var SOURCE_TIMEOUT_MS = 5000;

    // e.g. "/wall-of-fame/templates/x.html" -> "/wall-of-fame/"
    var APP_ROOT = window.location.pathname.replace(/[^/]*$/, '').replace(/(templates|view)\/$/, '');
    if (APP_ROOT.charAt(APP_ROOT.length - 1) !== '/') APP_ROOT += '/';
    window.APP_ROOT = APP_ROOT;
    window.WOF_DATA_SOURCE = DATA_SOURCE;

    window.viewUrlFor = function (id, tmpl) {
        return window.location.origin + APP_ROOT + 'templates/' +
            encodeURIComponent(tmpl || 'designfactory') + '.html?id=' + encodeURIComponent(id);
    };

    window.resolvePhotoUrl = function (photoPath) {
        if (!photoPath) return '';
        if (/^(data:|blob:|https?:\/\/)/.test(photoPath)) return photoPath;
        var cleanPath = photoPath.replace(/^\/?(uploads\/)?/, '');
        if (window.location.protocol === 'file:') {
            return (window.location.pathname.indexOf('/templates/') !== -1 || window.location.pathname.indexOf('\\templates\\') !== -1)
                ? '../uploads/' + cleanPath
                : 'uploads/' + cleanPath;
        }
        return APP_ROOT + 'uploads/' + cleanPath;
    };

    var _fetch = window.fetch.bind(window);

    function jsonResp(obj, status) {
        return new window.Response(JSON.stringify(obj), {
            status: status || 200,
            headers: { 'Content-Type': 'application/json' }
        });
    }

    function withTimeout(promise, ms) {
        return Promise.race([
            promise,
            new Promise(function (_, reject) { setTimeout(function () { reject(new Error('timeout')); }, ms); })
        ]);
    }

    async function gTranslate(text, from, to) {
        var clean = String(text || '').trim();
        if (!clean) return '';
        if (from === to) return clean;
        try {
            var r = await _fetch('https://translate.googleapis.com/translate_a/single?client=gtx&sl=' +
                encodeURIComponent(from) + '&tl=' + encodeURIComponent(to) + '&dt=t&q=' + encodeURIComponent(clean));
            if (r.ok) {
                var j = await r.json();
                if (Array.isArray(j) && Array.isArray(j[0])) {
                    var t = j[0].map(function (x) { return x[0]; }).filter(Boolean).join('');
                    if (t && t.trim()) return t.trim();
                }
            }
        } catch (e) { /* fall through */ }
        return clean;
    }

    async function loadSnapshot() {
        try {
            var r = await _fetch(APP_ROOT + 'database.json?t=' + Date.now());
            if (r.ok) {
                var j = await r.json();
                if (j && Array.isArray(j.locations)) return j.locations;
            }
        } catch (e) { /* ignore */ }
        return [];
    }

    async function fromSource(id) {
        var url = DATA_SOURCE + '/api/wof/public/screens' + (id ? '/' + encodeURIComponent(id) : '');
        var r = await withTimeout(_fetch(url, { mode: 'cors', credentials: 'omit' }), SOURCE_TIMEOUT_MS);
        if (!r.ok) throw new Error('source ' + r.status);
        return r.json();
    }

    async function handle(url, opts) {
        opts = opts || {};
        var method = String(opts.method || 'GET').toUpperCase();
        var u;
        try { u = new URL(String(url), window.location.origin); }
        catch (e) { return jsonResp({ error: 'Bad request' }, 400); }
        var parts = u.pathname.split('/').filter(Boolean);
        var apiIdx = parts.lastIndexOf('api');
        var res = apiIdx > -1 ? parts.slice(apiIdx + 1) : [];

        // ---- GET /api/locations[/:id] ----
        if (res[0] === 'locations' && method === 'GET') {
            var id = res[1] ? decodeURIComponent(res[1]) : null;
            try {
                var data = await fromSource(id);
                if (id ? (data && data.id) : (Array.isArray(data) && data.length)) return jsonResp(data);
            } catch (e) {
                console.warn('[Wall of Fame] Virtual Cards unreachable, using bundled snapshot:', e.message || e);
            }
            var all = await loadSnapshot();
            if (!id) return jsonResp(all);
            var found = all.find(function (l) { return l.id === id; });
            return found ? jsonResp(found) : jsonResp({ error: 'Location not found' }, 404);
        }

        // ---- POST /api/translate (used for on-screen language switching) ----
        if (res[0] === 'translate' && method === 'POST') {
            var body = null;
            try { body = opts.body ? JSON.parse(opts.body) : null; } catch (e) { body = null; }
            var from = (body && body.from) || 'en';
            var to = (body && body.to) || 'lv';
            if (body && Array.isArray(body.arr)) {
                var out = [];
                for (var i = 0; i < body.arr.length; i++) out.push(await gTranslate(body.arr[i], from, to));
                return jsonResp({ success: true, translated: out });
            }
            if (body && typeof body.text === 'string') {
                return jsonResp({ success: true, translated: await gTranslate(body.text, from, to) });
            }
            return jsonResp({ error: "Please provide 'text' string or 'arr' array." }, 400);
        }

        // Everything else (writes, auth) moved to Virtual Cards.
        return jsonResp({
            error: 'Screens are managed in DF Virtual Cards (Admin → Wall of Fame).',
            manageAt: DATA_SOURCE + '/admin?section=wall'
        }, 410);
    }

    window.fetch = function (url, opts) {
        var s = String((url && url.url) || url || '');
        var isApi = s.indexOf('/api/') === 0 || s.indexOf('../api/') === 0 ||
            (s.indexOf(window.location.origin) === 0 && s.indexOf('/api/') > -1);
        if (!isApi) return _fetch(url, opts);
        return handle(s, opts);
    };
})();
