/* ==========================================================================
   DB.JS — EDUQUEST v1.26.0 (Édition Hybride LocalStorage + API PHP 8 / MySQL)
   Couche d'abstraction Base de Données (LocalStorage / API REST PHP PDO SQL).

   RÔLE :
   Ce fichier est le pont entre le front-end (app.js, admin.js) et la base de
   données SQL (schema.sql via api/index.php). Il expose l'objet global "DB".

   FONCTIONNEMENT EN DEUX MODES :
   ┌─────────────────────────────────────────────────────────────────────────┐
   │  MODE LOCAL (par défaut hors serveur ou tests unitaires)                │
   │  → Toutes les données sont stockées dans le localStorage du navigateur  │
   │    avec isolation stricte par compte (_userScope).                      │
   ├─────────────────────────────────────────────────────────────────────────┤
   │  MODE API PHP/SQL (activable dynamiquement via DB.setApiUrl('./api'))   │
   │  → Cache optimiste local + synchronisation REST vers api/index.php      │
   │  → Supporte MySQL / MariaDB (schema.sql) et repli PDO SQLite.           │
   └─────────────────────────────────────────────────────────────────────────┘
   ========================================================================== */

const DB = (() => {

    /* -----------------------------------------------------------------------
       CONFIGURATION DYNAMIQUE DE L'API PHP / SQL
    ----------------------------------------------------------------------- */
    let _runtimeApiUrl = null; // Par défaut null (mode local) ; modifiable via DB.setApiUrl()

    const KEYS = {
        OPTIONS: 'eduquest_options',
        NIVEAU: 'eduquest_niveau',
        TRACK: 'eduquest_current_track',
        MUSIC_TIME: 'eduquest_music_time',
        SESSION: 'eduquest_session',
        QUESTS: 'eduquest_daily_quests',
        API_URL: 'eduquest_api_url',
        DEVOIRS: 'eduquest_devoirs',
        DEVOIRS_RESULTS: 'eduquest_devoirs_results',
    };

    function getApiUrl() {
        if (_runtimeApiUrl !== null) return _runtimeApiUrl || null;
        try {
            const stored = localStorage.getItem(KEYS.API_URL);
            if (stored && stored.trim() !== '') return stored.trim();
        } catch { }
        return null;
    }

    function setApiUrl(url) {
        const clean = url ? String(url).trim().replace(/\/+$/, '') : null;
        _runtimeApiUrl = clean || '';
        try {
            if (clean) localStorage.setItem(KEYS.API_URL, clean);
            else localStorage.removeItem(KEYS.API_URL);
        } catch { }
        return clean;
    }

    function _useApi() {
        const u = getApiUrl();
        return Boolean(u && u.length > 0);
    }

    /* -----------------------------------------------------------------------
       UTILITAIRE — Requêtes HTTP vers l'API REST PHP (api/index.php)
    ----------------------------------------------------------------------- */
    function _buildEndpointUrl(baseUrl, endpoint) {
        const base = String(baseUrl || '').replace(/\/+$/, '');
        const ep = String(endpoint || '/');
        // Si l'URL pointe vers un dossier local './api' ou '/api', on passe par index.php?route=...
        // pour garantir la compatibilité même si mod_rewrite Apache est désactivé.
        if (base.endsWith('/api') || base === './api' || base === 'api' || base.endsWith('index.php')) {
            const scriptUrl = base.endsWith('index.php') ? base : (base + '/index.php');
            const qPos = ep.indexOf('?');
            if (qPos !== -1) {
                const routePart = ep.slice(0, qPos);
                const queryPart = ep.slice(qPos + 1);
                return scriptUrl + '?route=' + encodeURIComponent(routePart) + '&' + queryPart;
            }
            return scriptUrl + '?route=' + encodeURIComponent(ep);
        }
        return base + ep;
    }

    async function apiRequest(method, endpoint, body = null) {
        const currentApiUrl = getApiUrl();
        if (!currentApiUrl) {
            return { ok: false, data: null, error: 'Mode API non activé.' };
        }
        const session = _getSession();
        const headers = { 'Content-Type': 'application/json' };

        if (session && session.token) {
            headers['Authorization'] = 'Bearer ' + session.token;
        }

        try {
            const targetUrl = _buildEndpointUrl(currentApiUrl, endpoint);
            const res = await fetch(targetUrl, {
                method,
                headers,
                body: body ? JSON.stringify(body) : undefined,
            });
            const data = await res.json();
            return {
                ok: res.ok && data && data.ok !== false,
                data,
                error: (res.ok && (!data || data.ok !== false)) ? null : ((data && (data.message || data.error)) || 'Erreur serveur')
            };
        } catch (e) {
            return { ok: false, data: null, error: 'Impossible de joindre le serveur PHP/SQL.' };
        }
    }

    /**
     * Vérifie la santé du backend PHP/SQL (utilisé par l'admin et l'auto-détection).
     */
    async function checkServerHealth(customUrl = null) {
        const base = customUrl ? String(customUrl).trim().replace(/\/+$/, '') : (getApiUrl() || './api');
        try {
            const url = _buildEndpointUrl(base, '/health');
            const res = await fetch(url, { method: 'GET', headers: { 'Accept': 'application/json' } });
            const data = await res.json();
            if (res.ok && data && data.ok) {
                return { ok: true, data, apiUrl: base };
            }
            return { ok: false, error: (data && data.message) || 'Réponse invalide du serveur.' };
        } catch (err) {
            return { ok: false, error: 'Serveur PHP injoignable sur ' + base };
        }
    }

    /* -----------------------------------------------------------------------
       GESTION DE SESSION
    ----------------------------------------------------------------------- */
    function _getSession() {
        try {
            return JSON.parse(localStorage.getItem(KEYS.SESSION) || 'null');
        } catch { return null; }
    }

    function _setSession(session) {
        try {
            if (session) {
                localStorage.setItem(KEYS.SESSION, JSON.stringify(session));
            } else {
                localStorage.removeItem(KEYS.SESSION);
            }
        } catch { }
    }

    function _userScope() {
        const session = _getSession();
        if (session && session.email) {
            return 'u_' + String(session.email).trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
        }
        return 'guest';
    }

    function _optionsKey() {
        return 'eduquest_opts_' + _userScope();
    }

    /* -----------------------------------------------------------------------
       OPTIONS DU JEU
    ----------------------------------------------------------------------- */
    function getOption(name) {
        try {
            const key = _optionsKey();
            let raw = localStorage.getItem(key);
            if (!raw) {
                const legacy = localStorage.getItem(KEYS.OPTIONS);
                if (legacy) {
                    try { localStorage.setItem(key, legacy); } catch { }
                    raw = legacy;
                }
            }
            const options = JSON.parse(raw || '{}');
            if (Object.prototype.hasOwnProperty.call(options, name)) {
                return options[name];
            }
            if (_useApi()) {
                const cache = _getOptionsCache();
                return (cache && Object.prototype.hasOwnProperty.call(cache, name)) ? cache[name] : null;
            }
            return null;
        } catch { return null; }
    }

    function saveOption(name, value) {
        const strVal = value !== null && value !== undefined ? String(value) : '';
        try {
            const key = _optionsKey();
            const options = JSON.parse(localStorage.getItem(key) || '{}');
            options[name] = strVal;
            localStorage.setItem(key, JSON.stringify(options));
        } catch { }

        if (_useApi()) {
            const cache = _getOptionsCache();
            cache[name] = strVal;
            _setOptionsCache(cache);
            saveOptionAsync(name, strVal).catch(() => { });
        }
    }

    async function saveOptionAsync(name, value) {
        if (!_useApi()) {
            saveOption(name, value);
            return { ok: true };
        }
        return await apiRequest('POST', '/options', { cle: name, valeur: String(value) });
    }

    async function getOptionAsync(name) {
        if (!_useApi()) return getOption(name);
        const res = await apiRequest('GET', '/options/' + encodeURIComponent(name));
        if (res.ok && res.data && res.data.valeur !== null && res.data.valeur !== undefined) {
            const val = String(res.data.valeur);
            const cache = _getOptionsCache();
            cache[name] = val;
            _setOptionsCache(cache);
            try {
                const key = _optionsKey();
                const options = JSON.parse(localStorage.getItem(key) || '{}');
                options[name] = val;
                localStorage.setItem(key, JSON.stringify(options));
            } catch { }
            return val;
        }
        return getOption(name);
    }

    async function syncOptionsFromServer() {
        if (!_useApi()) return;
        const res = await apiRequest('GET', '/options');
        if (res.ok && Array.isArray(res.data)) {
            const newCache = {};
            const key = _optionsKey();
            let scoped = {};
            try { scoped = JSON.parse(localStorage.getItem(key) || '{}'); } catch { scoped = {}; }
            res.data.forEach(opt => {
                if (opt && opt.cle) {
                    newCache[opt.cle] = String(opt.valeur);
                    scoped[opt.cle] = String(opt.valeur);
                }
            });
            _setOptionsCache(newCache);
            try { localStorage.setItem(key, JSON.stringify(scoped)); } catch { }
        }
    }

    /**
     * Synchronise les données locales (options, boosters, badges) avec le serveur SQL après connexion.
     */
    async function syncLocalToServer() {
        if (!_useApi() || !isLoggedIn()) return { ok: false };
        let localOpts = {};
        try { localOpts = JSON.parse(localStorage.getItem(_optionsKey()) || '{}'); } catch { }
        const boosters = getBoosters();
        const badges = getBadges();

        const res = await apiRequest('POST', '/player/sync', {
            options: localOpts,
            boosters,
            badges,
        });

        if (res.ok && res.data) {
            if (res.data.options && typeof res.data.options === 'object') {
                const merged = { ...localOpts, ...res.data.options };
                try { localStorage.setItem(_optionsKey(), JSON.stringify(merged)); } catch { }
                _setOptionsCache(merged);
            }
            if (res.data.boosters && typeof res.data.boosters === 'object') {
                try { localStorage.setItem(_boostersKey(), JSON.stringify(res.data.boosters)); } catch { }
            }
            if (Array.isArray(res.data.badges)) {
                try {
                    const opts = JSON.parse(localStorage.getItem(_optionsKey()) || '{}');
                    opts.dash_badges = JSON.stringify(res.data.badges);
                    localStorage.setItem(_optionsKey(), JSON.stringify(opts));
                } catch { }
            }
        }
        return res;
    }

    function _getOptionsCache() {
        try { return JSON.parse(localStorage.getItem(KEYS.OPTIONS) || '{}'); } catch { return {}; }
    }

    function _setOptionsCache(cache) {
        try { localStorage.setItem(KEYS.OPTIONS, JSON.stringify(cache)); } catch { }
    }

    /* -----------------------------------------------------------------------
       PROGRESSION DES NIVEAUX
    ----------------------------------------------------------------------- */
    function _normalizeSubjectSlug(matiere) {
        const clean = String(matiere || '').toLowerCase().trim();
        const map = {
            'mathematiques': 'maths',
            'mathématiques': 'maths',
            'technologie': 'techno',
            'français': 'francais',
            'géographie': 'geo',
            'geographie': 'geo',
        };
        return map[clean] || clean;
    }

    function _progressKey(matiere, niveau) {
        const mat = _normalizeSubjectSlug(matiere);
        const niv = String(niveau || '6eme').toLowerCase().trim();
        return 'eduquest_prog_' + _userScope() + '_' + mat + '_' + niv;
    }

    async function loadProgress(matiere, niveau) {
        const mat = _normalizeSubjectSlug(matiere);
        const niv = String(niveau || '6eme').toLowerCase().trim();
        if (_useApi() && isLoggedIn()) {
            const res = await apiRequest('GET',
                '/progression/' + encodeURIComponent(mat) + '/' + encodeURIComponent(niv)
            );
            if (res.ok && res.data && res.data.levels) {
                try {
                    localStorage.setItem(_progressKey(mat, niv), JSON.stringify(res.data));
                } catch { }
                return res.data;
            }
        }
        return getProgressSync(mat, niv);
    }

    async function saveProgress(matiere, niveau, data) {
        const mat = _normalizeSubjectSlug(matiere);
        const niv = String(niveau || '6eme').toLowerCase().trim();
        try {
            localStorage.setItem(_progressKey(mat, niv), JSON.stringify(data));
        } catch { }

        if (_useApi() && isLoggedIn()) {
            return await apiRequest('POST', '/progression', { matiere: mat, niveau: niv, data });
        }
        return { ok: true };
    }

    function getProgressSync(matiere, niveau) {
        try {
            const mat = _normalizeSubjectSlug(matiere);
            const niv = String(niveau || '6eme').toLowerCase().trim();
            const key = _progressKey(mat, niv);
            let saved = localStorage.getItem(key);
            if (!saved) {
                const rawKey = 'eduquest_prog_' + _userScope() + '_' + String(matiere || '').toLowerCase().trim() + '_' + niv;
                saved = localStorage.getItem(rawKey);
            }
            if (!saved) {
                const legacyKey = 'eduquest_' + String(matiere || '').toLowerCase() + '_' + niv + '_progress';
                saved = localStorage.getItem(legacyKey);
                if (saved) {
                    try { localStorage.setItem(key, saved); } catch { }
                }
            }
            return saved ? JSON.parse(saved) : null;
        } catch { return null; }
    }

    /* -----------------------------------------------------------------------
       NIVEAU SCOLAIRE SÉLECTIONNÉ
    ----------------------------------------------------------------------- */
    function _niveauKey() {
        return 'eduquest_niveau_' + _userScope();
    }

    function getNiveau() {
        try {
            return localStorage.getItem(_niveauKey()) || localStorage.getItem(KEYS.NIVEAU) || null;
        } catch { return null; }
    }

    function setNiveau(niveau) {
        try {
            localStorage.setItem(_niveauKey(), niveau);
            if (_userScope() === 'guest') {
                localStorage.setItem(KEYS.NIVEAU, niveau);
            }
        } catch { }
        if (_useApi() && isLoggedIn()) {
            saveOptionAsync('niveau_actuel', niveau).catch(() => { });
        }
    }

    /* -----------------------------------------------------------------------
       AUTHENTIFICATION (Connexion / Inscription / Déconnexion / Rôle Admin)
    ----------------------------------------------------------------------- */
    async function login(email, password) {
        const cleanEmail = String(email || '').trim().toLowerCase();
        if (_useApi()) {
            const res = await apiRequest('POST', '/auth/login', { email: cleanEmail, password });
            if (res.ok && res.data && res.data.token) {
                const userRole = _normalizeRole(res.data.role || 'eleve');
                _setSession({
                    id: res.data.id || null,
                    token: res.data.token,
                    username: res.data.username,
                    email: res.data.email || cleanEmail,
                    role: userRole,
                });
                if (typeof res.data.xp === 'number') {
                    saveOption('dash_xp', String(res.data.xp));
                }
                if (typeof res.data.coins === 'number') {
                    saveOption('dash_coins', String(res.data.coins));
                }
                await syncLocalToServer().catch(() => { });
            }
            return res.ok
                ? { ok: true, username: res.data.username, role: _normalizeRole(res.data.role || 'eleve') }
                : { ok: false, error: res.error || 'Email ou mot de passe incorrect.' };
        }

        // Mode local : vérification dans le localStorage (avec sel email + migration transparente)
        const users = _getLocalUsers();
        const saltedHash = await _secureHash(password, cleanEmail);
        const unsaltedHash = await _secureHash(password);

        let user = users.find(u => String(u.email || '').toLowerCase() === cleanEmail && (u.password === saltedHash || u.password === unsaltedHash));

        if (!user) {
            const legacyCandidate = users.find(u => String(u.email || '').toLowerCase() === cleanEmail && u.password === _legacyHash(password));
            if (legacyCandidate) {
                user = legacyCandidate;
            }
        }

        if (user) {
            // Mise à niveau automatique vers le hash salé SHA-256
            if (user.password !== saltedHash) {
                user.password = saltedHash;
                _setLocalUsers(users);
            }
            const role = _normalizeRole(user.role || 'eleve');
            _setSession({
                token: 'local_' + Date.now(),
                username: user.username,
                email: user.email,
                role,
            });
            return { ok: true, username: user.username, role };
        }
        return { ok: false, error: 'Email ou mot de passe incorrect.' };
    }

    async function register(email, username, password) {
        const cleanEmail = String(email || '').trim().toLowerCase();
        const cleanUser = String(username || '').trim();

        // Vérifie si l'administrateur a désactivé les inscriptions
        if (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function') {
            const cfg = AdminStore.getSiteConfig();
            if (cfg && cfg.allowRegistration === false) {
                return { ok: false, error: "Les inscriptions sont actuellement fermées par l'administrateur." };
            }
        }

        if (_useApi()) {
            const res = await apiRequest('POST', '/auth/register', { email: cleanEmail, username: cleanUser, password });
            if (res.ok && res.data && res.data.token) {
                const role = _normalizeRole(res.data.role || 'eleve');
                _setSession({
                    id: res.data.id || null,
                    token: res.data.token,
                    username: res.data.username || cleanUser,
                    email: cleanEmail,
                    role,
                });
                await syncLocalToServer().catch(() => { });
            }
            return res.ok
                ? { ok: true, username: cleanUser, role: 'eleve' }
                : { ok: false, error: res.error || 'Inscription impossible.' };
        }

        const users = _getLocalUsers();
        if (users.find(u => String(u.email || '').toLowerCase() === cleanEmail)) {
            return { ok: false, error: 'Cet email est déjà utilisé.' };
        }
        const hashedPassword = await _secureHash(password, cleanEmail);
        // Si c'est le tout premier compte créé en local et qu'aucun admin n'existe, rôle eleve par défaut (sauf email admin@eduquest.fr)
        const role = cleanEmail === 'admin@eduquest.fr' ? 'admin' : 'eleve';
        users.push({
            email: cleanEmail,
            username: cleanUser,
            password: hashedPassword,
            role,
            created: new Date().toISOString(),
        });
        _setLocalUsers(users);
        _setSession({ token: 'local_' + Date.now(), username: cleanUser, email: cleanEmail, role });
        return { ok: true, username: cleanUser, role };
    }

    async function logout() {
        if (_useApi()) {
            await apiRequest('POST', '/auth/logout').catch(() => { });
        }
        _setSession(null);
    }

    function getCurrentUser() {
        const session = _getSession();
        if (!session) return null;
        return {
            id: session.id || null,
            username: session.username,
            email: session.email,
            role: _normalizeRole(session.role || 'eleve'),
        };
    }

    function isLoggedIn() {
        return _getSession() !== null;
    }

    /**
     * Vérifie si l'utilisateur courant dispose réellement des droits administrateur.
     * En mode local, revalide la concordance avec la base d'utilisateurs locale.
     */
    function isAdmin() {
        const session = _getSession();
        if (!session || session.role !== 'admin') return false;
        if (!_useApi()) {
            const users = _getLocalUsers();
            if (users.length > 0) {
                const found = users.find(u => String(u.email || '').toLowerCase() === String(session.email || '').toLowerCase());
                if (found) return _normalizeRole(found.role) === 'admin';
            }
        }
        return true;
    }

    /* -----------------------------------------------------------------------
       BADGES (SUCCÈS)
    ----------------------------------------------------------------------- */
    function getBadges() {
        try { return JSON.parse(getOption('dash_badges') || '[]'); }
        catch { return []; }
    }

    function unlockBadge(badgeId) {
        const badges = getBadges();
        if (badges.includes(badgeId)) return false;
        badges.push(badgeId);
        saveOption('dash_badges', JSON.stringify(badges));
        if (_useApi() && isLoggedIn()) {
            apiRequest('POST', '/badges', { action: 'unlock', badgeId }).catch(() => { });
        }
        return true;
    }

    function lockBadge(badgeId) {
        const badges = getBadges().filter(b => b !== badgeId);
        saveOption('dash_badges', JSON.stringify(badges));
        if (_useApi() && isLoggedIn()) {
            apiRequest('POST', '/badges', { action: 'lock', badgeId }).catch(() => { });
        }
        return true;
    }

    function resetBadges() {
        saveOption('dash_badges', JSON.stringify([]));
        if (_useApi() && isLoggedIn()) {
            apiRequest('POST', '/badges', { action: 'reset' }).catch(() => { });
        }
        return true;
    }

    function setBadges(list) {
        const clean = Array.isArray(list) ? list : [];
        saveOption('dash_badges', JSON.stringify(clean));
        if (_useApi() && isLoggedIn()) {
            apiRequest('POST', '/badges', { action: 'set', badges: clean }).catch(() => { });
        }
        return true;
    }

    /* -----------------------------------------------------------------------
       POTIONS ET BOOSTERS (Consommables)
    ----------------------------------------------------------------------- */
    function _boostersKey() {
        return 'eduquest_boosters_' + _userScope();
    }

    function _boostersHistoryKey() {
        return 'eduquest_boosters_history_' + _userScope();
    }

    function getBoosters() {
        try {
            return JSON.parse(localStorage.getItem(_boostersKey())) || {};
        } catch {
            return {};
        }
    }

    function getBoostersHistory() {
        try {
            return JSON.parse(localStorage.getItem(_boostersHistoryKey())) || { acquired: {}, used: {} };
        } catch {
            return { acquired: {}, used: {} };
        }
    }

    function _recordBoosterHistory(type, id, count = 1) {
        try {
            const h = getBoostersHistory();
            if (!h.acquired) h.acquired = {};
            if (!h.used) h.used = {};
            const num = parseInt(count, 10) || 1;
            if (type === 'acquired') {
                h.acquired[id] = (h.acquired[id] || 0) + num;
            } else if (type === 'used') {
                h.used[id] = (h.used[id] || 0) + num;
            }
            localStorage.setItem(_boostersHistoryKey(), JSON.stringify(h));
        } catch { }
    }

    function hasBooster(id) {
        return (getBoosters()[id] || 0) > 0;
    }

    function addBooster(id, count = 1) {
        const delta = parseInt(count, 10) || 1;
        const b = getBoosters();
        b[id] = Math.max(0, (b[id] || 0) + delta);
        try { localStorage.setItem(_boostersKey(), JSON.stringify(b)); } catch { }
        _recordBoosterHistory('acquired', id, delta);
        if (_useApi() && isLoggedIn()) {
            apiRequest('POST', '/inventory/booster', { item_id: id, delta, quantite: b[id] }).catch(() => { });
        }
        return b[id];
    }

    function useBooster(id) {
        const b = getBoosters();
        if ((b[id] || 0) > 0) {
            b[id] -= 1;
            try { localStorage.setItem(_boostersKey(), JSON.stringify(b)); } catch { }
            _recordBoosterHistory('used', id, 1);
            if (_useApi() && isLoggedIn()) {
                apiRequest('POST', '/inventory/booster', { item_id: id, delta: -1, quantite: b[id] }).catch(() => { });
            }
            return true;
        }
        return false;
    }

    /* -----------------------------------------------------------------------
       SYSTÈME DE STREAK & COMBOS (Multiplicateurs de Score & XP)
    ----------------------------------------------------------------------- */
    function _streakKey() {
        return 'eduquest_streak_' + _userScope();
    }

    function getStreakData() {
        try {
            const raw = localStorage.getItem(_streakKey());
            if (raw) return JSON.parse(raw);
        } catch { }
        return { count: 0, best: 0, combo: 0, maxCombo: 0, lastPlayedDate: null };
    }

    function _saveStreakData(data) {
        try { localStorage.setItem(_streakKey(), JSON.stringify(data)); } catch { }
        if (_useApi() && isLoggedIn()) {
            apiRequest('POST', '/player/streak', data).catch(() => { });
        }
    }

    function getStreak() {
        return getStreakData().count || 0;
    }

    function getCombo() {
        return getStreakData().combo || 0;
    }

    function getMultiplier(comboVal) {
        const c = typeof comboVal === 'number' ? comboVal : getCombo();
        if (c <= 1) return 1.0;
        if (c === 2) return 1.2;
        if (c === 3) return 1.4;
        if (c === 4) return 1.6;
        if (c < 10) return 2.0;
        return 2.5;
    }

    function recordCorrectAnswer() {
        const s = getStreakData();
        s.combo = (s.combo || 0) + 1;
        if (s.combo > (s.maxCombo || 0)) s.maxCombo = s.combo;
        _saveStreakData(s);
        return {
            combo: s.combo,
            multiplier: getMultiplier(s.combo),
            maxCombo: s.maxCombo
        };
    }

    function recordWrongAnswer(protectedByShield = false) {
        const s = getStreakData();
        if (protectedByShield) {
            return {
                combo: s.combo || 1,
                streak: s.count || 0,
                multiplier: getMultiplier(s.combo || 1),
                shieldSaved: true
            };
        }
        s.combo = 0;
        s.count = 0;
        _saveStreakData(s);
        return {
            combo: 0,
            streak: 0,
            multiplier: 1.0,
            shieldSaved: false
        };
    }

    function recordLevelVictory() {
        const s = getStreakData();
        s.count = (s.count || 0) + 1;
        if (s.count > (s.best || 0)) s.best = s.count;
        s.lastPlayedDate = new Date().toISOString().slice(0, 10);
        _saveStreakData(s);
        return {
            streak: s.count,
            best: s.best,
            combo: s.combo || 0,
            maxCombo: s.maxCombo || 0,
            multiplier: getMultiplier(s.combo || 0)
        };
    }

    function resetStreak() {
        const s = getStreakData();
        s.count = 0;
        s.combo = 0;
        _saveStreakData(s);
        return s;
    }

    /* -----------------------------------------------------------------------
       COMPTES LOCAUX & HASH SÉCURISÉ SALÉ
    ----------------------------------------------------------------------- */
    function _getLocalUsers() {
        try { return JSON.parse(localStorage.getItem('eduquest_local_users') || '[]'); } catch { return []; }
    }

    function _setLocalUsers(users) {
        try { localStorage.setItem('eduquest_local_users', JSON.stringify(users)); } catch { }
    }

    async function _secureHash(str, salt = '') {
        const payload = salt ? (String(salt).trim().toLowerCase() + ':' + String(str || '')) : String(str || '');
        if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
            try {
                const encoded = new TextEncoder().encode(payload);
                const buf = await crypto.subtle.digest('SHA-256', encoded);
                const hex = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
                return 'sh_' + hex;
            } catch { }
        }
        let h1 = 0x811c9dc5, h2 = 0x6c62272e;
        for (let i = 0; i < payload.length; i++) {
            const ch = payload.charCodeAt(i);
            h1 = Math.imul(h1 ^ ch, 0x01000193);
            h2 = Math.imul(h2 ^ (ch + i), 0x5bd1e995);
        }
        return 'sh_fb_' + (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
    }

    function _legacyHash(str) {
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            hash = ((hash << 5) - hash) + str.charCodeAt(i);
            hash |= 0;
        }
        return 'lh_' + Math.abs(hash).toString(16);
    }

    /* -----------------------------------------------------------------------
       MEMBRES — Gestion des comptes (Mode Local ET Mode API PHP/SQL)
    ----------------------------------------------------------------------- */
    function _normalizeRole(role) {
        return role === 'admin' ? 'admin' : 'eleve';
    }

    function _countAdmins(users) {
        return users.filter(u => (u.role || 'eleve') === 'admin').length;
    }

    function _readLocalMemberStats(email) {
        const scope = 'u_' + String(email || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
        let xp = 0, coins = 30, streak = 0, stars = 0;
        try {
            const opts = JSON.parse(localStorage.getItem('eduquest_opts_' + scope) || '{}');
            xp = parseInt(opts.dash_xp || '0', 10) || 0;
            coins = parseInt(opts.dash_coins !== undefined ? opts.dash_coins : '30', 10) || 0;
            const st = JSON.parse(localStorage.getItem('eduquest_streak_' + scope) || '{}');
            streak = parseInt(st.count || '0', 10) || 0;
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && k.startsWith('eduquest_prog_' + scope + '_')) {
                    const p = JSON.parse(localStorage.getItem(k) || '{}');
                    if (p && p.levels) {
                        Object.values(p.levels).forEach(lv => { stars += (parseInt(lv.stars, 10) || 0); });
                    }
                }
            }
        } catch { }
        return { xp, coins, streak, stars };
    }

    async function listLocalMembers() {
        if (_useApi()) {
            const res = await apiRequest('GET', '/admin/members');
            if (res.ok && res.data && Array.isArray(res.data.data)) {
                return { ok: true, data: res.data.data };
            }
            return { ok: false, error: res.error || 'Impossible de récupérer les membres SQL.' };
        }
        const data = _getLocalUsers().map(u => {
            const stats = _readLocalMemberStats(u.email);
            return {
                email: u.email,
                username: u.username,
                role: u.role || 'eleve',
                created: u.created || null,
                xp: stats.xp,
                coins: stats.coins,
                streak: stats.streak,
                stars: stats.stars,
            };
        });
        return { ok: true, data };
    }

    async function createLocalMember(email, username, password, role = 'eleve') {
        const mail = String(email || '').trim().toLowerCase();
        const pseudo = String(username || '').trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return { ok: false, error: 'Adresse e-mail invalide.' };
        if (!pseudo) return { ok: false, error: 'Le pseudo ne peut pas être vide.' };
        if (String(password || '').length < 6) return { ok: false, error: 'Mot de passe trop court (6 caractères minimum).' };

        if (_useApi()) {
            const res = await apiRequest('POST', '/admin/members', {
                email: mail,
                username: pseudo,
                password,
                role: _normalizeRole(role),
            });
            return res.ok ? { ok: true, data: res.data.data } : { ok: false, error: res.error };
        }

        const users = _getLocalUsers();
        if (users.some(u => u.email.toLowerCase() === mail)) return { ok: false, error: 'Cet e-mail est déjà utilisé.' };
        users.push({
            email: mail,
            username: pseudo,
            password: await _secureHash(password, mail),
            role: _normalizeRole(role),
            created: new Date().toISOString()
        });
        _setLocalUsers(users);
        return { ok: true, data: { email: mail, username: pseudo, role: _normalizeRole(role) } };
    }

    async function updateLocalMember(email, patch = {}) {
        if (_useApi()) {
            const res = await apiRequest('PUT', '/admin/members', { email, patch });
            return res.ok ? { ok: true, data: res.data.data } : { ok: false, error: res.error };
        }
        const users = _getLocalUsers();
        const idx = users.findIndex(u => u.email === email);
        if (idx === -1) return { ok: false, error: 'Compte introuvable.' };
        const user = users[idx];
        if (patch.username !== undefined) {
            const pseudo = String(patch.username).trim();
            if (!pseudo) return { ok: false, error: 'Le pseudo ne peut pas être vide.' };
            user.username = pseudo;
        }
        if (patch.password !== undefined) {
            const pw = String(patch.password || '');
            if (pw && pw.length < 6) return { ok: false, error: 'Mot de passe trop court (6 caractères minimum).' };
            if (pw) user.password = await _secureHash(pw, user.email);
        }
        if (patch.role !== undefined) {
            const newRole = _normalizeRole(patch.role);
            const wasAdmin = (user.role || 'eleve') === 'admin';
            if (wasAdmin && newRole !== 'admin' && _countAdmins(users) <= 1) {
                return { ok: false, error: 'Impossible de rétrograder le dernier administrateur.' };
            }
            user.role = newRole;
        }
        _setLocalUsers(users);
        return { ok: true, data: { email: user.email, username: user.username, role: user.role || 'eleve' } };
    }

    async function deleteLocalMember(email) {
        if (_useApi()) {
            const res = await apiRequest('DELETE', '/admin/members', { email });
            if (res.ok) {
                const session = _getSession();
                if (session && session.email === email) _setSession(null);
            }
            return res.ok ? { ok: true } : { ok: false, error: res.error };
        }
        const users = _getLocalUsers();
        const idx = users.findIndex(u => u.email === email);
        if (idx === -1) return { ok: false, error: 'Compte introuvable.' };
        if ((users[idx].role || 'eleve') === 'admin' && _countAdmins(users) <= 1) {
            return { ok: false, error: 'Impossible de supprimer le dernier administrateur.' };
        }
        users.splice(idx, 1);
        _setLocalUsers(users);
        const session = _getSession();
        if (session && session.email === email) _setSession(null);
        return { ok: true };
    }

    async function updateProfile(patch = {}) {
        const session = _getSession();
        if (!session) return { ok: false, error: 'Aucune session active.' };

        if (_useApi()) {
            const res = await apiRequest('PUT', '/auth/profile', patch);
            if (res.ok && res.data) {
                _setSession({ ...session, username: res.data.username || session.username });
                return {
                    ok: true,
                    data: {
                        username: res.data.username || session.username,
                        email: session.email,
                        role: session.role || 'eleve'
                    }
                };
            }
            return { ok: false, error: res.error || 'Mise à jour impossible.' };
        }

        const users = _getLocalUsers();
        const idx = users.findIndex(u => u.email === session.email);
        if (idx === -1) return { ok: false, error: 'Compte introuvable.' };
        const user = users[idx];
        if (patch.username !== undefined) {
            const pseudo = String(patch.username).trim();
            if (!pseudo) return { ok: false, error: 'Le pseudo ne peut pas être vide.' };
            user.username = pseudo;
        }
        if (patch.password !== undefined) {
            const pw = String(patch.password || '');
            if (pw && pw.length < 6) return { ok: false, error: 'Mot de passe trop court (6 caractères minimum).' };
            if (pw) user.password = await _secureHash(pw, user.email);
        }
        _setLocalUsers(users);
        _setSession({ ...session, username: user.username });
        return { ok: true, data: { username: user.username, email: user.email, role: user.role || 'eleve' } };
    }

    /* -----------------------------------------------------------------------
       ÉTAT AUDIO
    ----------------------------------------------------------------------- */
    function getMusicState() {
        return {
            track: parseInt(localStorage.getItem(KEYS.TRACK) || '0', 10),
            time: parseFloat(localStorage.getItem(KEYS.MUSIC_TIME) || '0'),
        };
    }

    function setMusicState(track, time) {
        try {
            localStorage.setItem(KEYS.TRACK, track);
            localStorage.setItem(KEYS.MUSIC_TIME, time);
        } catch { }
    }

    /* -----------------------------------------------------------------------
       QUÊTES JOURNALIÈRES
    ----------------------------------------------------------------------- */
    function _questsKey() {
        return 'eduquest_quests_' + _userScope();
    }

    function getDailyQuests() {
        try {
            const key = _questsKey();
            let raw = localStorage.getItem(key);
            if (!raw && _userScope() === 'guest') {
                raw = localStorage.getItem(KEYS.QUESTS);
                if (raw) {
                    try { localStorage.setItem(key, raw); } catch { }
                }
            }
            return raw ? JSON.parse(raw) : null;
        } catch { return null; }
    }

    function saveDailyQuests(questsObj) {
        try {
            localStorage.setItem(_questsKey(), JSON.stringify(questsObj));
            if (_userScope() === 'guest') {
                localStorage.setItem(KEYS.QUESTS, JSON.stringify(questsObj));
            }
        } catch { }
        if (_useApi() && isLoggedIn()) {
            apiRequest('POST', '/quests/daily', { quests: questsObj }).catch(() => { });
        }
    }

    /* -----------------------------------------------------------------------
       CLASSEMENT TEMPS RÉEL (SQL v_classement_general + Repli Local)
    ----------------------------------------------------------------------- */
    const DEFAULT_RIVALS = [
        { pseudo: 'Léa_Astro', name: 'Léa_Astro', username: 'Léa_Astro', niveau_scolaire: '5eme', niveau_joueur: 9, xp: 850, coins: 210, total_etoiles: 42, stars: 42, meilleure_serie: 9, streak: 9, avatar: 'marie-curie' },
        { pseudo: 'Lucas_Code', name: 'Lucas_Code', username: 'Lucas_Code', niveau_scolaire: '4eme', niveau_joueur: 7, xp: 620, coins: 145, total_etoiles: 31, stars: 31, meilleure_serie: 6, streak: 6, avatar: 'einstein' },
        { pseudo: 'Yasmine_Philo', name: 'Yasmine_Philo', username: 'Yasmine_Philo', niveau_scolaire: 'terminale', niveau_joueur: 13, xp: 1240, coins: 380, total_etoiles: 64, stars: 64, meilleure_serie: 14, streak: 14, avatar: 'lovelace' },
        { pseudo: 'Hugo_Quête', name: 'Hugo_Quête', username: 'Hugo_Quête', niveau_scolaire: '6eme', niveau_joueur: 4, xp: 310, coins: 90, total_etoiles: 16, stars: 16, meilleure_serie: 4, streak: 4, avatar: 'hugo' }
    ];

    async function getLeaderboard(sortOrLimit = 'xp') {
        const me = getCurrentUser();
        if (_useApi()) {
            const res = await apiRequest('GET', '/leaderboard?sort=' + encodeURIComponent(String(sortOrLimit)));
            const rows = (res.ok && res.data && (res.data.leaderboard || res.data.players)) || null;
            if (Array.isArray(rows)) {
                const mapped = rows.map((p, idx) => ({
                    ...p,
                    rang: p.rang || (idx + 1),
                    pseudo: p.pseudo || p.username || p.name || 'Aventurier',
                    name: p.pseudo || p.username || p.name || 'Aventurier',
                    xp: Number(p.xp || 0),
                    niveau_joueur: Number(p.niveau_joueur || Math.floor(Number(p.xp || 0) / 100) + 1),
                    total_etoiles: Number(p.total_etoiles ?? p.stars ?? 0),
                    meilleure_serie: Number(p.meilleure_serie ?? p.streak ?? 0),
                    isCurrentUser: Boolean(me && (p.email === me.email || p.pseudo === me.username || p.username === me.username))
                }));
                return Object.assign(mapped, { ok: true, source: 'sql', driver: (res.data && res.data.driver) || 'sql', leaderboard: mapped, players: mapped });
            }
        }
        // Repli local : construit le classement à partir des comptes locaux + rivaux de démo
        const localUsers = _getLocalUsers().filter(u => (u.role || 'eleve') !== 'admin');
        const players = localUsers.map(u => {
            const st = _readLocalMemberStats(u.email);
            return {
                pseudo: u.username,
                name: u.username,
                username: u.username,
                email: u.email,
                niveau_scolaire: '6eme',
                niveau_joueur: Math.floor(st.xp / 100) + 1,
                xp: st.xp,
                coins: st.coins,
                streak: st.streak,
                meilleure_serie: st.streak,
                stars: st.stars,
                total_etoiles: st.stars,
                avatar: 'robot',
                isCurrentUser: Boolean(me && u.email === me.email)
            };
        });
        DEFAULT_RIVALS.forEach(r => {
            if (!players.some(p => p.pseudo.toLowerCase() === r.pseudo.toLowerCase())) {
                players.push({ ...r, isCurrentUser: false });
            }
        });
        players.sort((a, b) => (b.xp - a.xp) || (b.total_etoiles - a.total_etoiles));
        players.forEach((p, idx) => { p.rang = idx + 1; });
        return Object.assign(players, { ok: true, source: 'local', leaderboard: players, players });
    }

    /* -----------------------------------------------------------------------
       GRIMOIRE DES ERREURS — Répétition Espacée Leitner (SRS)
    ----------------------------------------------------------------------- */
    function _grimoireKey() {
        return 'eduquest_grimoire_' + _userScope();
    }

    function getLocalGrimoire(includeMastered = false) {
        try {
            const raw = JSON.parse(localStorage.getItem(_grimoireKey()) || '[]');
            return includeMastered ? raw : raw.filter(item => !item.mastered);
        } catch { return []; }
    }

    async function getGrimoire(includeMastered = false) {
        if (_useApi() && isLoggedIn()) {
            const res = await apiRequest('GET', '/grimoire');
            if (res.ok && res.data && Array.isArray(res.data.items)) {
                return res.data.items;
            }
        }
        return getLocalGrimoire(includeMastered);
    }

    function recordGrimoireError(matiere, niveau, lessonOrIdx, maybeLesson) {
        const lesson = (maybeLesson && typeof maybeLesson === 'object') ? maybeLesson : lessonOrIdx;
        if (!lesson || !lesson.q) return null;
        const mat = _normalizeSubjectSlug(matiere || 'maths');
        const niv = String(niveau || '6eme').toLowerCase().trim();
        const qText = String(lesson.q).trim();
        const hash = mat + '_' + niv + '_' + qText.slice(0, 40).replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
        const today = new Date().toISOString().slice(0, 10);

        const list = getLocalGrimoire(true);
        const existingIdx = list.findIndex(item => item.hash === hash || item.id === hash);
        let card;
        if (existingIdx !== -1) {
            card = list[existingIdx];
            card.id = hash;
            card.hash = hash;
            card.box = 1;
            card.boite = 1;
            card.errors = (card.errors || card.nb_erreurs || 1) + 1;
            card.nb_erreurs = card.errors;
            card.nextReview = today;
            card.mastered = false;
            card.lesson = lesson;
        } else {
            card = {
                id: hash,
                hash,
                matiere: mat,
                niveau: niv,
                niveau_scolaire: niv,
                lesson,
                box: 1,
                boite: 1,
                errors: 1,
                nb_erreurs: 1,
                nextReview: today,
                mastered: false,
            };
            list.unshift(card);
        }
        try { localStorage.setItem(_grimoireKey(), JSON.stringify(list.slice(0, 60))); } catch { }

        if (_useApi() && isLoggedIn()) {
            apiRequest('POST', '/grimoire', { matiere: mat, niveau: niv, lesson }).catch(() => { });
        }
        return card;
    }

    function reviewGrimoireItem(hashOrId, isCorrect) {
        const list = getLocalGrimoire(true);
        const idx = list.findIndex(item => String(item.hash) === String(hashOrId) || String(item.id) === String(hashOrId));
        if (idx === -1) return null;
        const item = list[idx];
        const now = new Date();
        if (isCorrect) {
            item.box = (item.box || item.boite || 1) + 1;
            item.boite = item.box;
            if (item.box > 3) {
                item.mastered = true;
            }
            const addDays = item.box === 2 ? 3 : 7;
            now.setDate(now.getDate() + addDays);
        } else {
            item.box = 1;
            item.boite = 1;
            item.errors = (item.errors || item.nb_erreurs || 1) + 1;
            item.nb_erreurs = item.errors;
            now.setDate(now.getDate() + 1);
        }
        item.nextReview = now.toISOString().slice(0, 10);
        try { localStorage.setItem(_grimoireKey(), JSON.stringify(list)); } catch { }

        if (_useApi() && isLoggedIn()) {
            apiRequest('PUT', '/grimoire/review', { id: hashOrId, hash: hashOrId, correct: Boolean(isCorrect) }).catch(() => { });
        }
        return item;
    }

    /* -----------------------------------------------------------------------
       DEVOIRS SUR MESURE (Enseignants & Élèves — Local + SQL)
    ----------------------------------------------------------------------- */
    const DEFAULT_DEVOIRS = [
        { code: 'MATHS-6E', titre: 'Défi Calcul Mental 6e', matiere: 'maths', matiere_id: 'maths', niveau: '6eme', niveau_scolaire: '6eme', niveau_debut: 1, niveau_fin: 5 },
        { code: 'FR-5E', titre: 'Conjugaison & Récit 5e', matiere: 'francais', matiere_id: 'francais', niveau: '5eme', niveau_scolaire: '5eme', niveau_debut: 1, niveau_fin: 5 },
        { code: 'HIST-3E', titre: 'Révisions Brevet Histoire', matiere: 'histoire', matiere_id: 'histoire', niveau: '3eme', niveau_scolaire: '3eme', niveau_debut: 1, niveau_fin: 5 }
    ];

    function getLocalDevoirs() {
        try {
            const stored = JSON.parse(localStorage.getItem(KEYS.DEVOIRS) || '[]');
            if (!Array.isArray(stored) || stored.length === 0) return DEFAULT_DEVOIRS.slice();
            return stored;
        } catch { return DEFAULT_DEVOIRS.slice(); }
    }

    async function createDevoir(devoirObj) {
        const rawMat = devoirObj.matiere || devoirObj.matiere_id || 'maths';
        const mat = _normalizeSubjectSlug(rawMat);
        const niv = String(devoirObj.niveau || devoirObj.niveau_scolaire || '6eme').toLowerCase();
        const rand = Math.random().toString(36).substring(2, 6).toUpperCase();
        const code = String(devoirObj.code || (mat.slice(0, 4) + '-' + niv.slice(0, 2) + '-' + rand)).trim().toUpperCase();
        const entry = {
            code,
            titre: devoirObj.titre || devoirObj.title || ('Devoir ' + mat.toUpperCase()),
            matiere: mat,
            matiere_id: mat,
            niveau: niv,
            niveau_scolaire: niv,
            niveau_debut: parseInt(devoirObj.niveau_debut || 1, 10) || 1,
            niveau_fin: parseInt(devoirObj.niveau_fin || 5, 10) || 5,
            questions: Array.isArray(devoirObj.questions) ? devoirObj.questions : [],
            date_limite: devoirObj.date_limite || null,
            created: new Date().toISOString().slice(0, 10),
        };
        const list = getLocalDevoirs().filter(d => String(d.code).toUpperCase() !== code);
        list.unshift(entry);
        try { localStorage.setItem(KEYS.DEVOIRS, JSON.stringify(list)); } catch { }

        if (_useApi() && isLoggedIn()) {
            const res = await apiRequest('POST', '/admin/devoirs', entry);
            if (res.ok && res.data && res.data.code) {
                entry.code = res.data.code;
            }
        }
        return { ok: true, devoir: entry };
    }

    async function getDevoirByCode(code) {
        const clean = String(code || '').trim().toUpperCase();
        if (_useApi()) {
            const res = await apiRequest('GET', '/devoirs/' + encodeURIComponent(clean));
            if (res.ok && res.data) {
                const d = res.data.devoir || res.data;
                return { ok: true, devoir: { ...d, matiere: d.matiere || d.matiere_id, matiere_id: d.matiere_id || d.matiere } };
            }
        }
        const local = getLocalDevoirs().find(d => String(d.code).toUpperCase() === clean);
        if (local) return { ok: true, devoir: local };
        return { ok: false, error: 'Aucun devoir trouvé pour le code ' + clean };
    }

    async function submitDevoirResult(code, score = 100, stars = 3) {
        const clean = String(code || '').trim().toUpperCase();
        if (_useApi() && isLoggedIn()) {
            await apiRequest('POST', '/devoirs/' + encodeURIComponent(clean) + '/submit', { score, etoiles: stars }).catch(() => { });
        }
        return { ok: true, code: clean, score, stars };
    }

    /* -----------------------------------------------------------------------
       EXPORT PUBLIC
    ----------------------------------------------------------------------- */
    return {
        // --- Options du jeu ---
        getOption,
        saveOption,
        getOptionAsync,
        saveOptionAsync,
        syncOptionsFromServer,
        syncLocalToServer,

        // --- Progression par matière ---
        loadProgress,
        saveProgress,
        getProgressSync,

        // --- Niveau scolaire ---
        getNiveau,
        setNiveau,

        // --- Authentification & Sécurité ---
        login,
        register,
        logout,
        getCurrentUser,
        isLoggedIn,
        isAdmin,

        // --- Musique ---
        getMusicState,
        setMusicState,

        // --- Badges (succès) ---
        getBadges,
        unlockBadge,
        lockBadge,
        resetBadges,
        setBadges,

        // --- Potions et Boosters consommables ---
        getBoosters,
        getBoostersHistory,
        hasBooster,
        addBooster,
        useBooster,

        // --- Système de Streak & Combos ---
        getStreakData,
        getStreak,
        getCombo,
        getMultiplier,
        recordCorrectAnswer,
        recordWrongAnswer,
        recordLevelVictory,
        resetStreak,

        // --- Quêtes journalières ---
        getDailyQuests,
        saveDailyQuests,

        // --- Classement, Grimoire SRS & Devoirs ---
        getLeaderboard,
        getGrimoire,
        getLocalGrimoire,
        recordGrimoireError,
        reviewGrimoireItem,
        getLocalDevoirs,
        createDevoir,
        getDevoirByCode,
        submitDevoirResult,

        // --- Membres / comptes (Local + API SQL) ---
        listLocalMembers,
        createLocalMember,
        updateLocalMember,
        deleteLocalMember,
        updateProfile,

        // --- Configuration API SQL dynamique ---
        apiRequest,
        getApiUrl,
        setApiUrl,
        checkServerHealth,
        get useApi() { return _useApi(); },
        get apiUrl() { return getApiUrl(); },
    };

})();

if (typeof window !== 'undefined') window.DB = DB;
if (typeof globalThis !== 'undefined') globalThis.DB = DB;
if (typeof module !== 'undefined' && module.exports) module.exports = DB;
