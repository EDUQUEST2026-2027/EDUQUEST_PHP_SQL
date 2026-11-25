/* ==========================================================================
   SERVER-SYNC.JS — EDUQUEST v2.0.0
   Pont entre le moteur du jeu (localStorage) et la base MySQL (PHP).

   1. Au chargement de la page, PHP fournit window.EDUQUEST_SERVER :
        { apiBase, csrf, user, state, generatedAt }
      → l'état lu en base est recopié dans le localStorage AVANT que db.js /
        app.js ne démarrent : le jeu lit donc directement les données SQL.
   2. Chaque écriture du jeu dans une clé « eduquest_* » du joueur connecté
      (ou de la configuration admin) est mise en file d'attente puis envoyée
      à api/sync.php, qui la range dans les bonnes tables.
   3. La file d'attente est persistée : une modification non encore envoyée
      (page fermée, réseau coupé) est renvoyée au chargement suivant et n'est
      jamais écrasée par une version plus ancienne venant du serveur.

   Les invités (non connectés) jouent toujours en local, sans synchronisation.
   ========================================================================== */
(function () {
    'use strict';

    const CFG = window.EDUQUEST_SERVER;
    if (!CFG || !CFG.apiBase) return;

    let LS;
    try { LS = window.localStorage; } catch (_) { return; }
    if (!LS) return;

    const proto = Object.getPrototypeOf(LS);
    const rawSet = proto.setItem;
    const rawRemove = proto.removeItem;
    const rawGet = proto.getItem;

    const PENDING_KEY = 'eduquest_sync_pending';
    const STAMP_KEY = 'eduquest_sync_stamp';
    const SESSION_KEY = 'eduquest_session';
    const GLOBAL_KEYS = ['eduquest_admin_data', 'eduquest_admin_security', 'eduquest_admin_audit'];
    const USER_EXACT_PREFIXES = [
        'eduquest_opts_', 'eduquest_niveau_', 'eduquest_filiere_', 'eduquest_quests_',
        'eduquest_boosters_', 'eduquest_boosters_history_', 'eduquest_streak_',
        'eduquest_attempts_', 'eduquest_adaptive_',
    ];

    let user = CFG.user || null;
    let scope = user ? scopeOf(user.email) : null;
    let flushTimer = null;
    let flushing = false;
    let seq = Date.now();

    function scopeOf(email) {
        return 'u_' + String(email || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
    }

    function get(k) { try { return rawGet.call(LS, k); } catch (_) { return null; } }
    function set(k, v) { try { rawSet.call(LS, k, v); } catch (_) { } }
    function del(k) { try { rawRemove.call(LS, k); } catch (_) { } }

    function readPending() {
        try { return JSON.parse(get(PENDING_KEY) || '{}') || {}; } catch (_) { return {}; }
    }
    function writePending(p) {
        if (Object.keys(p).length) set(PENDING_KEY, JSON.stringify(p));
        else del(PENDING_KEY);
    }

    function isUserKey(k, sc) {
        const s = sc === undefined ? scope : sc;
        if (!s) return false;
        if (USER_EXACT_PREFIXES.some(p => k === p + s)) return true;
        return k.indexOf('eduquest_prog_' + s + '_') === 0;
    }
    function isSyncable(k) {
        if (!user) return false;
        if (GLOBAL_KEYS.indexOf(k) !== -1) return user.role === 'admin';
        return isUserKey(k);
    }

    /* ---------------- Hydratation : base → localStorage ---------------- */

    function writeSession(u) {
        if (u) {
            set(SESSION_KEY, JSON.stringify({
                token: 'php-session', server: true,
                username: u.username, email: u.email, role: u.role === 'admin' ? 'admin' : 'eleve',
            }));
        } else {
            del(SESSION_KEY);
        }
    }

    /** Applique l'état serveur (clés absentes = supprimées), sauf les clés en attente d'envoi. */
    function applyState(state, generatedAt) {
        const stamp = parseInt(get(STAMP_KEY) || '0', 10) || 0;
        if (generatedAt && stamp && generatedAt < stamp) {
            return false; // page servie depuis un cache plus ancien que nos dernières données
        }
        const pending = readPending();
        const incoming = state || {};
        Object.keys(incoming).forEach(k => {
            if (pending[k] === undefined && typeof incoming[k] === 'string') set(k, incoming[k]);
        });
        const stale = [];
        for (let i = 0; i < LS.length; i++) {
            const k = LS.key(i);
            if (!k || pending[k] !== undefined || Object.prototype.hasOwnProperty.call(incoming, k)) continue;
            if (GLOBAL_KEYS.indexOf(k) !== -1 || isUserKey(k)) stale.push(k);
        }
        stale.forEach(del);
        if (generatedAt) set(STAMP_KEY, String(generatedAt));
        return true;
    }

    /* ---------------- Envoi : localStorage → base ---------------- */

    function markPending(k) {
        const p = readPending();
        p[k] = ++seq;
        writePending(p);
        scheduleFlush();
    }

    function scheduleFlush(delay) {
        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = setTimeout(() => { flushTimer = null; flush(); }, typeof delay === 'number' ? delay : 700);
    }

    async function flush(opts) {
        if (!user) return { ok: true };
        if (flushing && !(opts && opts.keepalive)) { scheduleFlush(400); return { ok: false }; }
        const pending = readPending();
        const keys = Object.keys(pending).filter(isSyncable);
        // Les clés qui ne concernent plus le compte connecté sont abandonnées
        const dropped = Object.keys(pending).filter(k => keys.indexOf(k) === -1);
        if (dropped.length) {
            const p = readPending();
            dropped.forEach(k => { delete p[k]; });
            writePending(p);
        }
        if (!keys.length) return { ok: true };

        const sent = {};
        const changes = {};
        keys.forEach(k => { sent[k] = pending[k]; changes[k] = get(k); });
        const body = JSON.stringify({ csrf: CFG.csrf, changes });

        flushing = true;
        try {
            const res = await fetch(CFG.apiBase + 'sync.php', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': CFG.csrf },
                body,
                keepalive: Boolean(opts && opts.keepalive) && body.length < 60000,
            });
            const data = await res.json().catch(() => null);
            if (!res.ok || !data || !data.ok) return { ok: false, status: res.status };
            const done = (data.applied || []).concat(data.ignored || []);
            const p = readPending();
            done.forEach(k => { if (p[k] === sent[k]) delete p[k]; });
            writePending(p);
            if (data.serverTime) set(STAMP_KEY, String(data.serverTime));
            if (Object.keys(p).some(isSyncable)) scheduleFlush();
            return { ok: true };
        } catch (_) {
            scheduleFlush(5000); // réseau indisponible : nouvel essai plus tard
            return { ok: false };
        } finally {
            flushing = false;
        }
    }

    /* ---------------- Interception des écritures du jeu ---------------- */

    proto.setItem = function (k, v) {
        rawSet.call(this, k, v);
        if (this === LS && isSyncable(String(k))) markPending(String(k));
    };
    proto.removeItem = function (k) {
        rawRemove.call(this, k);
        if (this === LS && isSyncable(String(k))) markPending(String(k));
    };

    /* ---------------- Démarrage ---------------- */

    if (applyState(CFG.state, CFG.generatedAt)) {
        writeSession(user);
    }
    if (Object.keys(readPending()).length) scheduleFlush(300);

    window.addEventListener('pagehide', () => { flush({ keepalive: true }); });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flush({ keepalive: true });
    });

    /* API utilisée par js/db.js (connexion / déconnexion sans rechargement) */
    window.EduSync = {
        get user() { return user; },
        get csrf() { return CFG.csrf; },
        get apiBase() { return CFG.apiBase; },
        flush,
        /** Change d'utilisateur et applique l'état renvoyé par le serveur. */
        setUser(nextUser, state, generatedAt) {
            const prevScope = scope;
            user = nextUser || null;
            scope = user ? scopeOf(user.email) : null;
            if (!user && prevScope) {
                // Déconnexion : les données du compte restent en base, on nettoie ce poste
                // (sauf les modifications pas encore envoyées, renvoyées à la prochaine connexion)
                const pending = readPending();
                const mine = [];
                for (let i = 0; i < LS.length; i++) {
                    const k = LS.key(i);
                    if (k && pending[k] === undefined && isUserKey(k, prevScope)) mine.push(k);
                }
                mine.forEach(del);
            }
            if (user && state) applyState(state, generatedAt);
            writeSession(user);
        },
        applyState,
    };
})();
