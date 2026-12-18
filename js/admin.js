/* =============================================================================
   ADMIN.JS — EDUQUEST v3.3.0
   Interface du panneau d'administration (admin.php).

   PRINCIPE :
   - Accès PROTÉGÉ : le panneau exige un compte avec le rôle « admin ».
   - Onglets (pilotage intégral) :
       • Niveaux & Filières → 9 niveaux (6e → BTS 2) et 19 filières cohérentes par niveau (AdminStore)
       • Matières & leçons  → 47 matières + personnalisées, 6 types de questions
       • Boutique & Succès  → 98 articles, 79 succès filtrés par filière, 9 quêtes
       • Membres            → comptes locaux (db.js, rôle élève/admin, XP/pièces/filière)
       • Réglages, IA & Crédits → feature flags, Multi-IA, export/import, reset
   - Toutes les saisies utilisateur sont échappées (esc) avant insertion HTML.
   - Les actions mutent l'état puis re-rendent la vue : aucun framework.

   SÉCURITÉ :
   L'accès est protégé par rôle 'admin' (db.js). Si aucun admin n'existe,
   un formulaire de création est présenté. Si un admin existe mais que la
   session courante n'est pas admin, seul le formulaire de connexion est autorisé
   et toutes les actions privilégiées sont bloquées tant que l'admin n'est pas connecté.
   ============================================================================= */

(function () {

    'use strict';

    const esc = (typeof AdminStore !== 'undefined') ? AdminStore.esc
        : (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const safeHex = (c, fb = '#c8a84b') => {
        const s = typeof c === 'string' ? c.trim() : '';
        return /^#[0-9a-f]{6}$/i.test(s) ? s : fb;
    };

    const isSafeImgUrl = (raw) => {
        const s = typeof raw === 'string' ? raw.trim() : '';
        if (!s) return false;
        if (/^(javascript|vbscript|file|blob|filesystem):/i.test(s) || s.startsWith('//')) return false;
        if (/^data:/i.test(s)) {
            return /^data:image\/(png|webp|jpeg|jpg|gif);base64,[a-z0-9+/=\s]+$/i.test(s);
        }
        if (s.startsWith('Image/') || s.startsWith('/Image/')) {
            return !s.includes('..');
        }
        return s.startsWith('https://') || s.startsWith('http://')
            || /^[a-z0-9_-]+\.(png|webp|svg|jpg|jpeg)$/i.test(s)
            || /^media\.php\?id=[1-9]\d*$/i.test(s); // image stockée en base (api/upload.php)
    };

    const ico = (name, size = 16, tone = '') => (window.EduIcons ? window.EduIcons.svg(name, { size, tone }) : '');
    const emoIco = (emoji, size = 18, tone = '') => (window.EduIcons ? window.EduIcons.fromEmoji(emoji, { size, tone }) : esc(emoji || ''));

    const LESSON_LABELS = {
        qcm: 'QCM',
        vrai_faux: 'Vrai / Faux',
        reponse_courte: 'Réponse courte',
        texte_a_trous: 'Texte à trous',
        texte_a_choix: 'Texte à choix',
        drag_and_drop: 'Association',
    };
    const LESSON_ORDER = ['qcm', 'vrai_faux', 'reponse_courte', 'texte_a_trous', 'texte_a_choix', 'drag_and_drop'];

    const OFFICIAL_ISLANDS = [
        { value: 'Image/ile/maths.svg', label: 'Île des Mathématiques' },
        { value: 'Image/ile/francais.svg', label: 'Île du Français' },
        { value: 'Image/ile/histoire.svg', label: 'Île de l\'Histoire' },
        { value: 'Image/ile/geo.svg', label: 'Île de la Géographie' },
        { value: 'Image/ile/svt.svg', label: 'Île des SVT' },
        { value: 'Image/ile/anglais.svg', label: 'Île d\'Anglais' },
        { value: 'Image/ile/allemand.svg', label: 'Île d\'Allemand (LV1 / LV2 / BTS)' },
        { value: 'Image/ile/physique.svg', label: 'Île de Physique' },
        { value: 'Image/ile/chimie.svg', label: 'Île de Chimie' },
        { value: 'Image/ile/technologie.svg', label: 'Île de Technologie' },
        { value: 'Image/ile/philo.svg', label: 'Île de Philosophie' },
        { value: 'Image/ile/emc.svg', label: 'Île d\'EMC' },
        { value: 'Image/ile/nsi.svg', label: 'Île de NSI & Numérique' },
        { value: 'Image/ile/ses.svg', label: 'Île de SES (Économie)' },
        { value: 'Image/ile/espagnol.svg', label: 'Île d\'Espagnol (LV2)' },
        { value: 'Image/ile/arts.svg', label: 'Île d\'Histoire des Arts' },
        { value: 'Image/ile/hggsp.svg', label: 'Île de HGGSP (Géopolitique)' },
        { value: 'Image/ile/si.svg', label: 'Île des Sciences de l\'Ingénieur' },
        { value: 'Image/ile/msgn.svg', label: 'Île de Management & Gestion (MSGN)' },
        { value: 'Image/ile/droit_eco.svg', label: 'Île de Droit & Économie' },
        { value: 'Image/ile/mercatique.svg', label: 'Île de Mercatique & Gestion-Finance' },
        { value: 'Image/ile/i2d.svg', label: 'Île d\'Innovation & Dév. Durable (I2D)' },
        { value: 'Image/ile/sin.svg', label: 'Île de Systèmes d\'Info & Énergie (SIN)' },
        { value: 'Image/ile/cybersecurite.svg', label: 'Île de Cybersécurité (CIEL)' },
        { value: 'Image/ile/reseaux.svg', label: 'Île de Réseaux & Systèmes (CIEL)' },
        { value: 'Image/ile/electronique.svg', label: 'Île d\'Électronique & Embarqué (CIEL)' },
        { value: 'Image/ile/stss.svg', label: 'Île de Sciences Sanitaires & Sociales (STSS)' },
        { value: 'Image/ile/biotech.svg', label: 'Île de Biotechnologies & Labo (STL / ASSP)' },
        { value: 'Image/ile/design.svg', label: 'Île de Design & Arts Appliqués (STD2A)' },
        { value: 'Image/ile/hotellerie.svg', label: 'Île d\'Hôtellerie & Restauration (STHR)' },
        { value: 'Image/ile/agronomie.svg', label: 'Île d\'Agronomie & Vivant (STAV)' },
        { value: 'Image/ile/spectacle.svg', label: 'Île des Arts de la Scène & Culture (S2TMD)' },
        { value: 'Image/ile/hlp.svg', label: 'Île d\'Humanités & Littérature (HLP)' },
        { value: 'Image/ile/dev_bdd.svg', label: 'Île de Développement & BDD (BTS SIO)' },
        { value: 'Image/ile/commerce.svg', label: 'Île de Relation Client & Commerce (BTS MCO)' },
        { value: 'Image/ile/comptabilite.svg', label: 'Île de Comptabilité & Finance (BTS CG)' },
        { value: 'Image/ile/electrotech.svg', label: 'Île d\'Électrotechnique & Énergie (MELEC)' },
        { value: 'Image/ile/biopathologie.svg', label: 'Île de Biologie & Physiopathologie (ST2S / ASSP / STL)' },
        { value: 'Image/ile/spcl.svg', label: 'Île de Sciences & Chimie de Labo (SPCL / STL)' },
        { value: 'Image/ile/rh_comm.svg', label: 'Île de RH & Communication (STMG / MCO / CG)' },
        { value: 'Image/ile/architecture_habitat.svg', label: 'Île d\'Architecture & Habitat Durable (STI2D / STD2A / MELEC)' },
        { value: 'Image/ile/llce.svg', label: 'Île de Langues & Cultures Étrangères (LLCE)' },
        { value: 'Image/ile/pse.svg', label: 'Île de Prévention, Santé & Environnement (PSE)' },
        { value: 'Image/ile/snt.svg', label: 'Île des Sciences numériques & technologie (SNT, 2nde)' },
        { value: 'Image/ile/ens_sci.svg', label: 'Île de l\'Enseignement scientifique (1re / Tle générale)' },
        { value: 'Image/ile/eps.svg', label: 'Île de l\'EPS (Éducation physique & sportive)' },
        { value: 'Image/ile/lca.svg', label: 'Île des Langues & cultures de l\'Antiquité (Latin & Grec)' },
    ];

    function renderSubjectIcon(icon, altText = '', extraClass = '') {
        const raw = typeof icon === 'string' ? icon.trim() : '';
        if (isSafeImgUrl(raw)) {
            let src = raw;
            if (!src.startsWith('http://') && !src.startsWith('https://') && !src.startsWith('data:') && !src.startsWith('/') && !src.startsWith('Image/') && !/^media\.php\?/i.test(src)) {
                src = 'Image/ile/' + src;
            }
            return `<img src="${esc(src)}" alt="${esc(altText)}" class="adm-subj-img ${esc(extraClass)}" loading="lazy" decoding="async" data-on-error="EQ.imgFallback(this)">`;
        }
        return `<span class="adm-subj-emoji ${esc(extraClass)}">${emoIco(raw || 'book', 22, 'gold')}</span>`;
    }

    /* ============================== ÉTAT ============================== */

    const S = {
        authed: false,                 // false par défaut : vérifié au démarrage
        hasAnyAdmin: false,            // true dès qu'au moins un compte admin existe (bloque setupFirst)
        gate: 'login',                 // 'login' | 'setup' — formulaire affiché
        tab: 'home',                   // home | levels | subjects | members | settings | ...
        navSearch: '',                 // filtre rapide dans la barre latérale
        navOpen: false,                // tiroir menu ouvert sur tablette / mobile
        subjectId: null,               // matière ouverte (onglet matières)
        subjectList: [],               // liste éditable en cache
        editingLesson: null,           // null = fermé, -1 = nouvelle leçon, >= 0 = index
        lessonDraft: null,             // leçon en cours d'édition
        levelsDraft: null,             // niveaux en cours d'édition
        filieresDraft: null,           // filières en cours d'édition
        questsDraft: null,             // pool de quêtes quotidiennes en cours d'édition
        subjectSearch: '',             // filtre de recherche dans la liste des matières
        badgeFiliereFilter: 'all',     // filtre de filière dans l'onglet Succès
        members: [],                   // cache des comptes locaux
        modeApi: false,
        studyGrade: '6eme',            // niveau d'étude sélectionné pour prévisualiser/tester
        questionVariant: 0,            // graine / index de variante aléatoire
        subjectSubTab: 'manual',       // 'manual' | 'procedural'
        testModalQuestion: null,       // question en cours de test interactif
        testModalAnswer: null,         // réponse saisie par l'administrateur
        testModalResult: null,         // résultat de correction { isCorrect, exp, correctStr }
        memberDataModal: null,         // modale d'édition progression & suivi d'un compte (hors données personnelles)
        siteGate: (typeof window !== 'undefined' && window.EDUQUEST_SERVER && window.EDUQUEST_SERVER.gate)
            ? Object.assign({}, window.EDUQUEST_SERVER.gate)
            : null,                    // état du portail d'accès privé (mode tests)
        siteGateBusy: false,           // verrou anti-double-clic sur les appels api/gate.php
    };

    const app = document.getElementById('admApp');

    /* ============================== UTILITAIRES ============================== */

    function toast(msg, kind) {
        const el = document.getElementById('admToast');
        if (!el) return;
        el.textContent = msg;
        el.className = 'adm-toast show' + (kind === 'err' ? ' err' : kind === 'ok' ? ' ok' : '');
        clearTimeout(toast._t);
        toast._t = setTimeout(() => { el.className = 'adm-toast'; }, 3200);
    }

    /**
     * En mode serveur PHP/MySQL, pousse immédiatement `eduquest_admin_data` en base
     * au lieu d'attendre le debounce de 700 ms et signale explicitement tout refus serveur.
     */
    async function flushAdminToServer() {
        if (typeof DB === 'undefined' || !DB.serverMode || !window.EduSync || typeof window.EduSync.flush !== 'function') {
            return true;
        }
        const syncRes = await window.EduSync.flush();
        if (!syncRes || !syncRes.ok) {
            const msg = syncRes && (syncRes.status === 401 || syncRes.status === 403 || syncRes.status === 419)
                ? 'Session administrateur expirée ou PIN requis : reconnectez-vous pour enregistrer sur le serveur.'
                : (syncRes && syncRes.error
                    ? 'Sauvegarde serveur impossible : ' + syncRes.error
                    : 'Sauvegarde serveur impossible : vérifiez la connexion MySQL.');
            toast(msg, 'err');
            return false;
        }
        if (Array.isArray(syncRes.ignored) && syncRes.ignored.includes('eduquest_admin_data')) {
            toast('Le serveur a refusé la sauvegarde (vérifiez vos droits admin / code PIN).', 'err');
            return false;
        }
        return true;
    }

    function fmtDate(iso) {
        if (!iso) return '—';
        const d = new Date(iso);
        return isNaN(d) ? '—' : d.toLocaleDateString('fr-FR');
    }

    function typeLabel(t) { return LESSON_LABELS[t] || 'QCM'; }

    /** Réduit un texte long pour les listes. */
    function clip(s, n) {
        const str = String(s ?? '');
        return str.length > (n || 70) ? str.slice(0, (n || 70) - 1) + '…' : str;
    }

    /** Convertit des lignes « a, b » en tableau de réponses. */
    function linesToList(text) {
        return String(text || '')
            .split(/\r?\n/)
            .map(l => l.trim())
            .filter(Boolean);
    }

    /* ============================== RENDU GLOBAL ============================== */

    function render() {
        try {
            if (!S.authed) { renderGate(); return; }
            renderPanel();
        } catch (err) {
            // Affiche l'erreur à l'écran plutôt qu'une page blanche
            console.error('[AdminPanel] Erreur de rendu :', err);
            app.innerHTML = `<div class="adm-gate"><div class="adm-card">
                <h2>Erreur d'affichage</h2>
                <p class="adm-error">${esc(err && err.message ? err.message : String(err))}</p>
                <p class="adm-hint">Ouvrez la console (F12) pour plus de détails, puis rechargez la page.</p>
                <div style="text-align:center; margin-top:14px;"><button type="button" class="adm-btn" data-on-click="EQ.reload()">Recharger</button></div>
            </div></div>`;
        }
    }

    function renderApiNotice() {
        app.innerHTML = `
            <div class="adm-gate">
                <div class="adm-card">
                    <h2>Mode API SQL détecté</h2>
                    <p class="adm-gate-sub">Ce panneau gère la configuration locale (niveaux, matières, leçons) et les comptes « mode local ».</p>
                    <div class="adm-note warn">
                        <b>db.js</b> est configuré avec une API (<code>API_URL</code> décommentée) : les comptes et la
                        progression sont gérés par votre backend SQL. L'administration des membres s'effectue alors
                        côté serveur (routes <code>/auth</code>, <code>/users</code>…), pas ici.
                    </div>
                    <p class="adm-hint">Ce panneau est conçu pour le <b>mode local</b> (comptes et progression dans le
                    navigateur). Pour personnaliser niveaux, matières et contenus depuis l'interface avec un backend,
                    repassez temporairement en mode local (<code>API_URL = null</code> dans <code>db.js</code>),
                    exportez votre configuration, puis réactivez le mode API : les réglages seront conservés.</p>
                    <div style="margin-top:18px; text-align:center;">
                        <a class="adm-btn" href="index.php">← Retour au jeu</a>
                    </div>
                </div>
            </div>`;
    }

    /* ============================== CONNEXION / PREMIER ADMIN ============================== */

    let _lockoutInterval = null;
    function stopLockoutCountdown() {
        if (_lockoutInterval) { clearInterval(_lockoutInterval); _lockoutInterval = null; }
    }

    function applyHashTabIfValid() {
        const rawHash = (typeof window !== 'undefined' && window.location && window.location.hash)
            ? window.location.hash.replace(/^#/, '').trim().toLowerCase()
            : '';
        if (rawHash && TABS.some(t => t.id === rawHash)) {
            S.tab = rawHash;
        }
    }

    function isAdminAuthorized() {
        if (!S.authed) return false;
        if (isTeacherOnly()) return true;
        if (typeof DB !== 'undefined' && typeof DB.checkAdminPanelSession === 'function') {
            const check = DB.checkAdminPanelSession();
            if (!check.ok) {
                S.authed = false;
                S.gate = S.hasAnyAdmin ? 'login' : 'setup';
                return false;
            }
        }
        return true;
    }

    function renderGate(noticeMsg = '') {
        stopLockoutCountdown();
        const isSetup = S.gate === 'setup' && !S.hasAnyAdmin;
        const showSetupLink = !isSetup && !S.hasAnyAdmin;
        const showLoginLink = isSetup;
        const lockout = (typeof DB !== 'undefined' && typeof DB.getAdminLockoutStatus === 'function')
            ? DB.getAdminLockoutStatus()
            : { locked: false, remainingMs: 0, attempts: 0, maxAttempts: 5 };
        const secCfg = (typeof DB !== 'undefined' && typeof DB.getAdminSecurityConfig === 'function')
            ? DB.getAdminSecurityConfig()
            : { pinEnabled: false, inactivityMinutes: 15 };
        const remSec = Math.ceil((lockout.remainingMs || 0) / 1000);

        const curGameUser = (typeof DB !== 'undefined' && typeof DB.getCurrentUser === 'function')
            ? DB.getCurrentUser()
            : null;
        const prefillAdminEmail = (curGameUser && curGameUser.role === 'admin' && curGameUser.email)
            ? String(curGameUser.email)
            : '';

        app.innerHTML = `
            <div class="adm-gate">
                <div class="adm-card">
                    <h2>${ico('shield', 20, 'gold')} ${isSetup ? 'Initialiser le premier administrateur' : 'Déverrouiller le panneau d\'administration'}</h2>
                    <p class="adm-gate-sub">${isSetup
                ? 'Aucun compte administrateur n\'existe encore sur cet appareil. Créez un compte protégé par un mot de passe robuste.'
                : 'Seul le panneau d\'administration se verrouille après ' + secCfg.inactivityMinutes + ' min d\'inactivité (votre session sur le jeu reste connectée).'}</p>
                    ${(!isSetup && prefillAdminEmail) ? `<div class="adm-note" style="margin-bottom:12px;">✅ Session jeu active : <b>${esc(prefillAdminEmail)}</b> — saisissez votre mot de passe pour rouvrir le panneau admin.</div>` : ''}
                    ${noticeMsg ? `<div class="adm-note warn" style="margin-bottom:12px;">${esc(noticeMsg)}</div>` : ''}
                    ${lockout.locked ? `<div class="adm-note warn" id="admLockoutBanner" style="margin-bottom:12px; border-color:rgba(248,113,113,0.5);">🔒 Trop de tentatives échouées. Accès temporairement bloqué (<b id="admLockoutSec">${remSec}s</b>).</div>` : ''}

                    ${isSetup ? `
                        <form class="adm-form" method="post" action="admin.php" autocomplete="on" data-on-submit="event.preventDefault(); ADM.setupFirst();">
                            <div class="adm-field"><label for="admSetEmail">Adresse e-mail administrateur</label>
                                <input class="adm-input" id="admSetEmail" name="username" type="email" autocomplete="username" inputmode="email" autocapitalize="none" spellcheck="false" placeholder="admin@ecole.fr" required></div>
                            <div class="adm-field"><label for="admSetPseudo">Pseudo</label>
                                <input class="adm-input" id="admSetPseudo" name="nickname" type="text" autocomplete="nickname" placeholder="Administrateur" required></div>
                            <div class="adm-field"><label for="admSetPass">Mot de passe robuste (8 car. min., lettre + chiffre)</label>
                                <input class="adm-input" id="admSetPass" name="password" type="password" autocomplete="new-password" minlength="8" required></div>
                            <div class="adm-field"><label for="admSetPassConfirm">Confirmer le mot de passe</label>
                                <input class="adm-input" id="admSetPassConfirm" name="password_confirm" type="password" autocomplete="new-password" minlength="8" required></div>
                            <label class="adm-feature-toggle" style="margin:4px 0 6px;">
                                <input type="checkbox" id="admSetConfirmAuth" required>
                                Je confirme être administrateur ou enseignant autorisé
                            </label>
                            <div class="adm-error" id="admSetErr"></div>
                            <button type="submit" class="adm-btn">Créer et déverrouiller le panneau</button>
                        </form>
                    ` : `
                        <form class="adm-form" method="post" action="admin.php" autocomplete="on" data-on-submit="event.preventDefault(); ADM.login();">
                            <div class="adm-field"><label for="admLoginEmail">Adresse e-mail</label>
                                <input class="adm-input" id="admLoginEmail" name="username" type="email" autocomplete="username" inputmode="email" autocapitalize="none" spellcheck="false" value="${esc(prefillAdminEmail)}" placeholder="admin@ecole.fr" ${lockout.locked ? 'disabled' : ''} required></div>
                            <div class="adm-field"><label for="admLoginPass">Mot de passe</label>
                                <input class="adm-input" id="admLoginPass" name="password" type="password" autocomplete="current-password" ${lockout.locked ? 'disabled' : ''} required></div>
                            ${secCfg.pinEnabled ? `
                            <div class="adm-field"><label for="admLoginPin">🔐 Code PIN d'accès administrateur</label>
                                <input class="adm-input" id="admLoginPin" name="pin" type="password" autocomplete="one-time-code" placeholder="Code PIN requis" ${lockout.locked ? 'disabled' : ''} required></div>` : ''}
                            <div class="adm-field"><label for="admLoginTotp">📱 Code de double authentification <small>(seulement si vous l'avez activée)</small></label>
                                <input class="adm-input" id="admLoginTotp" name="totp" type="text" inputmode="numeric" pattern="[0-9 ]*" maxlength="7" autocomplete="one-time-code" placeholder="6 chiffres" ${lockout.locked ? 'disabled' : ''}></div>
                            <div class="adm-error" id="admLoginErr"></div>
                            <button type="submit" class="adm-btn" ${lockout.locked ? 'disabled' : ''}>Déverrouiller le panneau</button>
                        </form>
                    `}
                    ${(showSetupLink || showLoginLink) ? `
                    <div class="adm-gate-switch">
                        ${showSetupLink ? 'Aucun administrateur ? <a href="#" data-on-click="event.preventDefault(); ADM.switchGate();">Créer le premier compte admin</a>' : ''}
                        ${showLoginLink ? 'Un compte admin existe déjà ? <a href="#" data-on-click="event.preventDefault(); ADM.switchGate();">Se connecter</a>' : ''}
                    </div>` : ''}
                </div>
            </div>`;

        if (lockout.locked) {
            _lockoutInterval = setInterval(() => {
                const st = DB.getAdminLockoutStatus();
                const secEl = document.getElementById('admLockoutSec');
                if (!st.locked) {
                    stopLockoutCountdown();
                    renderGate();
                } else if (secEl) {
                    secEl.textContent = Math.ceil(st.remainingMs / 1000) + 's';
                }
            }, 1000);
        }
    }

    function setError(id, msg) {
        const el = document.getElementById(id);
        if (el) el.textContent = msg || '';
    }

    /* ============================== PANNEAU (coquille) ============================== */

    const TABS = [
        { id: 'home', group: 'overview', icon: 'home', label: 'Accueil', desc: 'Vue d\'ensemble, raccourcis rapides et indicateurs clés de la plateforme.', keywords: 'accueil dashboard resume raccourcis vue ensemble' },
        { id: 'subjects', group: 'pedagogie', icon: 'book', label: 'Matières & leçons', desc: 'Créez, modifiez ou masquez les matières, leurs classes/filières et leurs leçons manuelles.', keywords: 'matieres cours lecons chapitres specialites' },
        { id: 'questions_sql', group: 'pedagogie', icon: 'clipboard', label: 'Banque SQL & n8n', desc: 'Gérez la banque de questions MySQL, générez des lots via n8n, importez en CSV/JSON et traitez les signalements élèves.', keywords: 'questions quiz sql n8n ia csv json import export signalements moderation' },
        { id: 'levels', group: 'pedagogie', icon: 'gradCap', label: 'Niveaux', desc: 'Organisez les niveaux scolaires (6e à BTS 2), leur ordre d\'affichage et leur cycle.', keywords: 'niveaux classes scolaires 6e terminale bts' },
        { id: 'filieres', group: 'pedagogie', icon: 'compass', label: 'Filières', desc: 'Configurez les 19 filières du lycée et du BTS et leurs niveaux compatibles.', keywords: 'filieres voies specialites ciel stmg sti2d sio' },
        { id: 'analytics', group: 'eleves', icon: 'chart', label: 'Suivi & Stats', desc: 'Suivez la réussite par matière, repérez les élèves à accompagner ou inactifs et exportez les résultats en CSV.', keywords: 'stats statistiques suivi pedagogique resultats csv difficulte' },
        { id: 'classes', group: 'eleves', icon: 'school', label: 'Classes & Profs', desc: 'Administrez toutes les classes, réaffectez les professeurs, gérez les élèves, missions et annonces ou ouvrez l\'Interface Prof.', keywords: 'classes groupes code invitation professeurs enseignants missions devoirs annonces messages promotion annee' },
        { id: 'members', group: 'eleves', icon: 'users', label: 'Membres', desc: 'Gérez les comptes élèves, enseignants et admins : rôles, suspension, mot de passe temporaire et passage de classe.', keywords: 'membres comptes utilisateurs eleves enseignants admins suspendre mot de passe' },
        { id: 'badges', group: 'gamification', icon: 'trophy', label: 'Succès', desc: 'Pilotez les accomplissements, leurs conditions de déblocage et leur ciblage par filière.', keywords: 'succes badges trophees accomplissements' },
        { id: 'shop', group: 'gamification', icon: 'shop', label: 'Boutique', desc: 'Ajustez les auras, personnages SVG, titres, thèmes visuels et potions de la boutique.', keywords: 'boutique skins avatars themes titres boosters pieces' },
        { id: 'rewards', group: 'gamification', icon: 'gift', label: 'Récompenses & Quêtes', desc: 'Réglez le barème XP/pièces/étoiles et le pool de missions quotidiennes.', keywords: 'recompenses xp pieces quetes missions quotidiennes' },
        { id: 'events', group: 'gamification', icon: 'sparkle', label: 'Événements', desc: 'Planifiez des périodes spéciales avec multiplicateurs automatiques d\'XP et de pièces.', keywords: 'evenements bonus multiplicateur calendrier semaine' },
        { id: 'settings', group: 'site', icon: 'settings', label: 'Réglages', desc: 'Personnalisez le titre, les annonces, le portail privé, le mode maintenance, les droits de l\'Espace Enseignant et les connecteurs IA/n8n.', keywords: 'reglages site maintenance annonce portail gate ia n8n webhook enseignant prof droits limites' },
        { id: 'logs_security', group: 'site', icon: 'shield', label: 'Logs & Sécurité', desc: 'Surveillez les connexions, alertes brute-force, déblocages IP et le journal d\'audit administrateur.', keywords: 'logs securite audit bruteforce pin ip csv' },
        { id: 'system_sql', group: 'site', icon: 'bolt', label: 'Système & SQL', desc: 'Vérifiez la santé MySQL, lancez les migrations push-safe, restaurez depuis la corbeille ou sauvegardez en JSON.', keywords: 'systeme sql base migration corbeille restaurer sauvegarde snapshot json' },
        { id: 'credits', group: 'site', icon: 'sparkle', label: 'Crédits', desc: 'Mettez à jour la page Crédits, l\'équipe créatrice et les mentions légales.', keywords: 'credits equipe photos mentions legales' },
    ];

    const NAV_GROUPS = [
        { id: 'overview', label: 'Vue d\'ensemble', emoji: '🏠', summary: 'Tableau de bord principal et indicateurs clés.' },
        { id: 'pedagogie', label: 'Pédagogie & Contenu', emoji: '📚', summary: 'Matières, leçons, questions SQL/n8n, niveaux et filières.' },
        { id: 'eleves', label: 'Élèves & Suivi', emoji: '👥', summary: 'Statistiques, classes avec code d\'invitation et comptes.' },
        { id: 'gamification', label: 'Gamification', emoji: '🎮', summary: 'Succès, boutique, quêtes quotidiennes et événements datés.' },
        { id: 'site', label: 'Site & Sécurité', emoji: '🛡️', summary: 'Réglages globaux, journaux, SQL, corbeille et sauvegardes.' },
    ];

    const TEACHER_ALLOWED_TABS = new Set(['home', 'subjects', 'questions_sql', 'analytics', 'classes']);

    function isTeacherOnly() {
        const me = (typeof DB !== 'undefined' && DB.getCurrentUser) ? DB.getCurrentUser() : null;
        return Boolean(me && me.role === 'enseignant');
    }

    function getVisibleTabs() {
        return isTeacherOnly() ? TABS.filter(t => TEACHER_ALLOWED_TABS.has(t.id)) : TABS;
    }

    /* ============================== PORTAIL D'ACCÈS PRIVÉ (MODE TESTS) ============================== */

    function hasServerGate() {
        return Boolean(typeof window !== 'undefined' && window.EduSync && window.EduSync.apiBase);
    }

    function getSiteGateState() {
        const fallback = {
            enabled: false,
            mode: 'code_or_admin',
            hasCode: false,
            title: 'Accès restreint — Phase de tests',
            message: 'EDUQUEST est actuellement en cours de tests internes. L\'accès au site est temporairement réservé à l\'équipe.',
            version: 1,
            updatedAt: null,
            updatedBy: '',
        };
        if (S.siteGate && typeof S.siteGate === 'object') {
            return Object.assign(fallback, S.siteGate);
        }
        if (typeof window !== 'undefined' && window.EDUQUEST_SERVER && window.EDUQUEST_SERVER.gate) {
            return Object.assign(fallback, window.EDUQUEST_SERVER.gate);
        }
        return fallback;
    }

    async function callGateApi(payload, _retried = false) {
        if (!hasServerGate()) {
            return { ok: false, error: 'Le portail d\'accès privé nécessite le mode serveur PHP / MySQL.' };
        }
        const csrf = String(window.EduSync.csrf || '');
        try {
            const res = await fetch(window.EduSync.apiBase + 'gate.php', {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'Content-Type': 'application/json',
                    'X-CSRF-Token': csrf,
                },
                body: JSON.stringify(Object.assign({}, payload, { csrf })),
            });
            const data = await res.json().catch(() => null);
            if (res.status === 419 && !_retried && typeof window.EduSync.refreshSession === 'function') {
                const ref = await window.EduSync.refreshSession();
                if (ref && ref.ok) {
                    return callGateApi(payload, true);
                }
            }
            if (data && typeof data.csrf === 'string' && data.csrf.trim() && typeof window.EduSync.setCsrf === 'function') {
                window.EduSync.setCsrf(data.csrf.trim());
            }
            if (data && typeof data.adminPanelUnlocked === 'boolean' && typeof window.EduSync.setAdminPanelUnlocked === 'function') {
                window.EduSync.setAdminPanelUnlocked(data.adminPanelUnlocked);
            }
            if (!res.ok || !data || !data.ok) {
                return { ok: false, error: (data && data.error) ? data.error : 'Erreur serveur lors de la mise à jour du portail.' };
            }
            if (data.gate && typeof data.gate === 'object') {
                S.siteGate = Object.assign({}, data.gate);
                if (window.EDUQUEST_SERVER) window.EDUQUEST_SERVER.gate = Object.assign({}, data.gate);
            }
            return data;
        } catch (_) {
            return { ok: false, error: 'Impossible de joindre le serveur (api/gate.php).' };
        }
    }

    async function refreshSiteGate() {
        if (!hasServerGate() || !S.authed) return;
        const r = await callGateApi({ action: 'status' });
        if (r && r.ok) {
            updateSiteGateUi();
        }
    }

    function updateSiteGateUi() {
        const barWrap = document.getElementById('admGateBarWrap');
        if (barWrap) barWrap.innerHTML = renderSiteGateBar();
        if (S.tab === 'settings') {
            const cardEl = document.getElementById('admSiteGateCard');
            if (cardEl) {
                cardEl.outerHTML = renderSiteGateCard();
            }
        }
    }

    function renderSiteGateBar() {
        if (!hasServerGate()) return '';
        const g = getSiteGateState();
        const busyAttr = S.siteGateBusy ? ' disabled' : '';
        if (g.enabled) {
            const modeDesc = g.mode === 'admin_only'
                ? 'Administrateurs uniquement'
                : (g.hasCode ? 'Code testeur + Administrateurs' : 'Administrateurs uniquement');
            return `
                <div class="adm-gate-bar is-locked" role="status" aria-live="polite">
                    <div class="adm-gate-bar-info">
                        <span class="adm-gate-status-pill is-locked">🔒 Portail actif</span>
                        <span><b>Site bloqué aux personnes externes</b> · Accès : ${esc(modeDesc)}</span>
                    </div>
                    <div class="adm-gate-bar-actions">
                        <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.toggleSiteGate(false)"${busyAttr}>🔓 Désactiver le portail</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.openSiteGateSettings()">⚙️ Configurer</button>
                    </div>
                </div>`;
        }
        return `
            <div class="adm-gate-bar" role="status" aria-live="polite">
                <div class="adm-gate-bar-info">
                    <span class="adm-gate-status-pill is-open">🌐 Site public</span>
                    <span>Le site est actuellement accessible à tous les visiteurs.</span>
                </div>
                <div class="adm-gate-bar-actions">
                    <button type="button" class="adm-btn" data-on-click="ADM.toggleSiteGate(true)"${busyAttr}>🔒 Activer le portail (Mode tests)</button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.openSiteGateSettings()">⚙️ Configurer</button>
                </div>
            </div>`;
    }

    function renderSiteGateCard() {
        if (!hasServerGate()) {
            return `
                <div class="adm-card" id="admSiteGateCard" style="border-color: rgba(245,158,11,0.35);">
                    <div class="adm-toolbar">
                        <h2 style="margin:0;">🚧 Portail d'accès privé (Mode tests)</h2>
                        <span class="adm-badge">Mode serveur requis</span>
                    </div>
                    <p class="adm-hint">Le portail d'accès privé bloque les visiteurs externes côté serveur (PHP + MySQL) avant tout affichage des pages. Connectez une base MySQL (<code>includes/config.php</code>) pour l'activer.</p>
                </div>`;
        }
        const g = getSiteGateState();
        const busyAttr = S.siteGateBusy ? ' disabled' : '';
        const isCodeMode = g.mode !== 'admin_only';
        const updatedInfo = g.updatedAt
            ? `Dernière mise à jour : ${esc(g.updatedAt.replace('T', ' ').slice(0, 19))} UTC${g.updatedBy ? ' par ' + esc(g.updatedBy) : ''}`
            : 'Aucune modification enregistrée pour le moment.';

        return `
            <div class="adm-card" id="admSiteGateCard" style="border-color: ${g.enabled ? 'rgba(245,158,11,0.55)' : 'rgba(95,212,230,0.35)'};">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">🚧 Portail d'accès privé (Mode tests)</h2>
                    <span class="adm-gate-status-pill ${g.enabled ? 'is-locked' : 'is-open'}">${g.enabled ? '🔒 ACTIF — Site bloqué aux externes' : '🌐 INACTIF — Site ouvert au public'}</span>
                </div>
                <p class="adm-hint" style="margin-bottom:12px;">
                    Bloque l'accès au site (<code>index.php</code>, <code>dashboard.php</code>, <code>map.php</code>, <code>credits.php</code>, <code>legal.php</code>, médias et API du jeu) aux personnes externes le temps de vos tests.
                    <b>Le panneau <code>admin.php</code> et les comptes administrateurs restent toujours autorisés</b> : impossible de vous bloquer vous-même.
                </p>

                <div class="adm-toolbar" style="margin-bottom:14px; padding:12px; border-radius:10px; background:${g.enabled ? 'rgba(245,158,11,0.10)' : 'rgba(102,187,106,0.08)'}; border:1px solid ${g.enabled ? 'rgba(245,158,11,0.32)' : 'rgba(102,187,106,0.25)'};">
                    <div>
                        <b>${g.enabled ? '🔒 Le portail bloque actuellement les visiteurs externes.' : '🌐 Le site est actuellement ouvert au public.'}</b>
                        <div class="adm-hint" style="margin-top:2px;">${updatedInfo}</div>
                    </div>
                    <button type="button" class="adm-btn ${g.enabled ? 'adm-btn-ok' : 'adm-btn-danger'}" data-on-click="ADM.toggleSiteGate(${g.enabled ? 'false' : 'true'})"${busyAttr}>
                        ${g.enabled ? '🔓 Désactiver le portail (ouvrir le site)' : '🔒 Activer le portail maintenant'}
                    </button>
                </div>

                <div class="adm-form">
                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label for="admGateMode">Qui peut accéder au site quand le portail est actif ?</label>
                            <select class="adm-select" id="admGateMode" data-on-change="ADM.onGateModeChange(this.value)">
                                <option value="code_or_admin"${isCodeMode ? ' selected' : ''}>🔑 Code d'accès testeur + Administrateurs</option>
                                <option value="admin_only"${!isCodeMode ? ' selected' : ''}>🛡️ Administrateurs uniquement (verrou strict)</option>
                            </select>
                        </div>
                        <div class="adm-field" id="admGateCodeWrap" style="${isCodeMode ? '' : 'opacity:0.55;'}">
                            <label for="admGateCode">
                                Code d'accès testeur (${g.hasCode ? '<span style="color:#6bca82;">Code configuré ✔</span>' : '<span style="color:#fcd34d;">Aucun code défini</span>'})
                            </label>
                            <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                                <input class="adm-input" type="password" id="admGateCode" name="edu_gate_code" placeholder="${g.hasCode ? 'Nouveau code (laisser vide pour conserver)' : 'Définir un code testeur (8+ car.)'}" autocomplete="new-password" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other" style="flex:1; min-width:160px;">
                                <button type="button" class="adm-btn adm-btn-ghost" style="padding:8px 10px;" data-on-click="ADM.toggleSiteGateCodeVis()" title="Afficher ou masquer le code">👁️</button>
                                <button type="button" class="adm-btn adm-btn-ghost" style="padding:8px 10px;" data-on-click="ADM.generateSiteGateCode()" title="Générer un code aléatoire facile à partager">🎲 Générer</button>
                            </div>
                            <span class="adm-hint">Stocké haché (bcrypt) côté serveur. Permet aux testeurs d'essayer le site même en mode élève ou invité.</span>
                        </div>
                    </div>

                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label for="admGateTitle">Titre affiché sur le portail</label>
                            <input class="adm-input" id="admGateTitle" maxlength="120" value="${esc(g.title || '')}" placeholder="Accès restreint — Phase de tests">
                        </div>
                        <div class="adm-field">
                            <label for="admGateMessage">Message affiché aux visiteurs externes</label>
                            <textarea class="adm-textarea" id="admGateMessage" rows="2" maxlength="600" placeholder="EDUQUEST est actuellement en cours de tests internes…">${esc(g.message || '')}</textarea>
                        </div>
                    </div>

                    <div class="adm-toolbar" style="margin-top:8px;">
                        <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.saveSiteGate()"${busyAttr}>💾 Enregistrer la configuration du portail</button>
                        ${g.hasCode ? `<button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.revokeSiteGate()"${busyAttr} title="Force tous les testeurs à ressaisir le code">🔄 Révoquer les sessions testeurs</button>` : ''}
                        ${g.hasCode ? `<button type="button" class="adm-btn adm-btn-ghost adm-right" data-on-click="ADM.clearSiteGateCode()"${busyAttr}>🗑️ Supprimer le code</button>` : ''}
                    </div>
                </div>
            </div>`;
    }

    function renderHomeOverview() {
        const me = (typeof DB !== 'undefined' && DB.getCurrentUser) ? DB.getCurrentUser() : null;
        const teacherMode = isTeacherOnly();
        const visibleTabs = getVisibleTabs();
        const groups = NAV_GROUPS.filter(g => g.id !== 'overview' && visibleTabs.some(t => t.group === g.id));
        const greetingName = (me && me.username) ? me.username : (teacherMode ? 'Enseignant' : 'Administrateur');

        return `
            <div class="adm-welcome-hero">
                <div class="adm-welcome-copy">
                    <span class="adm-role-pill ${teacherMode ? 'is-teacher' : 'is-admin'}">${teacherMode ? '🎓 Espace Enseignant' : '🛡️ Espace Administrateur'}</span>
                    <h2>Bonjour ${esc(greetingName)} !</h2>
                    <p>${teacherMode
                ? 'Créez vos questions, suivez les résultats de vos classes et prévisualisez le parcours élève en un coup d\'œil.'
                : 'Pilotez simplement les cours, les élèves, la gamification et la sécurité d\'EDUQUEST depuis un espace clair et organisé.'}</p>
                </div>
                <div class="adm-welcome-actions">
                    <a class="adm-btn" href="prof.php">🎓 Panel Enseignant</a>
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.openStudentPreview()">👁️ Aperçu Vue élève</button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.tab('questions_sql')">📝 Banque SQL &amp; n8n</button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.tab('analytics')">📊 Suivi &amp; Stats</button>
                    ${!teacherMode ? `<button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.tab('system_sql')">🗑️ Corbeille &amp; SQL</button>` : ''}
                </div>
            </div>

            <div class="adm-home-section-head">
                <h3>Que souhaitez-vous faire ?</h3>
                <span>Choisissez un domaine ci-dessous ou utilisez le menu latéral à gauche.</span>
            </div>

            <div class="adm-home-grid">
                ${groups.map(g => {
                    const gTabs = visibleTabs.filter(t => t.group === g.id);
                    return `
                        <div class="adm-home-card">
                            <div class="adm-home-card-head">
                                <span class="adm-home-emoji">${g.emoji}</span>
                                <div>
                                    <h4>${esc(g.label)}</h4>
                                    <p>${esc(g.summary)}</p>
                                </div>
                            </div>
                            <div class="adm-home-links">
                                ${gTabs.map(t => `
                                    <button type="button" class="adm-home-link" data-on-click="ADM.tab('${t.id}')">
                                        <span class="adm-home-link-left">${ico(t.icon, 16, 'gold')} <span>${esc(t.label)}</span></span>
                                        <span class="adm-home-arrow">→</span>
                                    </button>
                                `).join('')}
                            </div>
                        </div>`;
                }).join('')}
            </div>`;
    }

    function renderSidebarNav(visibleTabs) {
        const q = String(S.navSearch || '').trim().toLowerCase();
        const filtered = q
            ? visibleTabs.filter(t => (t.label + ' ' + (t.desc || '') + ' ' + (t.keywords || '')).toLowerCase().includes(q))
            : visibleTabs;
        const groupsHtml = NAV_GROUPS.map(g => {
            const items = filtered.filter(t => t.group === g.id);
            if (!items.length) return '';
            return `
                <div class="adm-nav-group">
                    <div class="adm-nav-group-label">${g.emoji} ${esc(g.label)}</div>
                    ${items.map(t => `
                        <button type="button" role="tab" aria-selected="${S.tab === t.id ? 'true' : 'false'}"
                            class="adm-nav-item adm-tab${S.tab === t.id ? ' active' : ''}"
                            data-on-click="ADM.tab('${t.id}')">
                            <span class="adm-nav-ico">${ico(t.icon, 16)}</span>
                            <span class="adm-nav-txt">${esc(t.label)}</span>
                        </button>`).join('')}
                </div>`;
        }).join('');
        return groupsHtml || '<div class="adm-hint" style="padding:10px 8px;">Aucune rubrique ne correspond à votre recherche.</div>';
    }

    function centerActiveSidebarItem() {
        const nav = document.getElementById('admSidebarNav');
        if (!nav || nav.clientHeight <= 0) return;
        const active = nav.querySelector('.adm-nav-item.active');
        if (!active) return;
        const navRect = nav.getBoundingClientRect();
        const itemRect = active.getBoundingClientRect();
        const delta = (itemRect.top - navRect.top) - (nav.clientHeight / 2) + (active.offsetHeight / 2);
        const maxScroll = Math.max(0, nav.scrollHeight - nav.clientHeight);
        nav.scrollTop = Math.max(0, Math.min(maxScroll, nav.scrollTop + delta));
    }

    function renderPanel() {
        const me = (typeof DB !== 'undefined' && DB.getCurrentUser) ? DB.getCurrentUser() : null;
        const visibleTabs = getVisibleTabs();
        if (!visibleTabs.some(t => t.id === S.tab)) {
            S.tab = 'home';
        }
        const teacherMode = isTeacherOnly();
        const activeTabObj = visibleTabs.find(t => t.id === S.tab) || visibleTabs[0];
        const activeGroupObj = activeTabObj ? NAV_GROUPS.find(g => g.id === activeTabObj.group) : null;
        const userName = (me && me.username) ? me.username : (teacherMode ? 'Enseignant' : 'Admin');

        app.innerHTML = `
            <div class="adm-shell${S.navOpen ? ' is-nav-open' : ''}">
                <div class="adm-nav-backdrop" data-on-click="ADM.toggleNav(false)"></div>
                <aside class="adm-sidebar" aria-label="Navigation administration">
                    <div class="adm-sidebar-user">
                        <div class="adm-sidebar-avatar">${esc(userName.slice(0, 2).toUpperCase())}</div>
                        <div class="adm-sidebar-user-meta">
                            <b>${esc(userName)}</b>
                            <span>${teacherMode ? 'Enseignant' : 'Administrateur'}</span>
                        </div>
                        <button type="button" class="adm-ico-btn adm-sidebar-close" data-on-click="ADM.toggleNav(false)" aria-label="Fermer le menu">✕</button>
                    </div>

                    <div class="adm-sidebar-search" role="search">
                        <input type="search" id="admNavSearch" name="edu_nav_filter" class="adm-input" role="searchbox"
                            value="${esc(S.navSearch || '')}"
                            placeholder="🔍 Chercher une rubrique…"
                            autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"
                            inputmode="search" enterkeyhint="search"
                            data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other"
                            readonly data-on-focus="EQ.unlockReadonly(this)" data-on-pointerdown="EQ.unlockReadonly(this)"
                            data-on-input="ADM.setNavSearch(this.value)" aria-label="Filtrer les rubriques">
                    </div>

                    <nav class="adm-sidebar-nav adm-tabs" role="tablist" id="admSidebarNav">
                        ${renderSidebarNav(visibleTabs)}
                    </nav>

                    <div class="adm-sidebar-footer">
                        <a class="adm-nav-action" href="prof.php" title="Ouvrir l'interface Enseignant en mode superviseur">🎓 Interface Prof</a>
                        <button type="button" class="adm-nav-action" data-on-click="ADM.openStudentPreview()">👁️ Aperçu Vue élève</button>
                        <button type="button" class="adm-nav-action" data-on-click="ADM.lockPanel()" title="Verrouiller l'accès sans déconnecter le jeu">🔒 Verrouiller</button>
                        <button type="button" class="adm-nav-action is-danger" data-on-click="ADM.logout()" title="Déconnecter ${esc(userName)}">${ico('exit', 15)} Déconnexion</button>
                    </div>
                </aside>

                <div class="adm-workspace">
                    <div class="adm-mobile-bar">
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.toggleNav(true)">☰ Menu</button>
                        <span class="adm-mobile-current">${activeTabObj ? esc(activeTabObj.label) : 'Accueil'}</span>
                        <a class="adm-ico-btn" href="prof.php" title="Interface Prof">🎓</a>
                        <button type="button" class="adm-ico-btn" data-on-click="ADM.openStudentPreview()" title="Aperçu Vue élève">👁️</button>
                    </div>

                    <div class="adm-stats" id="admStats">
                        <button type="button" class="adm-stat is-clickable" data-on-click="ADM.tab('${teacherMode ? 'analytics' : 'members'}')" title="Voir les comptes & élèves"><b>…</b><span>Comptes</span></button>
                        <button type="button" class="adm-stat is-clickable" data-on-click="ADM.tab('${teacherMode ? 'classes' : 'members'}')" title="Voir les administrateurs"><b>…</b><span>Admins</span></button>
                        <button type="button" class="adm-stat is-clickable" data-on-click="ADM.tab('${teacherMode ? 'subjects' : 'filieres'}')" title="Gérer les filières"><b>…</b><span>Filières</span></button>
                        <button type="button" class="adm-stat is-clickable" data-on-click="ADM.tab('subjects')" title="Gérer les matières"><b>…</b><span>Matières</span></button>
                        <button type="button" class="adm-stat is-clickable" data-on-click="ADM.tab('${teacherMode ? 'questions_sql' : 'shop'}')" title="Gérer la boutique"><b>…</b><span>Boutique</span></button>
                        <button type="button" class="adm-stat is-clickable" data-on-click="ADM.tab('${teacherMode ? 'analytics' : 'badges'}')" title="Gérer les succès"><b>…</b><span>Succès</span></button>
                    </div>

                    ${!teacherMode ? `<div id="admGateBarWrap">${renderSiteGateBar()}</div>` : ''}

                    ${S.tab !== 'home' && activeTabObj ? `
                        <div class="adm-page-head">
                            <div>
                                <div class="adm-breadcrumb">
                                    <button type="button" class="adm-crumb-link" data-on-click="ADM.tab('home')">Accueil</button>
                                    <span>›</span>
                                    ${activeGroupObj ? `<span>${esc(activeGroupObj.label)}</span><span>›</span>` : ''}
                                    <b>${esc(activeTabObj.label)}</b>
                                </div>
                                <p class="adm-page-desc">${esc(activeTabObj.desc || '')}</p>
                            </div>
                            <button type="button" class="adm-btn adm-btn-ghost adm-btn-sm" data-on-click="ADM.tab('home')">← Accueil</button>
                        </div>
                    ` : ''}

                    <div id="admTab">${renderTab()}</div>

                    <p class="adm-hint" style="margin-top:22px; text-align:center;">
                        Rechargez la page du jeu (F5) pour voir vos modifications appliquées.<br>
                        <a href="credits.php" target="_blank" rel="noopener noreferrer">Crédits &amp; Équipe</a> ·
                        <a href="legal.php" target="_blank" rel="noopener noreferrer">Mentions légales, confidentialité &amp; cookies</a>
                    </p>
                </div>
            </div>
            <div id="admModalWrap">${S.testModalQuestion ? renderTestModal() : ''}${S.studentPreview ? renderStudentPreviewModal() : ''}${S.memberDataModal ? renderMemberGameDataModal() : ''}</div>`;
        centerActiveSidebarItem();
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(centerActiveSidebarItem);
        }
        refreshStats();
        mountActiveExternalTab();
    }

    function renderStudentPreviewModal() {
        const levels = (typeof AdminStore !== 'undefined' && AdminStore.getLevels) ? AdminStore.getLevels() : [];
        const niv = (S.studentPreview && S.studentPreview.niveau) || (levels[0] ? levels[0].id : '6eme');
        const isFilUsed = typeof AdminStore !== 'undefined' && AdminStore.isFiliereApplicable && AdminStore.isFiliereApplicable(niv);
        const filieres = (isFilUsed && AdminStore.getFilieresForNiveau) ? AdminStore.getFilieresForNiveau(niv) : [];
        const fil = isFilUsed
            ? (AdminStore.resolveFiliereForNiveau ? AdminStore.resolveFiliereForNiveau((S.studentPreview && S.studentPreview.filiere) || 'generale', niv) : 'generale')
            : 'generale';
        const allSubs = (typeof AdminStore !== 'undefined' && AdminStore.applyOverrides && AdminStore.getDefaultSubjects)
            ? AdminStore.applyOverrides(AdminStore.getDefaultSubjects())
            : [];
        const visibleSubs = allSubs.filter(s => typeof AdminStore.isSubjectAllowedForNiveau === 'function'
            ? AdminStore.isSubjectAllowedForNiveau(s, niv, fil)
            : (s.enabled !== false));
        const allBadges = (typeof AdminStore !== 'undefined' && AdminStore.getBadges) ? AdminStore.getBadges() : [];
        const visibleBadges = allBadges.filter(b => typeof AdminStore.isBadgeRelevantFor === 'function'
            ? AdminStore.isBadgeRelevantFor(b, niv, fil)
            : true);

        return `<div class="adm-modal-backdrop" data-on-click="event.target === this && ADM.closeStudentPreview()">
            <div class="adm-modal-card" style="width:min(760px,100%);">
                <div class="adm-modal-header">
                    <h3 class="adm-modal-title" style="margin:0;">👁️ Prévisualisation « Vue Élève »</h3>
                    <button type="button" class="adm-ico-btn" data-on-click="ADM.closeStudentPreview()">✕</button>
                </div>
                <div class="adm-grid-2" style="margin-bottom:14px;">
                    <div class="adm-field"><label>Classe simulée</label>
                        <select class="adm-select" data-on-change="ADM.updateStudentPreview(this.value, null)">
                            ${levels.map(l => `<option value="${esc(l.id)}"${l.id === niv ? ' selected' : ''}>${esc(l.label || l.id)}</option>`).join('')}
                        </select>
                    </div>
                    <div class="adm-field"><label>Filière simulée</label>
                        ${isFilUsed ? `<select class="adm-select" data-on-change="ADM.updateStudentPreview(null, this.value)">
                            ${filieres.map(f => `<option value="${esc(f.id)}"${f.id === fil ? ' selected' : ''}>${esc(f.shortLabel || f.label || f.id)}</option>`).join('')}
                        </select>` : '<div class="adm-note" style="margin:0;">Collège — tronc commun sans filière</div>'}
                    </div>
                </div>
                <div class="adm-stats" style="margin-bottom:12px;">
                    <div class="adm-stat"><b>${visibleSubs.length}</b><span>Matières visibles</span></div>
                    <div class="adm-stat"><b>${visibleBadges.length}</b><span>Succès visibles</span></div>
                </div>
                <h4 style="margin:10px 0 6px; color:var(--gold-soft);">Matières affichées sur le tableau de bord élève :</h4>
                <div style="display:flex; flex-wrap:wrap; gap:6px; margin-bottom:14px;">
                    ${visibleSubs.map(s => {
            const isSpec = isFilUsed && AdminStore.isSubjectSpecialtyForFiliere && AdminStore.isSubjectSpecialtyForFiliere(s, fil);
            return `<span class="adm-badge${isSpec ? ' adm-badge-ok' : ''}" style="${isSpec ? 'border:1px solid var(--gold); color:#ffd166;' : ''}">${isSpec ? '★ ' : ''}${esc(s.name)}</span>`;
        }).join('') || '<span class="adm-hint">Aucune matière active pour ce parcours.</span>'}
                </div>
                <div style="text-align:right;">
                    <button type="button" class="adm-btn" data-on-click="ADM.closeStudentPreview()">Fermer l'aperçu</button>
                </div>
            </div>
        </div>`;
    }

    function renderMemberGameDataModal() {
        return (window.EduAdminMemberDataModal && S.memberDataModal)
            ? window.EduAdminMemberDataModal.render(S.memberDataModal)
            : '';
    }

    function mountActiveExternalTab() {
        if (S.tab === 'questions_sql' && window.EduAdminQuestionsPanel && typeof window.EduAdminQuestionsPanel.mount === 'function') {
            window.EduAdminQuestionsPanel.mount();
        } else if (S.tab === 'analytics' && window.EduAdminAnalyticsPanel && typeof window.EduAdminAnalyticsPanel.mount === 'function') {
            window.EduAdminAnalyticsPanel.mount();
        } else if (S.tab === 'classes' && window.EduAdminClassesPanel && typeof window.EduAdminClassesPanel.mount === 'function') {
            window.EduAdminClassesPanel.mount();
        } else if (S.tab === 'events' && window.EduAdminEventsPanel && typeof window.EduAdminEventsPanel.mount === 'function') {
            window.EduAdminEventsPanel.mount();
        } else if (S.tab === 'logs_security' && window.EduAdminLogsPanel && typeof window.EduAdminLogsPanel.mount === 'function') {
            window.EduAdminLogsPanel.mount();
        } else if (S.tab === 'system_sql' && window.EduAdminSystemPanel && typeof window.EduAdminSystemPanel.mount === 'function') {
            window.EduAdminSystemPanel.mount();
        } else if (S.tab === 'settings' && window.EduAdminTotp && typeof window.EduAdminTotp.bind === 'function') {
            window.EduAdminTotp.bind();
        }
    }

    function renderTab() {
        if (S.tab === 'home') return renderHomeOverview();
        if (isTeacherOnly() && !TEACHER_ALLOWED_TABS.has(S.tab)) {
            return '<div class="adm-card"><div class="adm-note warn">Cet onglet est réservé aux administrateurs.</div></div>';
        }
        if (S.tab === 'levels') return renderLevels();
        if (S.tab === 'filieres') return renderFilieres();
        if (S.tab === 'subjects') return renderSubjects();
        if (S.tab === 'questions_sql') return window.EduAdminQuestionsPanel ? window.EduAdminQuestionsPanel.renderShell() : '<div class="adm-note warn">Module Banque SQL indisponible.</div>';
        if (S.tab === 'analytics') return window.EduAdminAnalyticsPanel ? window.EduAdminAnalyticsPanel.renderShell() : '<div class="adm-note warn">Module Suivi & Stats indisponible.</div>';
        if (S.tab === 'classes') return window.EduAdminClassesPanel ? window.EduAdminClassesPanel.renderShell() : '<div class="adm-note warn">Module Classes & Groupes indisponible.</div>';
        if (S.tab === 'events') return window.EduAdminEventsPanel ? window.EduAdminEventsPanel.renderShell() : '<div class="adm-note warn">Module Événements indisponible.</div>';
        if (S.tab === 'badges') return renderBadges();
        if (S.tab === 'shop') return renderShop();
        if (S.tab === 'rewards') return renderRewards();
        if (S.tab === 'members') return renderMembers();
        if (S.tab === 'logs_security') return window.EduAdminLogsPanel ? window.EduAdminLogsPanel.renderShell() : '<div class="adm-note warn">Module Logs & Sécurité indisponible.</div>';
        if (S.tab === 'credits') return renderCredits();
        if (S.tab === 'settings') return renderSettings();
        if (S.tab === 'system_sql') return window.EduAdminSystemPanel ? window.EduAdminSystemPanel.renderShell() : '<div class="adm-note warn">Module Système & SQL indisponible.</div>';
        return '';
    }

    async function refreshStats() {
        const wrap = document.getElementById('admStats');
        if (!wrap) return;
        let members = [], admins = 0;
        try {
            const r = await DB.listLocalMembers();
            if (r.ok) { members = r.data; admins = members.filter(m => m.role === 'admin').length; }
        } catch { /* stats optionnelles */ }
        const filieres = (typeof AdminStore !== 'undefined' && AdminStore.getFilieres) ? AdminStore.getFilieres() : [];
        const subs = typeof AdminStore !== 'undefined' ? AdminStore.listEditable(AdminStore.getDefaultSubjects()) : [];
        const shopItems = typeof AdminStore !== 'undefined' ? AdminStore.getShopItems() : [];
        const badges = typeof AdminStore !== 'undefined' ? AdminStore.getBadges() : [];
        if (!wrap || !wrap.isConnected) return;
        const cells = wrap.querySelectorAll('.adm-stat b');
        if (cells.length >= 6) {
            cells[0].textContent = String(members.length);
            cells[1].textContent = String(admins);
            cells[2].textContent = `${filieres.filter(f => f.enabled !== false).length}/${filieres.length}`;
            cells[3].textContent = String(subs.length);
            cells[4].textContent = String(shopItems.length);
            cells[5].textContent = String(badges.length);
        }
    }

    /* ============================== ONGLET : NIVEAUX SCOLAIRES ============================== */

    function renderLevels() {
        if (!S.levelsDraft) S.levelsDraft = AdminStore.getLevels();
        const draft = S.levelsDraft;
        const count = draft.length;
        const rows = draft.map((l, i) => `
            <tr>
                <td class="num">${i + 1}</td>
                <td><input class="adm-input" value="${esc(l.id)}" placeholder="identifiant (ex: ce2)"
                        data-on-input="ADM.lvl(${i},'id',this.value)"></td>
                <td><input class="adm-input" value="${esc(l.label)}" placeholder="Libellé (ex: CE2)"
                        data-on-input="ADM.lvl(${i},'label',this.value)"></td>
                <td>
                    <select class="adm-select" data-on-change="ADM.lvl(${i},'band',this.value)">
                        <option value="college"${l.band === 'college' ? ' selected' : ''}>Collège</option>
                        <option value="lycee"${l.band === 'lycee' ? ' selected' : ''}>Lycée</option>
                    </select>
                </td>
                <td>
                    <div class="adm-row-actions">
                        <button type="button" class="adm-ico-btn" title="Monter" ${i === 0 ? 'disabled' : ''} data-on-click="ADM.lvlMove(${i},-1)">↑</button>
                        <button type="button" class="adm-ico-btn" title="Descendre" ${i === count - 1 ? 'disabled' : ''} data-on-click="ADM.lvlMove(${i},1)">↓</button>
                        <button type="button" class="adm-ico-btn danger" title="Supprimer" ${count <= 1 ? 'disabled' : ''} data-on-click="ADM.lvlDelete(${i})">🗑</button>
                    </div>
                </td>
            </tr>`).join('');

        return `
            <div class="adm-card">
                <h2>🎓 Niveaux scolaires <small>${count} niveau(x) affiché(s) sur la page « jouer »</small></h2>
                <div class="adm-note warn">
                    ⚠️ L'<b>identifiant</b> sert de clé de progression (ex : « 6eme ») : le renommer crée une
                    nouvelle progression pour les joueurs. Ajoutez ici les classes de votre établissement
                    (CP, CM1, Seconde…), puis cliquez sur « Enregistrer ».
                </div>
                <div class="adm-table-wrap">
                    <table class="adm-table">
                        <thead><tr><th class="num">#</th><th>Identifiant</th><th>Libellé affiché</th><th>Bande de contenu</th><th></th></tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
                <div class="adm-toolbar" style="margin-top:16px;">
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.lvlAdd()">+ Ajouter un niveau</button>
                    <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.levelsSave()">💾 Enregistrer</button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.levelsCancel()">Annuler</button>
                    <button type="button" class="adm-btn adm-btn-danger adm-right" data-on-click="ADM.levelsReset()">Rétablir les niveaux par défaut</button>
                </div>
                <p class="adm-hint">La « bande de contenu » choisit la difficulté des questions générées (collège ou lycée / BTS).
                Les niveaux par défaut sont : 6ème → Terminale, BTS 1ère année et BTS 2ème année.</p>
            </div>`;
    }

    /* ============================== ONGLET : FILIÈRES ============================== */

    function renderFilieres() {
        if (!S.filieresDraft) S.filieresDraft = AdminStore.getFilieres();
        const draft = S.filieresDraft;
        const count = draft.length;
        const allSubs = subjectList();
        const allBadges = AdminStore.getBadges();
        const allLevels = AdminStore.getLevels();

        const validation = (typeof AdminStore.validateCurriculum === 'function')
            ? AdminStore.validateCurriculum()
            : { ok: true, errors: [], warnings: [], stats: {} };
        const diagBanner = validation.ok
            ? `<div class="adm-note" style="border-left:3px solid #22c55e;">
                <b>✓ Référentiel pédagogique cohérent</b> — ${esc(validation.stats.levels || 9)} niveaux, ${esc(validation.stats.filieres || count)} filières, ${esc(validation.stats.subjects || allSubs.length)} matières et ${esc(validation.stats.programs || 47)} programmes/chapitres officiels alignés.
                ${validation.warnings && validation.warnings.length ? `<br><small style="color:#fbbf24;">Avertissements : ${validation.warnings.map(esc).join(' · ')}</small>` : ''}
               </div>`
            : `<div class="adm-note" style="border-left:3px solid #ef4444; color:#fecaca;">
                <b>⚠ Incohérences détectées dans le référentiel (${validation.errors.length}) :</b>
                <ul style="margin:6px 0 0 18px;">${validation.errors.slice(0, 8).map(e => `<li>${esc(e)}</li>`).join('')}</ul>
               </div>`;

        const rows = draft.map((f, i) => {
            const allowedNivs = (Array.isArray(f.allowedNiveaux) && f.allowedNiveaux.length)
                ? f.allowedNiveaux
                : allLevels.filter(l => l.band === 'lycee').map(l => l.id);
            const sampleNiv = allowedNivs[0] || 'terminale';
            const subCount = allSubs.filter(s => AdminStore.isSubjectAllowedForNiveau(s, sampleNiv, f.id)).length;
            const badgeCount = allBadges.filter(b => AdminStore.isBadgeRelevantFor(b, sampleNiv, f.id)).length;
            const nivPills = allLevels.map(l => {
                const checked = allowedNivs.includes(l.id);
                const shortMap = { '6eme': '6e', '5eme': '5e', '4eme': '4e', '3eme': '3e', '2nde': '2nde', '1ere': '1ère', terminale: 'Tle', bts1: 'BTS 1', bts2: 'BTS 2' };
                const shortLbl = shortMap[l.id] || l.label || l.id;
                return `<button type="button" class="adm-grade-pill ${checked ? 'checked' : ''}" style="padding:2px 7px; font-size:0.74rem;" data-idx="${i}" data-niv="${esc(l.id)}" data-on-click="ADM.filToggleNiveau(Number(this.dataset.idx), this.dataset.niv)" title="${esc(l.label || l.id)}">${checked ? '✓' : '○'} ${esc(shortLbl)}</button>`;
            }).join('');
            return `
                <tr style="${f.enabled === false ? 'opacity:0.55;' : ''}">
                    <td class="num">${i + 1}</td>
                    <td style="width:62px;"><input class="adm-input" value="${esc(f.icon || '🧭')}" data-on-input="ADM.fil(${i},'icon',this.value)" style="text-align:center;"></td>
                    <td><input class="adm-input" value="${esc(f.id)}" placeholder="ex: ciel, sio" data-on-input="ADM.fil(${i},'id',this.value)"></td>
                    <td><input class="adm-input" value="${esc(f.label)}" placeholder="Nom complet" data-on-input="ADM.fil(${i},'label',this.value)"></td>
                    <td><input class="adm-input" value="${esc(f.shortLabel || '')}" placeholder="Badge court" data-on-input="ADM.fil(${i},'shortLabel',this.value)"></td>
                    <td><div class="adm-grade-pills" style="gap:4px;">${nivPills}</div></td>
                    <td><input class="adm-input" value="${esc(f.desc || '')}" placeholder="Description" data-on-input="ADM.fil(${i},'desc',this.value)"></td>
                    <td style="text-align:center; white-space:nowrap;">
                        <span class="adm-badge adm-badge-type" title="Matières accessibles">${subCount} mat.</span>
                        <span class="adm-badge adm-badge-system" title="Succès visibles dans cette filière">${badgeCount} 🏆</span>
                    </td>
                    <td style="text-align:center;">
                        <input type="checkbox" ${f.enabled !== false ? 'checked' : ''} style="width:18px;height:18px;cursor:pointer;" title="Activer/désactiver cette filière" data-on-change="ADM.fil(${i},'enabled',this.checked)">
                    </td>
                    <td>
                        <div class="adm-row-actions">
                            <button type="button" class="adm-ico-btn" title="Monter" ${i === 0 ? 'disabled' : ''} data-on-click="ADM.filMove(${i},-1)">↑</button>
                            <button type="button" class="adm-ico-btn" title="Descendre" ${i === count - 1 ? 'disabled' : ''} data-on-click="ADM.filMove(${i},1)">↓</button>
                            <button type="button" class="adm-ico-btn danger" title="Supprimer" ${count <= 1 ? 'disabled' : ''} data-on-click="ADM.filDelete(${i})">🗑</button>
                        </div>
                    </td>
                </tr>`;
        }).join('');

        return `
            <div class="adm-card">
                <h2>🧭 Filières &amp; Voies d'études <small>${draft.filter(f => f.enabled !== false).length} active(s) sur ${count}</small></h2>
                ${diagBanner}
                <div class="adm-note">
                    Pilotez ici les filières et leurs <b>niveaux d'études autorisés sur toutes les classes (6ème → BTS 2)</b>. Dès qu'une filière est cochée sur une classe de Collège (6e à 3e), le sélecteur de filière devient automatiquement disponible pour les élèves de cette classe.
                </div>
                <div class="adm-table-wrap">
                    <table class="adm-table">
                        <thead>
                            <tr>
                                <th class="num">#</th>
                                <th>Icône</th>
                                <th>Identifiant</th>
                                <th>Libellé complet</th>
                                <th>Badge court</th>
                                <th>Niveaux autorisés</th>
                                <th>Description</th>
                                <th>Contenu</th>
                                <th>Active</th>
                                <th></th>
                            </tr>
                        </thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
                <div class="adm-toolbar" style="margin-top:16px;">
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.filAdd()">+ Ajouter une filière</button>
                    <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.filieresSave()">💾 Enregistrer les filières</button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.filieresCancel()">Annuler</button>
                    <button type="button" class="adm-btn adm-btn-danger adm-right" data-on-click="ADM.filieresReset()">Rétablir les filières officielles</button>
                </div>
            </div>`;
    }

    /* ============================== ONGLET : MATIÈRES & LEÇONS ============================== */

    function subjectList() {
        if (!S.subjectList.length && typeof AdminStore !== 'undefined') {
            S.subjectList = AdminStore.listEditable(AdminStore.getDefaultSubjects());
        }
        return S.subjectList;
    }

    function renderSubjects() {
        // Après un rafraîchissement : rouvre la dernière matière consultée
        if (!S._subjectRestored) {
            S._subjectRestored = true;
            try {
                const saved = sessionStorage.getItem('eduquest_admin_subject');
                if (saved && !S.subjectId) S.subjectId = saved;
            } catch { }
        }
        const list = subjectList();
        const search = String(S.subjectSearch || '').trim().toLowerCase();
        const filteredList = search
            ? list.filter(x => (x.name || '').toLowerCase().includes(search) || (x.id || '').toLowerCase().includes(search))
            : list;
        const open = list.find(x => x.id === S.subjectId) || null;
        const allFilieres = (typeof AdminStore !== 'undefined' && AdminStore.getFilieres) ? AdminStore.getFilieres() : [];

        // Menu déroulant groupé par cycle (au lieu d'afficher les 47 matières)
        const bandGroups = [
            { band: 'all', label: '🌐 Tous cycles' },
            { band: 'college', label: '🏫 Collège' },
            { band: 'lycee', label: '🏛️ Lycée & BTS' },
        ];
        const subjectOption = x => `<option value="${esc(x.id)}"${S.subjectId === x.id ? ' selected' : ''}>${esc(x.name || x.id)} — ${x.lessons.length} leçon(s)${x.enabled === false ? ' · masquée' : ''}</option>`;
        const subjectOptions = bandGroups.map(g => {
            const items = filteredList.filter(x => (x.band === 'college' || x.band === 'lycee' ? x.band : 'all') === g.band);
            return items.length ? `<optgroup label="${esc(g.label)} (${items.length})">${items.map(subjectOption).join('')}</optgroup>` : '';
        }).join('');

        return `
            <div>
                    <div class="adm-card">
                        <div class="adm-toolbar">
                            <h2 style="margin:0;">Matières <small>${list.length}</small></h2>
                            <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.importBuiltInToSql('subjects')">🚀 Importer matières JS → SQL</button>
                        </div>
                        <div class="adm-form-row" style="gap:10px; flex-wrap:wrap; align-items:flex-end;">
                            <div class="adm-field" style="flex:2; min-width:240px;">
                                <label for="admSubjectSelect">Choisir une matière à modifier</label>
                                <select class="adm-select" id="admSubjectSelect" data-on-change="ADM.openSubject(this.value)">
                                    <option value="">— Sélectionner une matière (${filteredList.length}) —</option>
                                    ${subjectOptions}
                                </select>
                            </div>
                            <div class="adm-field" style="flex:1; min-width:180px;">
                                <label for="admSubjectSearch">Filtrer la liste</label>
                                <input type="search" class="adm-input" id="admSubjectSearch" name="edu_subject_filter" value="${esc(S.subjectSearch || '')}" placeholder="🔍 ex: CIEL, maths, cyber…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" inputmode="search" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other" data-on-input="ADM.setSubjectSearch(this.value)">
                            </div>
                        </div>
                        <details class="adm-collapsible"${S.newSubjectOpen ? ' open' : ''} data-on-toggle="ADM.toggleNewSubject(this.open)">
                            <summary>➕ Créer une nouvelle matière</summary>
                        <div style="margin-top:14px; border-top:1px dashed rgba(154,167,216,.2); padding-top:12px;">
                            <div class="adm-form" style="display:flex; flex-direction:column; gap:8px;">
                                <div class="adm-field">
                                    <label>Nom de la nouvelle matière</label>
                                    <input class="adm-input" id="admNewName" placeholder="Ex: Musique, BTS SIO, Droit…">
                                </div>
                                <div class="adm-field">
                                    <label>Cycle d'enseignement</label>
                                    <select class="adm-select" id="admNewBand">
                                        <option value="all">🌐 Tous cycles (Collège, Lycée &amp; BTS)</option>
                                        <option value="college">🏫 Collège uniquement (6e → 3e)</option>
                                        <option value="lycee">🏛️ Lycée &amp; BTS uniquement (2de → BTS 2)</option>
                                    </select>
                                </div>
                                <div class="adm-field">
                                    <label>Filière cible (Lycée &amp; BTS)</label>
                                    <select class="adm-select" id="admNewFiliere">
                                        <option value="all">🌐 Toutes les filières</option>
                                        ${allFilieres.map(f => `<option value="${esc(f.id)}">${esc(f.icon || '🧭')} ${esc(f.label)}</option>`).join('')}
                                    </select>
                                </div>
                                <div class="adm-field">
                                    <label>Illustration / Île officielle</label>
                                    <select class="adm-select" id="admNewIslandSelect" data-on-change="ADM.onSubjectIslandSelect(this.value, 'admNewIcon', 'admNewPreview')">
                                        <option value="">— Emoji ou URL personnalisée —</option>
                                        ${OFFICIAL_ISLANDS.map(isl => `<option value="${isl.value}">${isl.label}</option>`).join('')}
                                    </select>
                                </div>
                                <div class="adm-field">
                                    <label>Icône (URL, fichier ou emoji)</label>
                                    <div style="display:flex; gap:6px; align-items:center;">
                                        <input class="adm-input" id="admNewIcon" placeholder="ex: 🎵 ou Image/ile/..." data-on-input="ADM.updateSubjectIconPreview('admNewIcon', 'admNewPreview')">
                                        <label class="adm-ico-btn" style="cursor:pointer; display:flex; align-items:center; padding:6px 9px;" title="Charger une image depuis votre PC">
                                            📁<input type="file" accept="image/*" style="display:none;" data-on-change="ADM.handleSubjectImageUpload(this, 'admNewIcon', 'admNewPreview')">
                                        </label>
                                        <div id="admNewPreview" class="adm-subj-preview" style="width:36px; height:36px; min-width:36px;">
                                            <span>📘</span>
                                        </div>
                                    </div>
                                </div>
                                <button type="button" class="adm-btn adm-btn-ok" style="margin-top:4px;" data-on-click="ADM.createSubject()">+ Créer la matière</button>
                            </div>
                            <p class="adm-hint" style="margin-top:8px;">Les matières personnalisées créées apparaissent immédiatement dans le jeu selon leur cycle et leurs classes autorisées.</p>
                        </div>
                        </details>
                    </div>
                <div style="margin-top:18px;">
                    ${open ? renderSubjectDetail(open) : `
                        <div class="adm-card"><div class="adm-empty">Sélectionnez une matière dans le menu déroulant pour éditer ses leçons et son niveau d'étude.</div></div>`}
                </div>
            </div>`;
    }

    function renderSubjectDetail(sub) {
        // Récupère l'état le plus frais depuis le store (surcharges éventuelles)
        const fresh = subjectList().find(x => x.id === sub.id) || sub;
        const lessons = fresh.lessons || [];
        const isCustom = typeof AdminStore !== 'undefined' && AdminStore.isCustom(sub.id);
        const levels = typeof AdminStore !== 'undefined' ? AdminStore.getLevels() : [];

        // Niveaux autorisés effectifs (respecte un tableau explicitement vide via « Tout décocher »)
        const effectiveAllowed = (fresh._allowedNiveauxExplicit && Array.isArray(fresh.allowedNiveaux))
            ? fresh.allowedNiveaux
            : ((typeof AdminStore !== 'undefined' && AdminStore.defaultAllowedNiveauxForSubject)
                ? AdminStore.defaultAllowedNiveauxForSubject(fresh)
                : (Array.isArray(fresh.allowedNiveaux) ? fresh.allowedNiveaux : []));

        // Sous-onglet actif : 'manual' | 'procedural'
        const subTab = S.subjectSubTab || 'manual';
        const activeGrade = effectiveAllowed.includes(S.studyGrade) ? S.studyGrade : (effectiveAllowed[0] || S.studyGrade || '6eme');
        const seqChapters = (typeof Curriculum !== 'undefined' && typeof Curriculum.getProgramChapters === 'function')
            ? Curriculum.getProgramChapters(fresh.id, activeGrade)
            : [];
        const seqLabelFor = (l, idx) => {
            if (l.sequenceTitle) return `Séq. ${l.sequenceIndex || '?'} · ${l.sequenceTitle}`;
            if (l.chapter) {
                const cIdx = seqChapters.findIndex(c => c.label.toLowerCase() === String(l.chapter).toLowerCase());
                return cIdx >= 0 ? `Séq. ${cIdx + 1} · ${l.chapter}` : l.chapter;
            }
            if (l.sequenceId) {
                const cIdx = seqChapters.findIndex(c => c.id === l.sequenceId);
                if (cIdx >= 0) return `Séq. ${cIdx + 1} · ${seqChapters[cIdx].label}`;
            }
            return seqChapters.length > 0 ? `Séq. ${(idx % seqChapters.length) + 1} · ${seqChapters[idx % seqChapters.length].label}` : '';
        };
        const diffStars = (d) => d === 3 ? '★★★' : (d === 2 ? '★★' : '★');

        // Lignes de leçons manuelles avec lien séquentiel et bouton de test
        const lessonRowList = lessons.map((l, i) => {
            const seqLbl = seqLabelFor(l, i);
            const nextLink = i + 1 < lessons.length ? `→ #${i + 2}` : 'Fin';
            return `
            <div class="adm-lesson-row">
                <div class="head">
                    <span class="num" style="color:var(--gold); font-weight:700;">#${i + 1}</span>
                    ${seqLbl ? `<span class="adm-badge" style="background:rgba(139,92,246,0.18); color:#c4b5fd;">${esc(seqLbl)}</span>` : ''}
                    <span class="t">${esc(l.title || ('Niveau ' + (i + 1)))}</span>
                    <span class="adm-badge adm-badge-type">${esc(typeLabel(l.type))}</span>
                    <span class="adm-badge" style="background:rgba(200,168,75,0.14); color:var(--gold-soft);" title="Difficulté">${diffStars(l.difficulty || 1)}</span>
                    <span class="q">${esc(clip(l.q || l.textWithBlanks || '', 65))}</span>
                    <span class="adm-hint" style="font-size:0.75rem; white-space:nowrap;">${nextLink}</span>
                    <div class="adm-row-actions">
                        <button type="button" class="adm-ico-btn" title="Monter" ${i === 0 ? 'disabled' : ''} data-on-click="ADM.lessonMove(${i},-1)">↑</button>
                        <button type="button" class="adm-ico-btn" title="Descendre" ${i === lessons.length - 1 ? 'disabled' : ''} data-on-click="ADM.lessonMove(${i},1)">↓</button>
                        <button type="button" class="adm-ico-btn" title="Tester cette leçon" data-on-click="ADM.testLesson(${i})">${ico('potion', 15, 'cyan')}</button>
                        <button type="button" class="adm-ico-btn" title="Modifier" data-on-click="ADM.editLesson(${i})">${ico('edit', 15)}</button>
                        <button type="button" class="adm-ico-btn danger" title="Supprimer" data-on-click="ADM.deleteLesson(${i})">${ico('close', 15, 'danger')}</button>
                    </div>
                </div>
            </div>`;
        });
        const lessonRows = lessonRowList.join('');
        const lessonPick = Number.isInteger(S.lessonPick) && S.lessonPick >= 0 && S.lessonPick < lessons.length ? S.lessonPick : 0;
        const lessonPicker = lessons.length ? `
            <div class="adm-field" style="margin-top:10px;">
                <label for="admLessonSelect">Choisir une leçon (triée en séquence)</label>
                <select class="adm-select" id="admLessonSelect" data-on-change="ADM.pickLesson(this.value)">
                    ${lessons.map((l, i) => {
            const seqTag = seqLabelFor(l, i);
            return `<option value="${i}"${i === lessonPick ? ' selected' : ''}>${i + 1}. ${seqTag ? '[' + esc(seqTag) + '] ' : ''}${esc(l.title || ('Niveau ' + (i + 1)))} — ${esc(typeLabel(l.type))}</option>`;
        }).join('')}
                </select>
            </div>
            ${lessonRowList[lessonPick]}
            <details class="adm-collapsible" open>
                <summary>Séquence complète des leçons manuelles (${lessons.length})</summary>
                ${lessonRows}
            </details>` : '';

        const editor = S.editingLesson !== null && S.editingLesson !== undefined && S.editingLesson >= -1
            && S.subjectId === sub.id ? renderLessonEditor(lessons, seqChapters) : '';

        const currentIcon = fresh.island || fresh.icon || '';
        const matchingIsland = OFFICIAL_ISLANDS.find(isl => isl.value === currentIcon || (currentIcon && currentIcon.endsWith(isl.value.replace('Image/ile/', ''))));

        // Questions séquencées par niveau : calculées uniquement lorsque le sous-onglet « procedural » est actif
        const procCount = Number(S.proceduralCount) || 30;
        const needBankLoad = subTab === 'procedural' && !isCustom
            && typeof QuestionBank === 'undefined'
            && typeof window.ensureFallbackQuestionBank === 'function';
        if (needBankLoad && !S._bankLoading) {
            S._bankLoading = true;
            window.ensureFallbackQuestionBank().finally(() => {
                S._bankLoading = false;
                if (S.subjectSubTab === 'procedural') renderTabContent();
            });
        }
        const gradeQuestions = (subTab === 'procedural' && typeof AdminStore !== 'undefined' && !needBankLoad)
            ? AdminStore.getSubjectQuestionsForGrade(fresh.id, S.studyGrade, S.questionVariant, procCount)
            : { manual: [], generated: [], sequences: [], chapters: [] };

        const activeSeqFilter = S.sequenceFilter || 'all';
        const seqList = Array.isArray(gradeQuestions.sequences) ? gradeQuestions.sequences : [];

        const renderProceduralCard = (q, idx) => {
            const type = q.type || 'qcm';
            let previewChoices = '';
            if (type === 'qcm' && Array.isArray(q.opts)) {
                previewChoices = `
                    <div class="adm-q-choices">
                        ${q.opts.map((opt, i) => `
                            <div class="adm-q-choice ${i === Number(q.correct) ? 'is-correct' : ''}">
                                ${String.fromCharCode(65 + i)}. ${esc(opt)} ${i === Number(q.correct) ? '✔' : ''}
                            </div>
                        `).join('')}
                    </div>`;
            } else if (type === 'vrai_faux') {
                previewChoices = `
                    <div class="adm-q-choices">
                        <div class="adm-q-choice ${q.correct === true ? 'is-correct' : ''}">Vrai ${q.correct === true ? '✔' : ''}</div>
                        <div class="adm-q-choice ${q.correct === false ? 'is-correct' : ''}">Faux ${q.correct === false ? '✔' : ''}</div>
                    </div>`;
            } else if (type === 'reponse_courte') {
                previewChoices = `<div class="adm-hint" style="margin-bottom:6px;">Réponse(s) acceptée(s) : <b>${esc((q.accepted || []).join(', '))}</b></div>`;
            } else if (type === 'texte_a_trous' || type === 'texte_a_choix') {
                previewChoices = `<div class="adm-hint" style="margin-bottom:6px;">${q.textWithBlanks ? esc(q.textWithBlanks) + ' — ' : ''}Trou(s) : <b>${esc((q.blanks || []).map(b => (Array.isArray(b) ? b : [b]).join('/')).join(', '))}</b></div>`;
            } else if (type === 'drag_and_drop' && Array.isArray(q.items)) {
                previewChoices = `<div class="adm-hint" style="margin-bottom:6px;">Paires : <b>${esc(q.items.map(it => `${it} → ${(q.pairs && q.pairs[it]) || ''}`).join(' | '))}</b></div>`;
            }
            const nextTxt = q.nextLevel ? `→ Niv. ${q.nextLevel}` : 'Fin';
            return `
                <div class="adm-q-card">
                    <div class="adm-q-head">
                        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                            <span class="adm-badge" style="background:rgba(200,168,75,0.2); color:var(--gold-soft); font-weight:700;">Niv. ${esc(q.levelNumber || (idx + 1))}</span>
                            ${q.sequenceIndex ? `<span class="adm-badge" style="background:rgba(139,92,246,0.2); color:#c4b5fd;">Séq. ${esc(q.sequenceIndex)} · ${esc(q.lessonOrder || 1)}/${esc(q.sequenceTotal || 1)}</span>` : ''}
                            <span class="adm-badge adm-badge-type">${esc(typeLabel(type))}</span>
                            <span class="adm-badge" style="background:rgba(200,168,75,0.14); color:var(--gold-soft);">${diffStars(q.difficulty || 1)}</span>
                            <span class="adm-hint" style="font-size:0.75rem;">${nextTxt}</span>
                        </div>
                        <div class="adm-row-actions">
                            <button type="button" class="adm-btn adm-btn-ok" style="padding:4px 10px; font-size:0.8rem;" data-on-click="ADM.importProceduralQuestion(${idx})">📋 Importer</button>
                            <button type="button" class="adm-btn adm-btn-ghost" style="padding:4px 10px; font-size:0.8rem;" data-on-click="ADM.testProceduralQuestion(${idx})">🧪 Tester</button>
                        </div>
                    </div>
                    <div class="adm-q-text">${esc(q.q || q.title || 'Question')}</div>
                    ${previewChoices}
                    ${q.exp ? `<div class="adm-q-exp">💡 Explication : ${esc(q.exp)}</div>` : ''}
                </div>`;
        };

        const proceduralCards = seqList.length > 0
            ? seqList
                .filter(seq => activeSeqFilter === 'all' || seq.id === activeSeqFilter)
                .map((seq, sPos) => `
                    <details class="adm-collapsible adm-seq-block"${(activeSeqFilter !== 'all' || sPos === 0) ? ' open' : ''} style="margin-top:10px; border:1px solid rgba(139,92,246,0.28); border-radius:10px; padding:10px 12px; background:rgba(139,92,246,0.04);">
                        <summary style="cursor:pointer; font-weight:700; color:#e2d9ff; display:flex; align-items:center; justify-content:space-between; gap:8px;">
                            <span>📚 Séquence ${seq.index} — ${esc(seq.title)}</span>
                            <span class="adm-badge" style="background:rgba(95,212,230,0.15); color:var(--cyan);">Niveaux ${seq.startLevel} → ${seq.endLevel} (${seq.count} leçons liées)</span>
                        </summary>
                        <div style="margin-top:10px; display:flex; flex-direction:column; gap:10px;">
                            ${(seq.lessonIndices || []).map(idx => {
                    const q = (gradeQuestions.generated || [])[idx];
                    return q ? renderProceduralCard(q, idx) : '';
                }).join('')}
                        </div>
                    </details>
                `).join('')
            : (gradeQuestions.generated || []).map((q, idx) => renderProceduralCard(q, idx)).join('');

        return `
            <div class="adm-card">
                <div class="adm-toolbar">
                    <h2 style="margin:0; display:flex; align-items:center; gap:10px;">
                        ${renderSubjectIcon(fresh.island || fresh.icon, fresh.name, 'adm-title-img')} ${esc(fresh.name)}
                    </h2>
                    <div style="display:flex; gap:8px; align-items:center;">
                        <span class="adm-badge ${isCustom ? 'adm-badge-custom' : 'adm-badge-system'}">${isCustom ? 'Matière personnalisée' : 'Matière du jeu'}</span>
                        <span class="adm-badge ${fresh.enabled !== false ? 'adm-badge-type' : 'danger'}">${fresh.enabled !== false ? 'Visible' : 'Masquée'}</span>
                    </div>
                </div>

                <div class="adm-note">
                    ${isCustom
                ? `Matière personnalisée : vous pouvez choisir à quels niveaux d'étude et cycles elle est rattachée (${lessons.length} leçon(s) manuelle(s)).`
                : `Matière officielle : adaptable par niveau d'étude (${esc(fresh.band || 'all')}). Vous pouvez surcharger les premières leçons manuellement ou laisser le générateur adapter le contenu automatiquement.`}
                </div>

                <!-- FORMULAIRE MÉTA-DONNÉES & CYCLE D'ÉTUDE -->
                <div class="adm-form" style="margin-bottom:14px; background:rgba(255,255,255,0.02); border:1px solid rgba(200,168,75,0.18); border-radius:10px; padding:14px;">
                    <div class="adm-grid-2" style="margin-bottom:10px;">
                        <div class="adm-field">
                            <label>Nom de la matière</label>
                            <input class="adm-input" id="admMetaName" value="${esc(fresh.name)}">
                        </div>
                        <div class="adm-field">
                            <label>Cycle d'enseignement rattaché</label>
                            <select class="adm-select" id="admMetaBand" data-on-change="ADM.onBandChange(this.value)">
                                <option value="all"${(fresh.band || 'all') === 'all' ? ' selected' : ''}>🌐 Tous niveaux (Collège, Lycée &amp; BTS)</option>
                                <option value="college"${fresh.band === 'college' ? ' selected' : ''}>🏫 Collège uniquement (6e → 3e)</option>
                                <option value="lycee"${fresh.band === 'lycee' ? ' selected' : ''}>🏛️ Lycée &amp; BTS uniquement (2de → Tle / BTS)</option>
                            </select>
                        </div>
                    </div>

                    <!-- NIVEAUX SCOLAIRES AUTORISÉS (CLASSES) -->
                    <div class="adm-field" style="margin-bottom:10px;">
                        <label style="display:flex; justify-content:space-between; align-items:center;">
                            <span>Niveaux d'étude autorisés pour cette matière :</span>
                            <span style="font-size:0.8rem; font-weight:normal; color:var(--muted);">
                                ${effectiveAllowed.length} classe(s) sélectionnée(s)
                            </span>
                        </label>
                        <div class="adm-grade-pills">
                            ${levels.map(l => {
                    const isChecked = effectiveAllowed.includes(l.id);
                    return `<button type="button" class="adm-grade-pill ${isChecked ? 'checked' : ''}" data-id="${esc(l.id)}" data-on-click="ADM.toggleSubjectGrade(this.dataset.id)">
                                    ${isChecked ? '✓' : '○'} ${esc(l.label || l.id)}
                                </button>`;
                }).join('')}
                            <button type="button" class="adm-btn adm-btn-ghost" style="padding:3px 8px; font-size:0.75rem;" data-on-click="ADM.setAllSubjectGrades(true)">Tout cocher</button>
                            <button type="button" class="adm-btn adm-btn-ghost" style="padding:3px 8px; font-size:0.75rem;" data-on-click="ADM.setAllSubjectGrades(false)">Tout décocher</button>
                        </div>
                        <p class="adm-hint" style="margin-top:4px;">Seuls les élèves connectés dans les classes cochées auront accès à cette matière.</p>
                    </div>

                    <!-- FILIÈRES AUTORISÉES & SPÉCIALITÉS (LYCÉE & BTS) -->
                    <div class="adm-field" style="margin-bottom:10px;">
                        <label style="display:flex; justify-content:space-between; align-items:center;">
                            <span>Filières autorisées (Lycée &amp; BTS) :</span>
                            <span style="font-size:0.8rem; font-weight:normal; color:var(--muted);">
                                ${(() => {
                const af = AdminStore.defaultAllowedFilieresForSubject(fresh);
                return af.includes('all') ? 'Toutes les filières' : af.length + ' filière(s) sélectionnée(s)';
            })()}
                            </span>
                        </label>
                        <div class="adm-grade-pills">
                            ${(() => {
                const allFil = AdminStore.getFilieres();
                const af = AdminStore.defaultAllowedFilieresForSubject(fresh);
                const isAll = af.includes('all');
                const allBtn = `<button type="button" class="adm-grade-pill ${isAll ? 'checked' : ''}" data-on-click="ADM.toggleSubjectFiliere('all')">${isAll ? '✓' : '○'} Toutes les filières</button>`;
                const filBtns = allFil.map(f => {
                    const checked = !isAll && af.includes(f.id);
                    return `<button type="button" class="adm-grade-pill ${checked ? 'checked' : ''}" data-id="${esc(f.id)}" data-on-click="ADM.toggleSubjectFiliere(this.dataset.id)">${checked ? '✓' : '○'} ${emoIco(f.icon || 'compass', 14)} ${esc(f.shortLabel || f.label)}</button>`;
                }).join('');
                return allBtn + filBtns;
            })()}
                        </div>
                        <label style="margin-top:8px;">Marquer comme « Spécialité phare » pour :</label>
                        <div class="adm-grade-pills">
                            ${(() => {
                const allFil = AdminStore.getFilieres();
                const specs = Array.isArray(fresh.specialtyFilieres) ? fresh.specialtyFilieres : [];
                return allFil.map(f => {
                    const isSpec = specs.includes(f.id);
                    return `<button type="button" class="adm-grade-pill adm-filiere-pill ${isSpec ? 'checked is-specialty' : ''}" data-id="${esc(f.id)}" data-on-click="ADM.toggleSubjectSpecialty(this.dataset.id)">${isSpec ? ico('starFilled', 13, 'gold') : ico('starEmpty', 13, 'muted')} ${esc(f.shortLabel || f.label)}</button>`;
                }).join('');
            })()}
                        </div>
                        <p class="adm-hint" style="margin-top:4px;">Contrôle dans quelles filières (CIEL, STMG, STI2D, NSI, ST2S, Générale…) cette matière s'affiche et si elle porte le badge Spécialité.</p>
                    </div>

                    <div class="adm-form-row" style="align-items:flex-end; gap:12px; flex-wrap:wrap; margin-bottom:10px;">
                        <div class="adm-field" style="flex:1; min-width:200px;">
                            <label>Illustration / Île officielle</label>
                            <select class="adm-select" id="admMetaIslandSelect" data-on-change="ADM.onSubjectIslandSelect(this.value, 'admMetaIcon', 'admMetaPreview')">
                                <option value="">— Emoji ou URL personnalisée —</option>
                                ${OFFICIAL_ISLANDS.map(isl => `<option value="${esc(isl.value)}"${matchingIsland && matchingIsland.value === isl.value ? ' selected' : ''}>${esc(isl.label)}</option>`).join('')}
                            </select>
                        </div>
                        <div class="adm-field" style="flex:1; min-width:180px;">
                            <label>Icône (URL, fichier ou emoji)</label>
                            <div style="display:flex; gap:6px; align-items:center;">
                                <input class="adm-input" id="admMetaIcon" value="${esc(fresh.island || fresh.icon)}" placeholder="Ex: Image/ile/maths.svg" data-on-input="ADM.updateSubjectIconPreview('admMetaIcon', 'admMetaPreview')">
                                <label class="adm-ico-btn" style="cursor:pointer; display:flex; align-items:center; padding:6px 9px;" title="Charger une image locale (PNG, SVG, WebP, JPG)">
                                    📁<input type="file" accept="image/*" style="display:none;" data-on-change="ADM.handleSubjectImageUpload(this, 'admMetaIcon', 'admMetaPreview')">
                                </label>
                            </div>
                        </div>
                        <div class="adm-field" style="width:auto;">
                            <label style="text-align:center;">Aperçu</label>
                            <div id="admMetaPreview" class="adm-subj-preview">
                                ${renderSubjectIcon(fresh.island || fresh.icon, fresh.name)}
                            </div>
                        </div>
                    </div>

                    <div class="adm-grid-2" style="margin-bottom:10px;">
                        <div class="adm-field">
                            <label>Description pédagogique (optionnelle)</label>
                            <input class="adm-input" id="admMetaDesc" value="${esc(fresh.description || '')}" placeholder="Ex: Notions clés, exercices et défis pour progresser">
                        </div>
                        <div class="adm-field" style="display:flex; align-items:center; gap:8px; margin-top:22px;">
                            <input type="checkbox" id="admMetaEnabled" ${fresh.enabled !== false ? 'checked' : ''} style="width:18px; height:18px; cursor:pointer;">
                            <label for="admMetaEnabled" style="margin:0; cursor:pointer; font-weight:600;">Matière active et visible sur le dashboard élève</label>
                        </div>
                    </div>

                    <div class="adm-toolbar">
                        <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.saveMeta()">💾 Enregistrer les réglages de la matière</button>
                        ${isCustom
                ? `<button type="button" class="adm-btn adm-btn-danger adm-right" data-on-click="ADM.deleteSubject()">Supprimer la matière</button>`
                : `<button type="button" class="adm-btn adm-btn-ghost adm-right" data-on-click="ADM.resetSubject()" title="Retirer toutes les modifications de cette matière">Rétablir l'original</button>`}
                    </div>
                </div>

                <!-- SOUS-ONGLETS DE CONTENU : LEÇONS MANUELLES vs SÉQUENCES & QUESTIONS PAR NIVEAU -->
                <div class="adm-subtabs">
                    <button type="button" class="adm-subtab ${subTab !== 'procedural' ? 'active' : ''}" data-on-click="ADM.setSubjectSubTab('manual')">
                        📝 Leçons manuelles (${lessons.length})
                    </button>
                    <button type="button" class="adm-subtab ${subTab === 'procedural' ? 'active' : ''}" data-on-click="ADM.setSubjectSubTab('procedural')">
                        📚 Séquences &amp; Questions (${seqChapters.length || 1} séq.)
                    </button>
                </div>

                ${subTab === 'manual' ? `
                    <!-- VUE 1 : LEÇONS MANUELLES -->
                    ${editor}
                    <div class="adm-toolbar" style="margin-top:10px; flex-wrap:wrap; gap:8px;">
                        <button type="button" class="adm-btn" data-on-click="ADM.newLesson()">+ Ajouter une leçon (niveau ${lessons.length + 1})</button>
                        ${lessons.length > 1 ? `<button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.sortManualLessons()">🔀 Trier &amp; lier en séquences</button>` : ''}
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.openSubject('')">✕ Fermer la matière</button>
                    </div>
                    ${lessons.length ? `<div class="adm-lesson-preview">${lessons.length} leçon(s) manuelle(s) reliées en séquence — choisissez-en une ou cliquez sur « Trier &amp; lier en séquences ».</div>` : '<div class="adm-empty">Aucune leçon manuelle écrite pour l\'instant.</div>'}
                    ${lessonPicker}
                ` : `
                    <!-- VUE 2 : SÉQUENCES & QUESTIONS TRIÉES ET LIÉES PAR NIVEAU -->
                    <div style="background:rgba(255,255,255,0.02); border:1px solid rgba(95,212,230,0.25); border-radius:10px; padding:14px; margin-top:10px;">
                        <div class="adm-grid-2" style="align-items:center; gap:10px;">
                            <div class="adm-field">
                                <label>Niveau d'étude à prévisualiser :</label>
                                <select class="adm-select" id="admStudyGradeSelect" data-on-change="ADM.changeStudyGrade(this.value)">
                                    ${levels.map(l => `<option value="${esc(l.id)}"${S.studyGrade === l.id ? ' selected' : ''}>${esc(l.label || l.id)} (${l.band === 'lycee' ? 'Lycée / BTS' : 'Collège'})</option>`).join('')}
                                </select>
                            </div>
                            <div class="adm-field">
                                <label>Filtrer par séquence (${seqList.length} séquences liées) :</label>
                                <select class="adm-select" id="admSequenceFilterSelect" data-on-change="ADM.setSequenceFilter(this.value)">
                                    <option value="all"${activeSeqFilter === 'all' ? ' selected' : ''}>📚 Toutes les séquences (${(gradeQuestions.generated || []).length} niveaux)</option>
                                    ${seqList.map(seq => `<option value="${esc(seq.id)}"${activeSeqFilter === seq.id ? ' selected' : ''}>Séquence ${seq.index} — ${esc(seq.title)} (Niv. ${seq.startLevel} → ${seq.endLevel})</option>`).join('')}
                                </select>
                            </div>
                        </div>
                        <div class="adm-toolbar" style="margin-top:10px; flex-wrap:wrap; gap:8px;">
                            <div class="adm-field" style="flex:0 0 auto; min-width:155px; margin:0;">
                                <select class="adm-select" data-on-change="ADM.setProceduralCount(this.value)" title="Nombre de niveaux séquencés">
                                    <option value="30"${procCount === 30 ? ' selected' : ''}>30 niveaux séquencés</option>
                                    <option value="50"${procCount === 50 ? ' selected' : ''}>50 niveaux séquencés</option>
                                    <option value="100"${procCount === 100 ? ' selected' : ''}>100 niveaux complets</option>
                                </select>
                            </div>
                            <span style="font-size:0.88rem; font-weight:700; color:var(--gold-soft);">🎲 Variante n° ${S.questionVariant}</span>
                            <button type="button" class="adm-btn adm-btn-ok" style="white-space:nowrap;" data-on-click="ADM.nextQuestionVariant()">🎲 Autre variante</button>
                            <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.resetQuestionVariant()">🔄 Réinitialiser</button>
                        </div>
                        <p class="adm-hint" style="margin-top:8px;">
                            Les leçons et questions de <b>${esc(fresh.name)}</b> (<b>${esc(S.studyGrade.toUpperCase())}</b>) sont automatiquement <b>triées par séquence officielle</b> et par <b>difficulté croissante (★ → ★★ → ★★★)</b>, reliées du niveau 1 jusqu'au niveau ${procCount}.
                        </p>
                    </div>

                    <div class="adm-procedural-list">
                        ${isCustom ? `
                            <div class="adm-empty">
                                Les matières personnalisées créées par l'enseignant utilisent uniquement vos leçons manuelles.<br>
                                <button type="button" class="adm-btn adm-btn-ok" style="margin-top:10px;" data-on-click="ADM.setSubjectSubTab('manual')">Ajouter une leçon manuelle</button>
                            </div>
                        ` : (needBankLoad
                ? '<div class="adm-note">⏳ Chargement de la banque de questions et des séquences…</div>'
                : (proceduralCards || '<div class="adm-empty">Aucune question disponible pour ce niveau.</div>'))}
                    </div>
                `}
            </div>`;
    }

    function renderTestModal() {
        const q = S.testModalQuestion;
        if (!q) return '';
        const res = S.testModalResult;
        const type = q.type || 'qcm';

        let interactiveHtml = '';
        if (type === 'qcm') {
            const opts = Array.isArray(q.opts) ? q.opts : [];
            interactiveHtml = `
                <div class="adm-test-options" style="display:flex; flex-direction:column; gap:8px; margin:16px 0;">
                    ${opts.map((opt, i) => {
                const sel = S.testModalAnswer === i;
                return `<button type="button" class="adm-btn ${sel ? 'adm-btn-ok' : 'adm-btn-ghost'}" style="text-align:left; justify-content:flex-start;" data-on-click="ADM.selectTestAnswer(${i})">
                            <b style="min-width:24px;">${String.fromCharCode(65 + i)}.</b> ${esc(opt)}
                        </button>`;
            }).join('')}
                </div>`;
        } else if (type === 'vrai_faux') {
            interactiveHtml = `
                <div style="display:flex; gap:12px; margin:16px 0;">
                    <button type="button" class="adm-btn ${S.testModalAnswer === true ? 'adm-btn-ok' : 'adm-btn-ghost'}" style="flex:1;" data-on-click="ADM.selectTestAnswer(true)">
                        ✓ Vrai
                    </button>
                    <button type="button" class="adm-btn ${S.testModalAnswer === false ? 'adm-btn-ok' : 'adm-btn-ghost'}" style="flex:1;" data-on-click="ADM.selectTestAnswer(false)">
                        ✗ Faux
                    </button>
                </div>`;
        } else if (type === 'reponse_courte') {
            interactiveHtml = `
                <div style="margin:16px 0;">
                    <label class="adm-hint" style="display:block; margin-bottom:6px;">Saisissez votre réponse :</label>
                    <input class="adm-input" id="admTestShortInput" value="${esc(S.testModalAnswer || '')}" placeholder="Tapez votre réponse ici..." data-on-input="ADM.setTestTextAnswer(this.value)" style="font-size:1.05rem; padding:10px 14px;">
                </div>`;
        } else if (type === 'texte_a_choix' && Array.isArray(q.choices) && q.choices.length > 0) {
            const text = q.textWithBlanks || q.q || '';
            const curAns = Array.isArray(S.testModalAnswer) ? S.testModalAnswer : q.choices.map(() => '');
            interactiveHtml = `
                <div style="margin:16px 0; font-size:1.05rem; line-height:1.6;">
                    <p style="background:rgba(255,255,255,0.03); padding:10px; border-radius:8px;">${esc(text)}</p>
                    <div style="display:flex; flex-direction:column; gap:8px; margin-top:10px;">
                        ${q.choices.map((opts, idx) => `
                            <div style="display:flex; align-items:center; gap:10px;">
                                <label class="adm-hint" style="min-width:70px;">Trou #${idx + 1} :</label>
                                <select class="adm-select" data-on-change="ADM.setTestBlankChoice(${idx}, this.value)">
                                    <option value="">— Choisir —</option>
                                    ${(Array.isArray(opts) ? opts : [opts]).map(opt => `<option value="${esc(opt)}"${curAns[idx] === opt ? ' selected' : ''}>${esc(opt)}</option>`).join('')}
                                </select>
                            </div>
                        `).join('')}
                    </div>
                </div>`;
        } else if (type === 'texte_a_trous' || type === 'texte_a_choix') {
            const text = q.textWithBlanks || q.q || '';
            interactiveHtml = `
                <div style="margin:16px 0; font-size:1.05rem; line-height:1.6;">
                    <p style="background:rgba(255,255,255,0.03); padding:10px; border-radius:8px;">${esc(text)}</p>
                    <label class="adm-hint" style="display:block; margin:8px 0 4px;">Saisissez les mots choisis (séparés par une virgule) :</label>
                    <input class="adm-input" id="admTestBlanksInput" value="${esc(Array.isArray(S.testModalAnswer) ? S.testModalAnswer.join(', ') : (S.testModalAnswer || ''))}" placeholder="ex: mot1, mot2..." data-on-input="ADM.setTestTextList(this.value)">
                </div>`;
        } else { // drag_and_drop interactif
            const items = Array.isArray(q.items) ? q.items : [];
            const targets = Array.isArray(q.targets) ? q.targets : [];
            const curMap = (S.testModalAnswer && typeof S.testModalAnswer === 'object' && !Array.isArray(S.testModalAnswer))
                ? S.testModalAnswer : {};
            interactiveHtml = `
                <div style="margin:16px 0;">
                    <p class="adm-hint" style="margin-bottom:8px;">Associez chaque élément à sa cible correspondante :</p>
                    <div style="display:flex; flex-direction:column; gap:8px;">
                        ${items.map((it, idx) => `
                            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; align-items:center;">
                                <div style="padding:8px; background:rgba(255,255,255,0.05); border-radius:6px;"><b>${idx + 1}.</b> ${esc(it)}</div>
                                <select class="adm-select" data-item="${esc(it)}" data-on-change="ADM.setTestDragAnswer(this.dataset.item, this.value)">
                                    <option value="">— Sélectionner une cible —</option>
                                    ${targets.map(tg => `<option value="${esc(tg)}"${curMap[it] === tg ? ' selected' : ''}>${esc(tg)}</option>`).join('')}
                                </select>
                            </div>
                        `).join('')}
                    </div>
                </div>`;
        }

        let resultBanner = '';
        if (res) {
            if (res.isCorrect) {
                resultBanner = `
                    <div class="adm-note ok" style="margin-top:14px; border-left-color:var(--green); background:rgba(102,187,106,0.15);">
                        <div style="color:#a5d6a7; font-weight:700; font-size:1.05rem;">🎉 Réponse correcte !</div>
                        ${res.exp ? `<p style="margin:6px 0 0; color:#dcedc8; font-size:0.9rem;">💡 ${esc(res.exp)}</p>` : ''}
                    </div>`;
            } else {
                resultBanner = `
                    <div class="adm-note warn" style="margin-top:14px;">
                        <div style="color:#ffb74d; font-weight:700; font-size:1.05rem;">❌ Réponse incorrecte</div>
                        <p style="margin:6px 0 0; font-size:0.95rem;">Attendu : <b>${esc(res.correctStr || '')}</b></p>
                        ${res.exp ? `<p style="margin:6px 0 0; font-size:0.85rem; color:#8fa1d0;">💡 ${esc(res.exp)}</p>` : ''}
                    </div>`;
            }
        }

        return `
            <div class="adm-modal-backdrop" data-on-click="event.target === this && ADM.closeTestModal()">
                <div class="adm-modal-card">
                    <div class="adm-modal-header">
                        <h3 style="margin:0; display:flex; align-items:center; gap:8px;">
                            🧪 Test interactif de la question
                            <span class="adm-badge adm-badge-type">${esc(typeLabel(type))}</span>
                        </h3>
                        <button type="button" class="adm-ico-btn" data-on-click="ADM.closeTestModal()" title="Fermer">✕</button>
                    </div>
                    <div style="margin-top:14px;">
                        <p style="font-size:1.15rem; font-weight:600; color:#fff; margin-bottom:12px; line-height:1.4;">
                            ${esc(q.q || q.title || 'Question')}
                        </p>
                        ${interactiveHtml}
                        ${resultBanner}
                        <div class="adm-toolbar" style="margin-top:16px; border-top:1px dashed rgba(154,167,216,0.2); padding-top:12px;">
                            <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.submitTestAnswer()">Valider la réponse</button>
                            <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.closeTestModal()">Fermer</button>
                        </div>
                    </div>
                </div>
            </div>`;
    }

    /* ----- Éditeur d'une leçon ----- */

    function renderLessonEditor(lessons, seqChapters = []) {
        const isNew = S.editingLesson === -1;
        const d = S.lessonDraft || { type: 'qcm', title: '', q: '', opts: ['', '', '', ''], correct: 0, exp: '', difficulty: 1 };
        const type = d.type || 'qcm';
        const opts = Array.isArray(d.opts) ? d.opts.slice(0, 4) : ['', '', '', ''];
        while (opts.length < 4) opts.push('');
        const currentSeqId = d.sequenceId || (seqChapters.find(c => d.chapter && c.label.toLowerCase() === String(d.chapter).toLowerCase()) || {}).id || '';
        const currentDiff = Number(d.difficulty) || 1;

        const typeSelect = `
            <div class="adm-form-row" style="gap:10px; flex-wrap:wrap;">
                <div class="adm-field" style="flex:1; min-width:180px;">
                    <label>Type de question</label>
                    <select class="adm-select" id="admF_type" data-on-change="ADM.lessonType(this.value)">
                        ${LESSON_ORDER.map(t => `<option value="${t}"${t === type ? ' selected' : ''}>${typeLabel(t)}</option>`).join('')}
                    </select>
                </div>
                ${seqChapters.length > 0 ? `
                <div class="adm-field" style="flex:2; min-width:220px;">
                    <label>Séquence du programme liée</label>
                    <select class="adm-select" id="admF_sequence">
                        <option value="">— Automatique (selon le contenu) —</option>
                        ${seqChapters.map((ch, idx) => `<option value="${esc(ch.id)}"${currentSeqId === ch.id ? ' selected' : ''}>Séquence ${idx + 1} — ${esc(ch.label)}</option>`).join('')}
                    </select>
                </div>` : ''}
                <div class="adm-field" style="flex:0 0 150px;">
                    <label>Difficulté</label>
                    <select class="adm-select" id="admF_difficulty">
                        <option value="1"${currentDiff === 1 ? ' selected' : ''}>★ Fondamentaux</option>
                        <option value="2"${currentDiff === 2 ? ' selected' : ''}>★★ Application</option>
                        <option value="3"${currentDiff === 3 ? ' selected' : ''}>★★★ Approfondi</option>
                    </select>
                </div>
            </div>`;

        const commonFields = `
            <div class="adm-field"><label>Titre du niveau (facultatif)</label>
                <input class="adm-input" id="admF_title" value="${esc(d.title || '')}" placeholder="Ex: La Révolution française"></div>
            ${typeFields(type, d)}
            <div class="adm-field"><label>Explication (affichée après la réponse)</label>
                <textarea class="adm-textarea" id="admF_exp" rows="2">${esc(d.exp || '')}</textarea></div>`;

        return `
            <div class="adm-editor">
                <h3>${isNew ? '➕ Nouvelle leçon' : '✏️ Modifier la leçon ' + (S.editingLesson + 1)}</h3>
                <div class="adm-form">
                    ${typeSelect}
                    ${commonFields}
                    <div class="adm-error" id="admLessonErr"></div>
                    <div class="adm-toolbar">
                        <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.lessonSave()">💾 Enregistrer la leçon</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.cancelLesson()">Annuler</button>
                    </div>
                </div>
            </div>`;
    }

    function typeFields(type, d) {
        if (type === 'qcm') {
            const rawOpts = Array.isArray(d.opts) && d.opts.length >= 2 ? d.opts.slice(0, 6) : ['', '', '', ''];
            const opts = rawOpts.slice();
            while (opts.length < 4) opts.push('');
            const correct = Number.isInteger(Number(d.correct)) ? Number(d.correct) : 0;
            return `
                <div class="adm-field"><label>Question</label>
                    <textarea class="adm-textarea" id="admF_q" rows="2">${esc(d.q || '')}</textarea></div>
                <div class="adm-field"><label>Réponses proposées (cochez la bonne)</label>
                    ${opts.map((o, i) => `
                        <div class="adm-opt-row" style="margin-bottom:6px;">
                            <input type="radio" name="admF_correct" value="${i}" id="admC${i}" ${i === correct ? 'checked' : ''} title="Bonne réponse" data-on-change="ADM.updateQcmCorrectTag(${i})">
                            <input class="adm-input" id="admF_opt${i}" data-qcm-opt="1" value="${esc(o)}" placeholder="Réponse ${String.fromCharCode(65 + i)}">
                            <span class="adm-correct-tag" id="admCTag${i}" style="${i === correct ? '' : 'display:none;'}">✔ bonne réponse</span>
                        </div>`).join('')}
                </div>`;
        }
        if (type === 'vrai_faux') {
            return `
                <div class="adm-field"><label>Affirmation (vrai ou faux)</label>
                    <textarea class="adm-textarea" id="admF_q" rows="2">${esc(d.q || '')}</textarea></div>
                <div class="adm-field" style="max-width:180px;"><label>Réponse attendue</label>
                    <select class="adm-select" id="admF_vf">
                        <option value="true"${d.correct === true ? ' selected' : ''}>Vrai</option>
                        <option value="false"${d.correct === false ? ' selected' : ''}>Faux</option>
                    </select></div>`;
        }
        if (type === 'reponse_courte') {
            return `
                <div class="adm-field"><label>Question</label>
                    <textarea class="adm-textarea" id="admF_q" rows="2">${esc(d.q || '')}</textarea></div>
                <div class="adm-field"><label>Réponses acceptées (une par ligne)</label>
                    <textarea class="adm-textarea" id="admF_acc" rows="3">${esc((d.accepted || []).join('\n'))}</textarea></div>`;
        }
        if (type === 'texte_a_trous') {
            return `
                <div class="adm-field"><label>Phrase à compléter (chaque trou = ___ )</label>
                    <textarea class="adm-textarea" id="admF_txt" rows="2">${esc(d.textWithBlanks || '')}</textarea></div>
                <div class="adm-field"><label>Réponses des trous (une ligne par trou, alternatives séparées par des virgules)</label>
                    <textarea class="adm-textarea" id="admF_blanks" rows="3">${esc((d.blanks || []).map(b => (b || []).join(', ')).join('\n'))}</textarea></div>`;
        }
        if (type === 'texte_a_choix') {
            return `
                <div class="adm-field"><label>Consigne</label>
                    <input class="adm-input" id="admF_q" value="${esc(d.q || '')}" placeholder="Ex: Complète la phrase avec les bons mots."></div>
                <div class="adm-field"><label>Phrase à compléter (chaque menu déroulant = ___ )</label>
                    <textarea class="adm-textarea" id="admF_txt" rows="2">${esc(d.textWithBlanks || '')}</textarea></div>
                <div class="adm-field"><label>Bonnes réponses attendues (une ligne par trou)</label>
                    <textarea class="adm-textarea" id="admF_blanks" rows="2">${esc((d.blanks || []).map(b => (Array.isArray(b) ? b : [b]).join(', ')).join('\n'))}</textarea></div>
                <div class="adm-field"><label>Choix proposés dans chaque menu (une ligne par trou, options séparées par des virgules)</label>
                    <textarea class="adm-textarea" id="admF_choices" rows="3">${esc((d.choices || []).map(c => (Array.isArray(c) ? c : [c]).join(', ')).join('\n'))}</textarea></div>`;
        }
        // drag_and_drop
        return `
            <div class="adm-field"><label>Consigne</label>
                <textarea class="adm-textarea" id="admF_q" rows="2">${esc(d.q || '')}</textarea></div>
            <div class="adm-grid-2">
                <div class="adm-field"><label>Éléments à associer (un par ligne)</label>
                    <textarea class="adm-textarea" id="admF_items" rows="4">${esc((d.items || []).join('\n'))}</textarea></div>
                <div class="adm-field"><label>Cibles (un par ligne, même ordre)</label>
                    <textarea class="adm-textarea" id="admF_targets" rows="4">${esc((d.targets || []).join('\n'))}</textarea></div>
            </div>
            <p class="adm-hint">Les paires sont formées par position : 1er élément ↔ 1ère cible, etc.</p>`;
    }

    /** Lit le formulaire d'édition et reconstruit la leçon canonique. */
    function readLessonForm() {
        const type = (document.getElementById('admF_type') || {}).value || 'qcm';
        const val = (id) => (document.getElementById(id) || {}).value ?? '';
        const lesson = { type, title: val('admF_title').trim() };
        const seqVal = String(val('admF_sequence') || '').trim();
        if (seqVal) {
            lesson.sequenceId = seqVal;
            const seqEl = document.getElementById('admF_sequence');
            const selectedOpt = seqEl && seqEl.options && seqEl.selectedIndex >= 0 ? seqEl.options[seqEl.selectedIndex] : null;
            if (selectedOpt) {
                const rawLbl = String(selectedOpt.textContent || '').replace(/^Séquence\s+\d+\s*[—-]\s*/i, '').trim();
                if (rawLbl && !rawLbl.startsWith('—')) {
                    lesson.sequenceTitle = rawLbl;
                    lesson.chapter = rawLbl;
                }
                if (seqEl.selectedIndex > 0) lesson.sequenceIndex = seqEl.selectedIndex;
            }
        }
        const diffVal = parseInt(val('admF_difficulty'), 10);
        if (diffVal >= 1 && diffVal <= 3) lesson.difficulty = diffVal;
        if (type === 'qcm') {
            lesson.q = val('admF_q').trim();
            const optInputs = Array.from(document.querySelectorAll('input[data-qcm-opt="1"]'));
            lesson.opts = optInputs.length > 0
                ? optInputs.map(el => String(el.value || '').trim()).filter((v, idx, arr) => v !== '' || idx < 2 || arr.slice(idx + 1).some(Boolean))
                : [0, 1, 2, 3].map(i => val('admF_opt' + i).trim());
            const radio = document.querySelector('input[name="admF_correct"]:checked');
            lesson.correct = radio ? Number(radio.value) : 0;
            lesson.exp = val('admF_exp').trim();
        } else if (type === 'vrai_faux') {
            lesson.q = val('admF_q').trim();
            lesson.correct = val('admF_vf') === 'true';
            lesson.exp = val('admF_exp').trim();
        } else if (type === 'reponse_courte') {
            lesson.q = val('admF_q').trim();
            lesson.accepted = linesToList(val('admF_acc'));
            lesson.exp = val('admF_exp').trim();
        } else if (type === 'texte_a_trous') {
            lesson.textWithBlanks = val('admF_txt').trim();
            lesson.blanks = linesToList(val('admF_blanks')).map(line =>
                line.split(',').map(s => s.trim()).filter(Boolean));
            lesson.exp = val('admF_exp').trim();
        } else if (type === 'texte_a_choix') {
            lesson.q = val('admF_q').trim() || 'Complète la phrase avec les choix proposés.';
            lesson.textWithBlanks = val('admF_txt').trim();
            lesson.blanks = linesToList(val('admF_blanks')).map(line =>
                line.split(',').map(s => s.trim()).filter(Boolean));
            lesson.choices = linesToList(val('admF_choices')).map(line =>
                line.split(',').map(s => s.trim()).filter(Boolean));
            lesson.exp = val('admF_exp').trim();
        } else { // drag_and_drop
            lesson.q = val('admF_q').trim();
            lesson.items = linesToList(val('admF_items'));
            lesson.targets = linesToList(val('admF_targets'));
            const pairs = {};
            lesson.items.forEach((it, i) => { if (lesson.targets[i]) pairs[it] = lesson.targets[i]; });
            lesson.pairs = pairs;
            lesson.exp = val('admF_exp').trim();
        }
        return lesson;
    }

    /* ============================== ONGLET : SUCCÈS ============================== */

    const BADGE_CATEGORY_LABELS = {
        all: '🌟 Tous',
        progression: '🎯 Progression',
        precision: '✨ Précision',
        exploration: '🌐 Exploration',
        maitrise: '🏆 Maîtrise',
        boutique: '🎨 Boutique',
        niveau: '🚀 Niveau & XP',
        economie: '💰 Économie',
        potions: '🧪 Potions',
        matieres: '📚 Matières',
        personnalisation: '✨ Personnalisation',
        quetes: '📋 Quêtes',
    };

    function renderBadges() {
        const cat = S.badgeCategory || 'all';
        const filFilter = S.badgeFiliereFilter || 'all';
        const allBadges = (typeof AdminStore !== 'undefined') ? AdminStore.getBadges() : [];
        const allFilieres = (typeof AdminStore !== 'undefined' && AdminStore.getFilieres) ? AdminStore.getFilieres() : [];

        const matchesFiliere = (b) => {
            if (filFilter === 'all') return true;
            const af = Array.isArray(b.allowedFilieres) && b.allowedFilieres.length ? b.allowedFilieres : ['all'];
            const band = b.band || 'all';
            if (filFilter === 'universal') return band === 'all' && af.includes('all');
            if (filFilter === 'college') return band === 'college';
            return band !== 'college' && af.includes(filFilter) && !af.includes('all');
        };

        const filtered = allBadges.filter(b =>
            (cat === 'all' || (b.category || 'progression') === cat) && matchesFiliere(b)
        );
        const unlockedList = (typeof DB !== 'undefined') ? DB.getBadges() : [];

        const editor = S.editingBadge ? renderBadgeEditor(S.editingBadge) : '';

        const badgeCards = filtered.map(b => {
            const isUnlocked = unlockedList.includes(b.id);
            const scopeLbl = (typeof AdminStore !== 'undefined' && AdminStore.getBadgeScopeLabel)
                ? AdminStore.getBadgeScopeLabel(b)
                : '🌐 Tous';
            return `
                <div class="adm-shop-card ${b.disabled ? 'disabled' : ''}">
                    <div class="adm-shop-card-head">
                        <div class="adm-shop-orb" style="font-size: 1.8rem; background: rgba(200,168,75,0.15);">
                            ${emoIco(b.icon || 'trophy', 26, 'gold')}
                        </div>
                        <div class="adm-shop-meta">
                            <div class="adm-shop-title">
                                <b>${esc(b.name)}</b>
                                <span class="adm-badge adm-badge-type">${esc(BADGE_CATEGORY_LABELS[b.category] || b.category)}</span>
                            </div>
                            <div class="adm-shop-cost" style="font-size:0.85rem; color:#8fa1d0;">ID: <code>${esc(b.id)}</code></div>
                            <span class="adm-badge-filiere-tag">${esc(scopeLbl)}</span>
                        </div>
                    </div>
                    <p class="adm-shop-desc">${esc(b.desc || 'Aucune description')}</p>
                    <div class="adm-shop-actions">
                        <button type="button" class="adm-btn ${isUnlocked ? 'adm-btn-ok' : 'adm-btn-ghost'}" style="padding:4px 10px; font-size:0.85rem;" data-id="${esc(b.id)}" data-on-click="ADM.toggleBadgeUnlock(this.dataset.id)">
                            ${isUnlocked ? ico('check', 14, 'emerald') + ' Débloqué (Test)' : ico('lock', 14, 'muted') + ' Verrouillé'}
                        </button>
                        <div class="adm-row-actions">
                            <button type="button" class="adm-ico-btn" title="Modifier" data-id="${esc(b.id)}" data-on-click="ADM.editBadge(this.dataset.id)">${ico('edit', 14)} Modifier</button>
                            <button type="button" class="adm-ico-btn danger" title="Supprimer" data-id="${esc(b.id)}" data-on-click="ADM.deleteBadge(this.dataset.id)">${ico('close', 14, 'danger')}</button>
                        </div>
                    </div>
                </div>`;
        }).join('');

        return `
            <div class="adm-card">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">🏆 Gestion des Succès &amp; Badges <small>${filtered.length}/${allBadges.length} affiché(s)</small></h2>
                    <div class="adm-right" style="display:flex; gap:8px; flex-wrap:wrap;">
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.importBuiltInToSql('badges')">🚀 Importer succès JS → SQL</button>
                        <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.newBadge()">+ Ajouter un succès</button>
                    </div>
                </div>
                <p class="adm-hint">Pilotez chaque succès et sa <b>filière cible</b> (CIEL, STMG, STI2D, NSI, ST2S, Générale, Collège ou Universel). Les élèves ne voient par défaut que les succès de leur filière, avec un bouton « Tout voir » sur leur tableau de bord.</p>

                <!-- Filtres par Filière -->
                <div class="adm-shop-filter-tabs" style="margin-bottom:8px;">
                    <button type="button" class="adm-shop-filter-btn ${filFilter === 'all' ? 'active' : ''}" data-on-click="ADM.setBadgeFiliereFilter('all')">👁️ Toutes filières (${allBadges.length})</button>
                    <button type="button" class="adm-shop-filter-btn ${filFilter === 'universal' ? 'active' : ''}" data-on-click="ADM.setBadgeFiliereFilter('universal')">🌐 Universels</button>
                    <button type="button" class="adm-shop-filter-btn ${filFilter === 'college' ? 'active' : ''}" data-on-click="ADM.setBadgeFiliereFilter('college')">🏫 Collège</button>
                    ${allFilieres.map(f => {
            const cnt = allBadges.filter(b => b.band !== 'college' && Array.isArray(b.allowedFilieres) && b.allowedFilieres.includes(f.id) && !b.allowedFilieres.includes('all')).length;
            return `<button type="button" class="adm-shop-filter-btn ${filFilter === f.id ? 'active' : ''}" data-id="${esc(f.id)}" data-on-click="ADM.setBadgeFiliereFilter(this.dataset.id)">${emoIco(f.icon || 'compass', 14)} ${esc(f.shortLabel || f.label)} (${cnt})</button>`;
        }).join('')}
                </div>

                <!-- Filtres par Catégorie -->
                <div class="adm-shop-filter-tabs">
                    ${Object.keys(BADGE_CATEGORY_LABELS).map(k => `
                        <button type="button" class="adm-shop-filter-btn ${cat === k ? 'active' : ''}" data-on-click="ADM.setBadgeCategory('${k}')">
                            ${BADGE_CATEGORY_LABELS[k]} (${k === 'all' ? allBadges.filter(matchesFiliere).length : allBadges.filter(i => (i.category || 'progression') === k && matchesFiliere(i)).length})
                        </button>
                    `).join('')}
                </div>

                ${editor}

                <div class="adm-shop-grid">
                    ${badgeCards || '<div class="adm-empty" style="grid-column: 1/-1;">Aucun succès ne correspond à ces filtres.</div>'}
                </div>

                <div class="adm-toolbar" style="margin-top:20px; border-top: 1px dashed rgba(154,167,216,0.2); padding-top: 14px; display:flex; gap:10px; flex-wrap:wrap;">
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.unlockAllBadges()">✨ Tout débloquer (test compte)</button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.resetUserBadges()">🔒 Réinitialiser mes succès</button>
                    <button type="button" class="adm-btn adm-btn-danger adm-right" data-on-click="ADM.resetBadgesCatalog()">🔄 Rétablir le catalogue de succès par défaut</button>
                </div>
            </div>`;
    }

    function renderBadgeEditor(badge) {
        const isNew = Boolean(badge._isNew);
        const allFilieres = (typeof AdminStore !== 'undefined' && AdminStore.getFilieres) ? AdminStore.getFilieres() : [];
        const curFil = Array.isArray(badge.allowedFilieres) && badge.allowedFilieres.length ? badge.allowedFilieres : ['all'];
        const isAllFil = curFil.includes('all');
        const curBand = badge.band || 'all';

        return `
            <div class="adm-editor" style="margin: 16px 0;">
                <h3>${isNew ? '➕ Nouveau succès' : '✏️ Modifier le succès « ' + esc(badge.name) + ' »'}</h3>
                <div class="adm-form">
                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label>Identifiant unique (slug)</label>
                            <input class="adm-input" id="admBadgeId" value="${esc(badge.id || '')}" ${isNew ? '' : 'readonly'} placeholder="ex: mon_succes">
                        </div>
                        <div class="adm-field">
                            <label>Nom du succès</label>
                            <input class="adm-input" id="admBadgeName" value="${esc(badge.name || '')}" placeholder="ex: Maître des Quiz">
                        </div>
                    </div>

                    <div class="adm-grid-3">
                        <div class="adm-field">
                            <label>Icône / Émoji</label>
                            <input class="adm-input" id="admBadgeIcon" value="${esc(badge.icon || '🏆')}" placeholder="ex: 🏆 ou 🎯" style="max-width:120px;">
                        </div>
                        <div class="adm-field">
                            <label>Catégorie</label>
                            <select class="adm-select" id="admBadgeCat">
                                ${Object.keys(BADGE_CATEGORY_LABELS).filter(k => k !== 'all').map(k => `
                                    <option value="${k}" ${(badge.category || 'progression') === k ? 'selected' : ''}>${BADGE_CATEGORY_LABELS[k]}</option>
                                `).join('')}
                            </select>
                        </div>
                        <div class="adm-field">
                            <label>Cycle scolaire cible</label>
                            <select class="adm-select" id="admBadgeBand">
                                <option value="all"${curBand === 'all' ? ' selected' : ''}>🌐 Tous cycles (Collège, Lycée &amp; BTS)</option>
                                <option value="college"${curBand === 'college' ? ' selected' : ''}>🏫 Collège uniquement (6e → 3e)</option>
                                <option value="lycee"${curBand === 'lycee' ? ' selected' : ''}>🏛️ Lycée &amp; BTS uniquement</option>
                            </select>
                        </div>
                    </div>

                    <div class="adm-field">
                        <label>Filières visibles (Lycée &amp; BTS)</label>
                        <div class="adm-grade-pills" id="admBadgeFilieresWrap">
                            <button type="button" class="adm-grade-pill ${isAllFil ? 'checked' : ''}" data-on-click="ADM.toggleEditBadgeFiliere('all')">${isAllFil ? '✓' : '○'} 🌐 Toutes les filières</button>
                            ${allFilieres.map(f => {
            const checked = !isAllFil && curFil.includes(f.id);
            return `<button type="button" class="adm-grade-pill ${checked ? 'checked' : ''}" data-id="${esc(f.id)}" data-on-click="ADM.toggleEditBadgeFiliere(this.dataset.id)">${checked ? '✓' : '○'} ${emoIco(f.icon || 'compass', 14)} ${esc(f.shortLabel || f.label)}</button>`;
        }).join('')}
                        </div>
                        <span class="adm-hint">Ex : cochez uniquement « CIEL » pour que les élèves STSS ou STMG ne voient pas ce succès par défaut.</span>
                    </div>

                    <div class="adm-field">
                        <label>Description (condition montrée au joueur)</label>
                        <input class="adm-input" id="admBadgeDesc" value="${esc(badge.desc || '')}" placeholder="ex: Réussis 10 quiz sans faire d'erreur.">
                    </div>

                    <div class="adm-field">
                        <label>Condition technique (évaluée automatiquement)</label>
                        <input class="adm-input" id="admBadgeCond" value="${esc(badge.condition || '')}" placeholder="ex: cyberLevel >= 5, stmgLevel >= 5, totalCompleted >= 10, streakCount >= 5">
                        <span class="adm-hint">Variables disponibles : <code>totalCompleted</code>, <code>playerLevel</code>, <code>coins</code>, <code>streakCount</code>, <code>comboCount</code>, <code>mathsLevel</code>, <code>cyberLevel</code>, <code>reseauxLevel</code>, <code>electroniqueLevel</code>, <code>stmgLevel</code>, <code>sti2dLevel</code>, <code>stssLevel</code>, <code>nsiLevel</code>, <code>hggspLevel</code>, <code>&lt;idMatiere&gt;Level</code>…</span>
                    </div>

                    <div class="adm-form-actions" style="margin-top:14px; display:flex; gap:10px;">
                        <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.saveBadge()">💾 Enregistrer le succès</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.cancelBadgeEdit()">Annuler</button>
                    </div>
                </div>
            </div>`;
    }

    /* ============================== ONGLET : BOUTIQUE ============================== */

    const SHOP_CATEGORY_LABELS = {
        all: '🌟 Tous',
        aura: '🔮 Auras & Halos',
        avatar: '👤 Personnages',
        title: '📜 Titres',
        theme: '🎨 Thèmes',
        booster: '⚡ Boosters',
    };

    function renderShop() {
        const cat = S.shopCategory || 'all';
        const allItems = (typeof AdminStore !== 'undefined') ? AdminStore.getShopItems() : [];
        const catCounts = { all: allItems.length };
        for (let i = 0; i < allItems.length; i++) {
            const c = allItems[i].category;
            catCounts[c] = (catCounts[c] || 0) + 1;
        }
        const filtered = cat === 'all' ? allItems : allItems.filter(it => it.category === cat);

        const editor = S.editingShopItem ? renderShopItemEditor(S.editingShopItem) : '';

        const itemCards = filtered.map((item) => {
            const safeColor = safeHex(item.color, '#c8a84b');
            const safeImg = isSafeImgUrl(item.img) ? item.img.trim() : '';
            const itemCost = Math.max(0, Number(item.cost) || 0);
            return `
                <div class="adm-shop-card ${item.disabled ? 'disabled' : ''}">
                    <div class="adm-shop-card-head">
                        <div class="adm-shop-orb" style="--sc:${safeColor}">
                            ${safeImg ? `<img src="${esc(safeImg)}" alt="" loading="lazy" decoding="async">` : emoIco(item.icon || 'sparkle', 22, 'gold')}
                        </div>
                        <div class="adm-shop-meta">
                            <div class="adm-shop-title">
                                <b>${esc(item.name)}</b>
                                <span class="adm-badge adm-badge-type">${esc(SHOP_CATEGORY_LABELS[item.category] || item.category)}</span>
                            </div>
                            <div class="adm-shop-cost">${ico('coin', 14, 'gold')} ${itemCost === 0 ? 'Offert' : itemCost + ' pièces'}</div>
                        </div>
                    </div>
                    <p class="adm-shop-desc">${esc(item.desc || 'Aucune description')}</p>
                    <div class="adm-shop-actions">
                        <span class="adm-badge ${item.disabled ? 'adm-badge-admin' : 'adm-badge-eleve'}">${item.disabled ? 'Désactivé' : 'Actif'}</span>
                        <div class="adm-row-actions">
                            <button type="button" class="adm-ico-btn" title="Modifier" data-id="${esc(item.id)}" data-on-click="ADM.editShopItem(this.dataset.id)">${ico('edit', 14)} Modifier</button>
                            <button type="button" class="adm-ico-btn danger" title="Supprimer" data-id="${esc(item.id)}" data-on-click="ADM.deleteShopItem(this.dataset.id)">${ico('close', 14, 'danger')}</button>
                        </div>
                    </div>
                </div>`;
        }).join('');

        return `
            <div class="adm-card">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">🛍️ Gestion de la Boutique <small>${allItems.length} article(s)</small></h2>
                    <button type="button" class="adm-btn adm-btn-ok adm-right" data-on-click="ADM.newShopItem()">+ Ajouter un article</button>
                </div>
                <p class="adm-hint">Personnalisez les prix, l'apparence et ajoutez de nouveaux articles (Halos, Avatars, Titres, Thèmes, Boosters) pour motiver les élèves.</p>

                <!-- Filtres de catégories -->
                <div class="adm-shop-filter-tabs">
                    ${Object.keys(SHOP_CATEGORY_LABELS).map(k => `
                        <button type="button" class="adm-shop-filter-btn ${cat === k ? 'active' : ''}" data-on-click="ADM.setShopCategory('${k}')">
                            ${SHOP_CATEGORY_LABELS[k]} (${catCounts[k] || 0})
                        </button>
                    `).join('')}
                </div>

                ${editor}

                <div class="adm-shop-grid">
                    ${itemCards || '<div class="adm-empty" style="grid-column: 1/-1;">Aucun article dans cette catégorie.</div>'}
                </div>

                <div class="adm-toolbar" style="margin-top:20px; border-top: 1px dashed rgba(154,167,216,0.2); padding-top: 14px;">
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.resetShopItems()">🔄 Rétablir la boutique par défaut</button>
                </div>
            </div>`;
    }

    /** Libellé du champ couleur selon la catégorie de l'article. */
    function shopColorLabel(category) {
        return ({
            aura: 'Couleur du halo / aura (Hex)',
            avatar: 'Couleur d\'accent du personnage (Hex)',
            title: 'Couleur du titre (Hex)',
            theme: 'Couleur principale du thème : accent, fond et boutons (Hex)',
            booster: 'Couleur du booster (Hex)',
        })[category] || 'Couleur (Hex)';
    }

    /** Aperçu visuel d'un article, identique à sa carte dans la boutique du jeu. */
    function shopPreviewVisual(category, color, img, name) {
        const c = safeHex(color, '#c8a84b');
        if (isSafeImgUrl(img)) {
            return `<div class="adm-shop-orb" style="--sc:${c}; width:50px; height:50px; margin:0;"><img src="${esc(String(img).trim())}" alt="" loading="lazy" decoding="async"></div>`;
        }
        if (category === 'title') {
            return `<div style="color:${c}; border:1px dashed ${c}88; background:rgba(0,0,0,0.3); border-radius:4px; padding:8px 10px; font-weight:700; font-size:13px;">${esc(name || 'Titre')}</div>`;
        }
        if (category === 'theme') {
            return `<div style="display:flex; gap:6px; padding:10px; background:rgba(0,0,0,0.3); border-radius:6px;">
                <span style="width:16px; height:16px; border-radius:50%; background:${c}; box-shadow:0 0 6px ${c};"></span>
                <span style="width:16px; height:16px; border-radius:50%; background:${c}55;"></span>
                <span style="width:16px; height:16px; border-radius:50%; background:#000;"></span></div>`;
        }
        if (category === 'booster') {
            return `<div style="width:48px; height:48px; border-radius:50%; display:flex; align-items:center; justify-content:center; color:${c}; background:radial-gradient(circle, ${c}44, rgba(0,0,0,0.5)); border:1px solid ${c};">${ico('bolt', 22)}</div>`;
        }
        return `<div class="adm-shop-orb" style="--sc:${c}; width:50px; height:50px; margin:0;"><span>${ico('sparkle', 20, 'gold')}</span></div>`;
    }

    function renderShopItemEditor(item) {
        const isNew = Boolean(item._isNew);
        return `
            <div class="adm-editor" style="margin: 16px 0;">
                <h3>${isNew ? '➕ Nouvel article de boutique' : '✏️ Modifier l\'article « ' + esc(item.name) + ' »'}</h3>
                <div class="adm-form">
                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label>Identifiant unique (slug)</label>
                            <input class="adm-input" id="admShopId" value="${esc(item.id || '')}" ${isNew ? '' : 'readonly'} placeholder="ex: super-halo">
                        </div>
                        <div class="adm-field">
                            <label>Nom affiché</label>
                            <input class="adm-input" id="admShopName" value="${esc(item.name || '')}" placeholder="ex: Dragon Flamboyant" data-on-input="ADM.updateShopPreview()">
                        </div>
                    </div>

                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label>Catégorie</label>
                            <select class="adm-select" id="admShopCategory" data-on-change="ADM.updateShopPreview()">
                                <option value="aura" ${item.category === 'aura' ? 'selected' : ''}>🔮 Aura / Halo</option>
                                <option value="avatar" ${item.category === 'avatar' ? 'selected' : ''}>👤 Personnage / Avatar</option>
                                <option value="title" ${item.category === 'title' ? 'selected' : ''}>📜 Titre honorifique</option>
                                <option value="theme" ${item.category === 'theme' ? 'selected' : ''}>🎨 Thème & Effet</option>
                                <option value="booster" ${item.category === 'booster' ? 'selected' : ''}>⚡ Booster d'XP / Bouclier</option>
                            </select>
                        </div>
                        <div class="adm-field">
                            <label>Prix (en pièces d'or)</label>
                            <input class="adm-input" type="number" id="admShopCost" min="0" value="${Number(item.cost ?? 50) || 0}" placeholder="0 = Offert" data-on-input="ADM.updateShopPreview()">
                        </div>
                    </div>

                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label id="admShopColorLabel">${esc(shopColorLabel(item.category))}</label>
                            <div style="display:flex; gap:8px;">
                                <input class="adm-input" type="color" id="admShopColorPicker" value="${safeHex(item.color, '#c8a84b')}" style="width:50px; padding:2px; height:38px; cursor:pointer;" data-on-change="ADM.syncShopColor(this.value, false)">
                                <input class="adm-input" id="admShopColor" value="${esc(safeHex(item.color, '#c8a84b'))}" placeholder="#4fd8c4" data-on-input="ADM.syncShopColor(this.value, true)">
                            </div>
                        </div>
                        <div class="adm-field">
                            <label>Chemin de l'image (pour avatar, optionnel)</label>
                            <input class="adm-input" id="admShopImg" value="${esc(item.img || '')}" placeholder="ex: Image/personnages/lovelace.svg" data-on-input="ADM.updateShopPreview()">
                        </div>
                    </div>

                    <div class="adm-field">
                        <label>Description & Effet en jeu</label>
                        <textarea class="adm-textarea" id="admShopDesc" rows="2" placeholder="Description de l'article visible dans la boutique...">${esc(item.desc || '')}</textarea>
                    </div>

                    <div class="adm-field" style="max-width:260px;">
                        <label class="checkbox-container" style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                            <input type="checkbox" id="admShopDisabled" ${item.disabled ? 'checked' : ''}>
                            <span style="font-size:14px; color:var(--ink);">Désactiver cet article</span>
                        </label>
                    </div>

                    <!-- Live preview card -->
                    <div style="margin: 10px 0; padding: 12px; background: rgba(7,11,26,0.5); border-radius: 10px; border: 1px dashed rgba(200,168,75,0.3);">
                        <div style="font-size:12px; color:var(--muted); margin-bottom:6px; text-transform:uppercase;">Aperçu dans la boutique :</div>
                        <div id="admShopLivePreview" style="display:inline-flex; align-items:center; gap:14px; background: rgba(13,19,48,0.9); padding:12px 18px; border-radius:12px; border:1px solid rgba(200,168,75,0.4);">
                            <div id="admPreviewVisual">${shopPreviewVisual(item.category, item.color, item.img, item.name)}</div>
                            <div>
                                <div id="admPreviewTitle" style="font-weight:700; color:#fff;">${esc(item.name || 'Nom de l\'article')}</div>
                                <div id="admPreviewCost" style="font-size:12px; color:var(--gold);">${ico('coin', 13, 'gold')} ${(Number(item.cost) || 0) === 0 ? 'Offert' : (Number(item.cost) || 50) + ' pièces'}</div>
                            </div>
                        </div>
                    </div>

                    <div class="adm-error" id="admShopErr"></div>
                    <div class="adm-toolbar">
                        <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.saveShopItem()">💾 Enregistrer l'article</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.cancelShopItem()">Annuler</button>
                    </div>
                </div>
            </div>`;
    }

    /* ============================== ONGLET : RÉCOMPENSES ============================== */

    function renderRewards() {
        const r = (typeof AdminStore !== 'undefined') ? AdminStore.getRewardsConfig() : { xpBase: 15, coinsBase: 10, chronoBonusMaxXp: 15, dailyChestCoins: 50, firstTryBonusXp: 10, questRewardMultiplier: 1 };

        return `
            <div class="adm-card">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">🎁 Gestion des Récompenses & de l'Économie</h2>
                    <div class="adm-right" style="display:flex; gap:8px; flex-wrap:wrap;">
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.importBuiltInToSql('rules')">🚀 Importer règles JS → SQL</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.tab('system_sql')">🧩 Convertisseur JS → SQL</button>
                    </div>
                </div>
                <p class="adm-hint">Réglez la générosité des gains en XP, en pièces et les bonus accordés aux élèves pour chaque action de jeu.</p>

                <div class="adm-card" style="border-color: rgba(95,212,230,0.35); margin-top: 14px;">
                    <h3 style="font-family:'Cinzel',serif; font-size:15px; color:var(--cyan); margin-bottom:12px;">🎯 Récompenses de base des Quiz</h3>
                    <div class="adm-form">
                        <div class="adm-grid-2">
                            <div class="adm-field">
                                <label>XP de base par niveau réussi</label>
                                <input class="adm-input" type="number" id="admRwXpBase" min="1" max="500" value="${r.xpBase}">
                                <span class="adm-hint">Par défaut : 15 XP.</span>
                            </div>
                            <div class="adm-field">
                                <label>Pièces gagnées par niveau réussi</label>
                                <input class="adm-input" type="number" id="admRwCoinsBase" min="0" max="500" value="${r.coinsBase}">
                                <span class="adm-hint">Par défaut : 10 pièces.</span>
                            </div>
                        </div>
                        <div class="adm-grid-2">
                            <div class="adm-field">
                                <label>Bonus max Mode Défi Chronométré (XP)</label>
                                <input class="adm-input" type="number" id="admRwChronoXp" min="0" max="5000" value="${r.chronoBonusMaxXp}">
                                <span class="adm-hint">Calculé au prorata des secondes restantes (0s → 0 XP, chrono plein → max XP).</span>
                            </div>
                            <div class="adm-field">
                                <label>Bonus premier coup sans faute (XP)</label>
                                <input class="adm-input" type="number" id="admRwFirstTryXp" min="0" max="5000" value="${r.firstTryBonusXp}">
                                <span class="adm-hint">Bonus accordé si la bonne réponse est trouvée dès le premier essai.</span>
                            </div>
                        </div>
                        <div class="adm-grid-2">
                            <div class="adm-field">
                                <label>Pièces de départ (nouveau compte)</label>
                                <input class="adm-input" type="number" id="admRwStartingCoins" min="0" max="5000" value="${r.startingCoins ?? 30}">
                                <span class="adm-hint">Solde initial offert à l'inscription d'un nouvel élève (défaut : 30 pièces).</span>
                            </div>
                            <div class="adm-field">
                                <label>XP requis par niveau de joueur</label>
                                <input class="adm-input" type="number" id="admRwXpPerLevel" min="20" max="2000" value="${r.xpPerPlayerLevel ?? 100}">
                                <span class="adm-hint">Palier d'XP pour monter de niveau sur le profil (défaut : 100 XP).</span>
                            </div>
                        </div>
                        <div class="adm-grid-2">
                            <div class="adm-field">
                                <label>Plafond du multiplicateur de Combo (×1.0 à ×5.0)</label>
                                <input class="adm-input" type="number" step="0.1" min="1.0" max="5.0" id="admRwComboMax" value="${r.comboMultiplierMax ?? 2.5}">
                                <span class="adm-hint">Par défaut : ×2.5 (mettre 1.0 pour désactiver le bonus de combo).</span>
                            </div>
                            <div class="adm-field">
                                <label>Bonus du booster Sablier Temporel (secondes)</label>
                                <input class="adm-input" type="number" min="5" max="120" id="admRwExtraTimeSec" value="${r.extraTimeBonusSeconds ?? 15}">
                                <span class="adm-hint">Secondes ajoutées au chrono lors de l'utilisation du Sablier (défaut : +15s).</span>
                            </div>
                        </div>
                    </div>
                </div>

                <div class="adm-card" style="border-color: rgba(200,168,75,0.35); margin-top: 16px;">
                    <h3 style="font-family:'Cinzel',serif; font-size:15px; color:var(--gold-soft); margin-bottom:12px;">📜 Quêtes Quotidiennes &amp; Coffre Bonus</h3>
                    <div class="adm-form">
                        <div class="adm-grid-3">
                            <div class="adm-field">
                                <label>Pièces du coffre bonus quotidien</label>
                                <input class="adm-input" type="number" id="admRwDailyChest" min="0" max="10000" value="${r.dailyChestCoins}">
                                <span class="adm-hint">Débloqué quand toutes les quêtes du jour sont réclamées.</span>
                            </div>
                            <div class="adm-field">
                                <label>Multiplicateur des récompenses de quêtes</label>
                                <input class="adm-input" type="number" step="0.1" min="0.1" max="20" id="admRwQuestMult" value="${r.questRewardMultiplier}">
                                <span class="adm-hint">Ex: 1.5 pour +50% sur toutes les quêtes journalières.</span>
                            </div>
                            <div class="adm-field">
                                <label>Nombre de quêtes tirées par jour</label>
                                <input class="adm-input" type="number" min="1" max="6" id="admRwDailyCount" value="${r.dailyQuestsCount ?? 3}">
                                <span class="adm-hint">En plus de la quête quotidienne de connexion (défaut : 3).</span>
                            </div>
                        </div>
                        <div class="adm-grid-2">
                            <div class="adm-field">
                                <label>Quête de connexion : XP offerts</label>
                                <input class="adm-input" type="number" min="0" max="500" id="admRwLoginXp" value="${r.loginQuestXp ?? 10}">
                                <span class="adm-hint">Par défaut : 10 XP.</span>
                            </div>
                            <div class="adm-field">
                                <label>Quête de connexion : Pièces offertes</label>
                                <input class="adm-input" type="number" min="0" max="500" id="admRwLoginCoins" value="${r.loginQuestCoins ?? 5}">
                                <span class="adm-hint">Par défaut : 5 pièces.</span>
                            </div>
                        </div>
                    </div>
                </div>

                <div class="adm-toolbar" style="margin-top:16px;">
                    <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.rewardsSave()">💾 Enregistrer les récompenses</button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.rewardsReset()">Rétablir les valeurs par défaut</button>
                </div>

                <!-- Éditeur complet du Pool de Quêtes Quotidiennes -->
                <div class="adm-card" style="border-color: rgba(95,212,230,0.35); margin-top: 16px;">
                    <div class="adm-toolbar">
                        <h3 style="font-family:'Cinzel',serif; font-size:15px; color:var(--cyan); margin:0;">📋 Pool des Quêtes Quotidiennes (${(S.questsDraft || AdminStore.getQuestPool()).length})</h3>
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.refreshTodayQuests()">🔄 Régénérer les quêtes du jour</button>
                    </div>
                    <p class="adm-hint" style="margin:6px 0 10px;">Personnalisez les missions tirées chaque matin à minuit (3 types distincts tirés + la quête de connexion).</p>
                    ${(() => {
                if (!S.questsDraft) S.questsDraft = AdminStore.getQuestPool();
                const qList = S.questsDraft;
                return `
                        <div class="adm-table-wrap">
                            <table class="adm-table">
                                <thead>
                                    <tr>
                                        <th>Icône</th>
                                        <th>Titre</th>
                                        <th>Type</th>
                                        <th>Objectif</th>
                                        <th>XP</th>
                                        <th>Pièces</th>
                                        <th>Active</th>
                                        <th></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${qList.map((q, qi) => `
                                        <tr style="${q.enabled === false ? 'opacity:0.55;' : ''}">
                                            <td style="width:62px;"><input class="adm-input" value="${esc(q.icon || '🎯')}" style="text-align:center;" data-on-input="ADM.qField(${qi},'icon',this.value)"></td>
                                            <td><input class="adm-input" value="${esc(q.title)}" data-on-input="ADM.qField(${qi},'title',this.value)"></td>
                                            <td>
                                                <select class="adm-select" data-on-change="ADM.qField(${qi},'type',this.value)">
                                                    <option value="xp"${q.type === 'xp' ? ' selected' : ''}>⚡ XP gagnée</option>
                                                    <option value="levels"${q.type === 'levels' ? ' selected' : ''}>🏝️ Niveaux réussis</option>
                                                    <option value="perfect"${q.type === 'perfect' ? ' selected' : ''}>⭐ Score 3 étoiles</option>
                                                    <option value="firstTry"${q.type === 'firstTry' ? ' selected' : ''}>🎯 1er coup juste</option>
                                                </select>
                                            </td>
                                            <td style="width:82px;"><input class="adm-input" type="number" min="1" max="500" value="${q.target}" data-on-input="ADM.qField(${qi},'target',this.value)"></td>
                                            <td style="width:76px;"><input class="adm-input" type="number" min="0" max="500" value="${q.xp}" data-on-input="ADM.qField(${qi},'xp',this.value)"></td>
                                            <td style="width:76px;"><input class="adm-input" type="number" min="0" max="500" value="${q.coins}" data-on-input="ADM.qField(${qi},'coins',this.value)"></td>
                                            <td style="text-align:center;"><input type="checkbox" ${q.enabled !== false ? 'checked' : ''} style="width:18px;height:18px;cursor:pointer;" data-on-change="ADM.qField(${qi},'enabled',this.checked)"></td>
                                            <td><button type="button" class="adm-ico-btn danger" ${qList.length <= 1 ? 'disabled' : ''} data-on-click="ADM.qDelete(${qi})" title="Supprimer">🗑</button></td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>
                        <div class="adm-toolbar" style="margin-top:12px;">
                            <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.qAdd()">+ Ajouter une quête</button>
                            <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.questsSave()">💾 Enregistrer le pool de quêtes</button>
                            <button type="button" class="adm-btn adm-btn-danger adm-right" data-on-click="ADM.questsReset()">Rétablir les quêtes par défaut</button>
                        </div>`;
            })()}
                </div>

                <!-- Outil de crédit rapide pour tests de la boutique -->
                <div class="adm-card" style="border-color: rgba(102,187,106,0.35); margin-top: 16px;">
                    <h3 style="font-family:'Cinzel',serif; font-size:15px; color:var(--green); margin-bottom:8px;">💰 Outil de test de l'Économie (Portefeuille Local)</h3>
                    <p class="adm-hint" style="margin-bottom:12px;">Ajoutez des pièces ou de l'XP sur cet appareil pour tester immédiatement les achats en boutique.</p>
                    <div class="adm-toolbar">
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.grantPlayerReward(0, 100)">+100 Pièces 🪙</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.grantPlayerReward(0, 500)">+500 Pièces 🪙</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.grantPlayerReward(100, 0)">+100 XP ⚡</button>
                        <button type="button" class="adm-btn adm-btn-danger adm-right" data-on-click="ADM.grantPlayerReward(0, 0, true)">Réinitialiser à 30 pièces & 0 XP</button>
                    </div>
                </div>

                <!-- Catalogue dynamique des Succès / Badges -->
                <div class="adm-card" style="margin-top: 16px;">
                    <h3 style="font-family:'Cinzel',serif; font-size:15px; color:var(--gold-soft); margin-bottom:8px;">🏆 Succès &amp; Badges Disponibles (${(typeof AdminStore !== 'undefined' && AdminStore.getBadges) ? AdminStore.getBadges().length : 0})</h3>
                    <div class="adm-table-wrap">
                        <table class="adm-table">
                            <thead><tr><th>Icône</th><th>Nom du Succès</th><th>Portée / Filière</th><th>Description / Condition</th></tr></thead>
                            <tbody>
                                ${((typeof AdminStore !== 'undefined' && AdminStore.getBadges) ? AdminStore.getBadges() : []).map(b => `
                                    <tr>
                                        <td>${esc(b.icon || '🏆')}</td>
                                        <td><b>${esc(b.name)}</b></td>
                                        <td><span class="adm-badge adm-badge-type">${esc(AdminStore.getBadgeScopeLabel ? AdminStore.getBadgeScopeLabel(b) : '🌐 Tous')}</span></td>
                                        <td>${esc(b.desc || b.condition || '')}</td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>`;
    }

    /* ============================== ONGLET : MEMBRES ============================== */

    function renderMembers() {
        const me = DB.getCurrentUser();
        const levels = AdminStore.getLevels();
        const filieres = AdminStore.getFilieres();

        const rows = S.members.map(m => {
            const isMe = me && m.email === me.email;
            const curNiv = m.niveau || '6eme';
            const filApplicable = AdminStore.isFiliereApplicable(curNiv);
            const memberFilieres = filApplicable && typeof AdminStore.getFilieresForNiveau === 'function'
                ? AdminStore.getFilieresForNiveau(curNiv)
                : filieres;
            const curFil = filApplicable && typeof AdminStore.resolveFiliereForNiveau === 'function'
                ? AdminStore.resolveFiliereForNiveau(m.filiere || 'generale', curNiv)
                : (m.filiere || 'generale');
            const isSuspended = m.statut === 'suspendu';
            return `
                <tr${isSuspended ? ' style="opacity:0.72;"' : ''}>
                    <td>
                        <b>${esc(m.username)}</b> ${isMe ? '<span class="adm-badge adm-badge-you">vous</span>' : ''} ${isSuspended ? '<span class="adm-badge" style="background:rgba(239,68,68,0.2);color:#fca5a5;">⏸ Suspendu</span>' : ''}
                        <div style="font-size:0.78rem; color:var(--muted);">${esc(m.email)}</div>
                    </td>
                    <td>
                        <select class="adm-select adm-member-inline-select" data-email="${esc(m.email)}" data-on-change="ADM.setMemberGrade(this.dataset.email, this.value)" title="Classe de cet élève">
                            ${levels.map(l => `<option value="${esc(l.id)}"${curNiv === l.id ? ' selected' : ''}>${esc(l.label)}</option>`).join('')}
                        </select>
                    </td>
                    <td>
                        ${filApplicable ? `
                        <select class="adm-select adm-member-inline-select" data-email="${esc(m.email)}" data-on-change="ADM.setMemberFiliere(this.dataset.email, this.value)" title="Filière de cet élève (filtrée selon sa classe)">
                            ${memberFilieres.map(f => `<option value="${esc(f.id)}"${curFil === f.id ? ' selected' : ''}>${esc(f.shortLabel || f.label)}</option>`).join('')}
                        </select>` : '<span class="adm-hint">Collège</span>'}
                    </td>
                    <td style="white-space:nowrap; font-size:0.86rem;">
                        <div>${ico('bolt', 13, 'cyan')} <b>${Number(m.xp) || 0}</b> XP · ${ico('coin', 13, 'gold')} <b>${Number(m.coins ?? 30) || 0}</b></div>
                        <div style="color:var(--muted); font-size:0.78rem;">${ico('trophy', 12, 'gold')} ${Number(m.badgesCount) || 0} succès · ${fmtDate(m.created)}</div>
                    </td>
                    <td>
                        <select class="adm-select adm-member-inline-select" ${isMe ? 'disabled title="Vous ne pouvez pas changer votre propre rôle"' : ''}
                            data-email="${esc(m.email)}" data-on-change="ADM.setRole(this.dataset.email, this.value)">
                            <option value="eleve"${m.role === 'eleve' || !m.role ? ' selected' : ''}>Élève</option>
                            <option value="enseignant"${m.role === 'enseignant' ? ' selected' : ''}>Enseignant</option>
                            <option value="admin"${m.role === 'admin' ? ' selected' : ''}>Administrateur</option>
                        </select>
                    </td>
                    <td>
                        <div class="adm-row-actions">
                            <button type="button" class="adm-btn adm-btn-ghost adm-btn-sm" style="padding:4px 9px; font-size:0.78rem;" title="Modifier progression, suivi, succès, boosters et inventaire (hors données personnelles)" data-email="${esc(m.email)}" data-on-click="ADM.openMemberGameData(this.dataset.email)">📊 Progression</button>
                            <button type="button" class="adm-ico-btn" title="Offrir +100 pièces & +50 XP" data-email="${esc(m.email)}" data-on-click="ADM.bonusMember(this.dataset.email)">${ico('gift', 14, 'gold')}</button>
                            <button type="button" class="adm-ico-btn" title="Changer le pseudo" data-email="${esc(m.email)}" data-name="${esc(m.username)}" data-on-click="ADM.renameMember(this.dataset.email, this.dataset.name)">${ico('edit', 14)}</button>
                            <button type="button" class="adm-ico-btn" title="Réinitialiser le mot de passe" data-email="${esc(m.email)}" data-on-click="ADM.resetPass(this.dataset.email)">${ico('key', 14, 'cyan')}</button>
                            <button type="button" class="adm-ico-btn" title="Générer un mot de passe temporaire (usage unique)" ${isMe ? 'disabled' : ''} data-email="${esc(m.email)}" data-on-click="ADM.issueTempPassword(this.dataset.email)">🎫</button>
                            <button type="button" class="adm-ico-btn" title="${isSuspended ? 'Réactiver le compte' : 'Suspendre temporairement le compte'}" ${isMe ? 'disabled' : ''} data-email="${esc(m.email)}" data-susp="${isSuspended ? '0' : '1'}" data-on-click="ADM.toggleSuspendMember(this.dataset.email, this.dataset.susp === '1')">${isSuspended ? '▶' : '⏸'}</button>
                            <button type="button" class="adm-ico-btn" title="Déconnecter tous ses appareils (« rester connecté » révoqué)" ${isMe ? 'disabled' : ''} data-email="${esc(m.email)}" data-on-click="ADM.revokeMemberSessions(this.dataset.email)">📴</button>
                            <button type="button" class="adm-ico-btn" title="Réinitialiser la progression" data-email="${esc(m.email)}" data-name="${esc(m.username)}" data-on-click="ADM.resetMemberProgress(this.dataset.email, this.dataset.name)">${ico('refresh', 14)}</button>
                            <button type="button" class="adm-ico-btn danger" title="Supprimer le compte" ${isMe ? 'disabled' : ''} data-email="${esc(m.email)}" data-name="${esc(m.username)}" data-on-click="ADM.deleteMember(this.dataset.email, this.dataset.name)">${ico('close', 14, 'danger')}</button>
                        </div>
                    </td>
                </tr>`;
        }).join('');

        return `
            <div class="adm-card">
                <h2>👥 Membres <small>${S.members.length} compte(s) — pilotage classe, filière, rôles &amp; suspension</small></h2>
                <div class="adm-note">
                    Pilotez ici la <b>classe</b>, la <b>filière</b>, le <b>rôle</b> (Élève, Enseignant, Administrateur), la <b>suspension temporaire</b>, les <b>mots de passe temporaires</b> et le <b>passage d'année</b>.
                </div>
                <div class="adm-card" style="border-color:rgba(200,168,75,.35);">
                    <h3 style="font-family:'Cinzel',serif; font-size:14px; color:var(--gold-soft); margin-bottom:10px;">➕ Créer un compte</h3>
                    <div class="adm-form">
                        <div class="adm-form-row">
                            <div class="adm-field"><label for="admNewEmail">E-mail</label><input class="adm-input" id="admNewEmail" name="new_member_email" type="email" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="eleve@ecole.fr"></div>
                            <div class="adm-field"><label for="admNewPseudo">Pseudo</label><input class="adm-input" id="admNewPseudo" name="new_member_pseudo" type="text" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="Camille"></div>
                            <div class="adm-field"><label for="admNewPass">Mot de passe (6 min.)</label><input class="adm-input" id="admNewPass" name="new_member_password" type="password" autocomplete="new-password" data-lpignore="true" data-1p-ignore="true" data-bwignore="true"></div>
                            <div class="adm-field" style="max-width:170px;"><label>Rôle</label>
                                <select class="adm-select" id="admNewRole">
                                    <option value="eleve">Élève</option>
                                    <option value="enseignant">Enseignant</option>
                                    <option value="admin">Administrateur</option>
                                </select></div>
                        </div>
                        <div><button type="button" class="adm-btn" data-on-click="ADM.addMember()">Créer le compte</button></div>
                    </div>
                </div>
                <div class="adm-card" style="margin-top:12px;">
                    <h3 style="font-family:'Cinzel',serif; font-size:14px; color:var(--cyan); margin-bottom:10px;">🎓 Passage de classe en fin d'année (par lot)</h3>
                    <div class="adm-grid-3">
                        <select class="adm-select" id="admPromoFrom">${levels.map(l => `<option value="${esc(l.id)}">Depuis : ${esc(l.label)}</option>`).join('')}</select>
                        <select class="adm-select" id="admPromoTo">${levels.map((l, idx) => `<option value="${esc(l.id)}"${idx === 1 ? ' selected' : ''}>Vers : ${esc(l.label)}</option>`).join('')}</select>
                        <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.promoteLevelBatch()">Promouvoir tous les élèves</button>
                    </div>
                </div>
                <div class="adm-table-wrap" style="margin-top:14px;">
                    <table class="adm-table">
                        <thead><tr><th>Élève / E-mail</th><th>Classe</th><th>Filière</th><th>Progression</th><th>Rôle</th><th>Actions</th></tr></thead>
                        <tbody>${rows || '<tr><td colspan="6" class="adm-empty">Aucun compte pour l\'instant.</td></tr>'}</tbody>
                    </table>
                </div>
            </div>`;
    }

    /* ============================== ONGLET : RÉGLAGES ============================== */

    function renderSettings() {
        const siteCfg = (typeof AdminStore !== 'undefined') ? AdminStore.getSiteConfig() : {};
        const aiCfg = (typeof AdminStore !== 'undefined') ? AdminStore.getAiConfig() : {};
        const levels = (typeof AdminStore !== 'undefined' && AdminStore.getLevels) ? AdminStore.getLevels() : [];
        const filieres = (typeof AdminStore !== 'undefined' && AdminStore.getFilieres) ? AdminStore.getFilieres() : [];
        const shopThemes = (typeof AdminStore !== 'undefined' && AdminStore.getShopItems)
            ? AdminStore.getShopItems().filter(i => i.category === 'theme')
            : [{ id: 'default', name: '🌌 Thème Astral (Origine)' }];
        const localPersonas = Array.isArray(aiCfg.localPersonas) ? aiCfg.localPersonas : [];
        const defBright = siteCfg.defaultBtnBrightness != null ? siteCfg.defaultBtnBrightness : 80;

        return `
            <nav class="adm-jump-bar" aria-label="Accès rapide aux réglages">
                <span class="adm-jump-label">Aller à :</span>
                <a class="adm-jump-chip" href="#admSecGeneral">⚙️ Général</a>
                <a class="adm-jump-chip" href="#admSecAi">🤖 Pool IA</a>
                <a class="adm-jump-chip" href="#admSecBackup">🗄️ Import / Export</a>
                <a class="adm-jump-chip" href="#admSecPin">🔑 Verrouillage &amp; PIN</a>
                <a class="adm-jump-chip is-highlight" href="#admTotpRoot">📱 Double auth (2FA)</a>
                <a class="adm-jump-chip" href="#admSecDanger">☢️ Zone sensible</a>
            </nav>

            ${renderSiteGateCard()}

            <div class="adm-card" id="admSecGeneral">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">${ico('settings', 18, 'gold')} Configuration Générale &amp; Pilotage Intégral de l'Interface Client</h2>
                    <span class="adm-badge adm-badge-system">v1.30.0</span>
                </div>
                <p class="adm-hint">Pilotez ici l'intégralité de l'interface client : identité, textes, parcours par défaut, chronomètre, anti-triche 3★, verrouillage collège, bouton Quitter, apparence par défaut, modules actifs et mode examen.</p>

                <div class="adm-form" style="margin-top:14px;">
                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label>Nom de la plateforme / Titre du site</label>
                            <input class="adm-input" id="admSiteTitle" value="${esc(siteCfg.title || 'EDUQUEST')}" placeholder="EDUQUEST">
                        </div>
                        <div class="adm-field">
                            <label>Slogan (Tagline)</label>
                            <input class="adm-input" id="admSiteTagline" value="${esc(siteCfg.tagline || 'Le jeu de révision Collège, Lycée & BTS')}" placeholder="Le jeu de révision Collège, Lycée & BTS">
                        </div>
                    </div>

                    <div class="adm-field">
                        <label>Annonce d'accueil / Message d'information (affiché sur l'accueil &amp; le dashboard)</label>
                        <input class="adm-input" id="admSiteAnnouncement" value="${esc(siteCfg.announcement || '')}" placeholder="Ex: Bienvenue pour la rentrée ! Nouveaux quiz CIEL & STMG disponibles.">
                    </div>

                    <div class="adm-grid-3">
                        <div class="adm-field">
                            <label>Titre écran de sortie (Quitter)</label>
                            <input class="adm-input" id="admSiteExitTitle" value="${esc(siteCfg.exitTitle || "✨ Merci d'avoir joué à notre jeu ! ✨")}">
                        </div>
                        <div class="adm-field">
                            <label>Sous-titre écran de sortie</label>
                            <input class="adm-input" id="admSiteExitSubtitle" value="${esc(siteCfg.exitSubtitle || 'À bientôt pour de nouvelles aventures !')}">
                        </div>
                        <div class="adm-field">
                            <label>Pied de page du Dashboard</label>
                            <input class="adm-input" id="admSiteDashFooter" value="${esc(siteCfg.dashboardFooterNote || 'EDUQUEST — Contenus alignés sur les programmes officiels.')}">
                        </div>
                    </div>

                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label>Classe par défaut des nouveaux élèves</label>
                            <select class="adm-select" id="admSiteDefaultNiveau" data-on-change="ADM.onSettingsDefaultNiveauChange(this.value)">
                                ${levels.map(l => `<option value="${esc(l.id)}"${(siteCfg.defaultNiveau || '6eme') === l.id ? ' selected' : ''}>🎓 ${esc(l.label)}</option>`).join('')}
                            </select>
                        </div>
                        <div class="adm-field">
                            <label>Filière par défaut (Lycée &amp; BTS)</label>
                            ${(() => {
                const defNiv = siteCfg.defaultNiveau || '6eme';
                const filOpts = (AdminStore.isFiliereApplicable(defNiv) && typeof AdminStore.getFilieresForNiveau === 'function')
                    ? AdminStore.getFilieresForNiveau(defNiv)
                    : filieres;
                const defFil = (AdminStore.isFiliereApplicable(defNiv) && typeof AdminStore.resolveFiliereForNiveau === 'function')
                    ? AdminStore.resolveFiliereForNiveau(siteCfg.defaultFiliere || 'generale', defNiv)
                    : (siteCfg.defaultFiliere || 'generale');
                return `<select class="adm-select" id="admSiteDefaultFiliere">
                                    ${filOpts.map(f => `<option value="${esc(f.id)}"${defFil === f.id ? ' selected' : ''}>${esc(f.icon || '🧭')} ${esc(f.label)}</option>`).join('')}
                                </select>`;
            })()}
                        </div>
                    </div>

                    <div class="adm-grid-3">
                        <div class="adm-field">
                            <label>Chronomètre de quiz (secondes)</label>
                            <input class="adm-input" type="number" id="admSiteTimer" min="5" max="600" value="${siteCfg.quizTimerSeconds || 45}">
                        </div>
                        <div class="adm-field">
                            <label>Seuil alerte urgente chrono (secondes)</label>
                            <input class="adm-input" type="number" id="admSiteChronoUrgent" min="2" max="60" value="${siteCfg.chronoUrgentSeconds ?? 5}">
                        </div>
                        <div class="adm-field">
                            <label>Durée des sessions de jeu (jours)</label>
                            <input class="adm-input" type="number" id="admSiteSessionDays" min="1" max="365" value="${siteCfg.sessionDurationDays ?? 30}">
                            <span class="adm-hint">Durée maximale « rester connecté », comptée depuis la connexion (jamais prolongée) : il faut ensuite se reconnecter.</span>
                        </div>
                    </div>

                    <div class="adm-grid-3">
                        <div class="adm-field">
                            <label>Multiplicateur global d'XP</label>
                            <input class="adm-input" type="number" step="0.1" min="0.1" max="20" id="admSiteXpMult" value="${siteCfg.xpMultiplier || 1}">
                        </div>
                        <div class="adm-field">
                            <label>Multiplicateur global de pièces 🪙</label>
                            <input class="adm-input" type="number" step="0.1" min="0.1" max="20" id="admSiteCoinMult" value="${siteCfg.coinMultiplier || 1}">
                        </div>
                        <div class="adm-field">
                            <label>Longueur min. mot de passe élève</label>
                            <input class="adm-input" type="number" id="admSiteMinPwLen" min="6" max="64" value="${siteCfg.minPasswordLength ?? 8}">
                            <span class="adm-hint">Nouveaux mots de passe uniquement (6 à 64, 8 par défaut) ; les mots de passe courants sont toujours refusés.</span>
                        </div>
                    </div>

                    <div class="adm-grid-3">
                        <div class="adm-field">
                            <label>Essais connexion max (par 15 min)</label>
                            <input class="adm-input" type="number" id="admSiteLoginMax" min="3" max="30" value="${siteCfg.loginMaxAttempts ?? 8}">
                        </div>
                        <div class="adm-field">
                            <label>Plafond anti-triche XP / synchro</label>
                            <input class="adm-input" type="number" id="admSiteMaxXpDelta" min="500" max="100000" step="100" value="${siteCfg.maxXpDeltaPerSync ?? 2500}">
                        </div>
                        <div class="adm-field">
                            <label>Plafond anti-triche Pièces / synchro</label>
                            <input class="adm-input" type="number" id="admSiteMaxCoinsDelta" min="200" max="100000" step="100" value="${siteCfg.maxCoinsDeltaPerSync ?? 1500}">
                        </div>
                    </div>

                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label>Validité du mot de passe initial d'un compte créé par un enseignant (jours)</label>
                            <input class="adm-input" type="number" id="admSiteInitialPwDays" min="1" max="365" value="${siteCfg.initialPasswordTtlDays ?? 30}">
                            <span class="adm-hint">Compte créé par un enseignant, éventuellement bien avant le premier cours : 1 à 365 jours, 30 par défaut.</span>
                        </div>
                        <div class="adm-field">
                            <label>Durée maximale absolue de « rester connecté » (jours)</label>
                            <input class="adm-input" type="number" id="admSiteSessionAbsDays" min="30" max="730" value="${siteCfg.sessionAbsoluteMaxDays ?? 365}">
                            <span class="adm-hint">La session se prolonge à chaque usage (durée ci-dessus), mais ne dépasse jamais ce plafond depuis la connexion (30 à 730 jours, 365 par défaut).</span>
                        </div>
                    </div>
                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label>Validité d'un mot de passe temporaire (heures)</label>
                            <input class="adm-input" type="number" id="admSiteTempPwTtl" min="1" max="720" value="${siteCfg.tempPasswordTtlHours ?? 72}">
                            <span class="adm-hint">Mot de passe généré par un enseignant ou un administrateur : passé ce délai sans changement, la connexion est refusée et il faut en demander un nouveau (1 à 720 h, 72 h par défaut).</span>
                        </div>
                        <div class="adm-field">
                            <label>Ajout d'élèves existants par e-mail</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteTeacherEmailConsent" ${siteCfg.teacherEmailAddRequiresConsent !== false ? 'checked' : ''}> 🔐 Les ajouts par e-mail par un enseignant exigent l'acceptation de l'élève</label>
                            <span class="adm-hint">Recommandé (élèves mineurs). Activé : l'élève reçoit une invitation à accepter ou refuser ; l'enseignant ne voit aucune donnée avant. Le code de classe, les comptes créés par l'enseignant et les ajouts par un administrateur restent immédiats.</span>
                        </div>
                    </div>

                    <h3 style="margin:18px 0 8px;">🔒 Données personnelles, conservation et quotas</h3>
                    <div class="adm-grid-3">
                        <div class="adm-field">
                            <label>Conservation des journaux de sécurité (jours)</label>
                            <input class="adm-input" type="number" id="admSiteLogDays" min="30" max="730" value="${siteCfg.logRetentionDays ?? 365}">
                            <span class="adm-hint">Connexions et audit : 30 à 730 jours (365 par défaut). Purge automatique ; aperçu et lancement manuel dans Logs &amp; Sécurité.</span>
                        </div>
                        <div class="adm-field">
                            <label>Adresses IP des journaux</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteLogTruncIp" ${siteCfg.logTruncateIp !== false ? 'checked' : ''}> ✂️ Tronquer les nouvelles IP (IPv4 /24, IPv6 /48)</label>
                            <span class="adm-hint">Recommandé. Ne modifie pas les lignes déjà enregistrées.</span>
                        </div>
                        <div class="adm-field">
                            <label>Purge des comptes élèves inactifs (mois)</label>
                            <input class="adm-input" type="number" id="admSiteInactiveMonths" min="0" max="120" value="${siteCfg.inactiveStudentPurgeMonths ?? 0}">
                            <span class="adm-hint">0 = jamais (défaut). Sinon, un compte ÉLÈVE sans aucune activité depuis N mois (6 minimum) est supprimé définitivement. Jamais les enseignants ni les administrateurs.</span>
                        </div>
                    </div>
                    <div class="adm-grid-3">
                        <div class="adm-field">
                            <label>Conservation des messages enseignants (jours)</label>
                            <input class="adm-input" type="number" id="admSiteMsgDays" min="0" max="3650" value="${siteCfg.teacherMessageRetentionDays ?? 0}">
                            <span class="adm-hint">0 = illimitée (défaut) ; sinon 30 jours minimum.</span>
                        </div>
                        <div class="adm-field">
                            <label>Plafond journalier d'XP par compte</label>
                            <input class="adm-input" type="number" id="admSiteMaxXpDay" min="1000" max="1000000" step="1000" value="${siteCfg.maxXpPerDay ?? 20000}">
                            <span class="adm-hint">En plus du plafond par synchronisation. Valeur généreuse : un vrai joueur ne l'atteint pas.</span>
                        </div>
                        <div class="adm-field">
                            <label>Plafond journalier de pièces par compte</label>
                            <input class="adm-input" type="number" id="admSiteMaxCoinsDay" min="500" max="1000000" step="500" value="${siteCfg.maxCoinsPerDay ?? 10000}">
                        </div>
                    </div>
                    <div class="adm-grid-3">
                        <div class="adm-field">
                            <label>Quota IA global par jour</label>
                            <input class="adm-input" type="number" id="admSiteAiQuota" min="0" max="100000" step="100" value="${siteCfg.aiDailyGlobalQuota ?? 2000}">
                            <span class="adm-hint">Questions générées par l'IA / n8n pour l'ensemble des élèves (0 = illimité). Les administrateurs ne sont pas limités.</span>
                        </div>
                        <div class="adm-field">
                            <label>Échecs de connexion max par IP (15 min)</label>
                            <input class="adm-input" type="number" id="admSiteLoginMaxIp" min="30" max="1000" value="${siteCfg.loginMaxPerIp ?? 100}">
                            <span class="adm-hint">À relever pour un établissement dont tous les élèves partagent une même adresse IP.</span>
                        </div>
                        <div class="adm-field">
                            <label>Inscriptions max par IP et par heure</label>
                            <input class="adm-input" type="number" id="admSiteRegMaxIp" min="1" max="500" value="${siteCfg.registerMaxPerIpPerHour ?? 30}">
                        </div>
                    </div>

                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label>Volume des effets sonores par défaut (%)</label>
                            <input class="adm-input" type="range" id="admSiteSfxVol" min="0" max="100" value="${Math.round((siteCfg.sfxVolume ?? 0.6) * 100)}" data-on-input="EQ.setText('admSiteSfxVal', this.value + '%')">
                            <span id="admSiteSfxVal" class="adm-hint">${Math.round((siteCfg.sfxVolume ?? 0.6) * 100)}%</span>
                        </div>
                        <div class="adm-field">
                            <label>Volume de la musique d'ambiance par défaut (%)</label>
                            <input class="adm-input" type="range" id="admSiteMusVol" min="0" max="100" value="${Math.round((siteCfg.musicVolume ?? 0.35) * 100)}" data-on-input="EQ.setText('admSiteMusVal', this.value + '%')">
                            <span id="admSiteMusVal" class="adm-hint">${Math.round((siteCfg.musicVolume ?? 0.35) * 100)}%</span>
                        </div>
                    </div>

                    <div class="adm-field">
                        <label>Activation des modules, règles de jeu &amp; comportements de l'interface client</label>
                        <div class="adm-feature-grid">
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteAllowReg" ${siteCfg.allowRegistration !== false ? 'checked' : ''}> 👥 Autoriser l'auto-inscription</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteAllowGuest" ${siteCfg.allowGuestMode !== false ? 'checked' : ''}> 👤 Autoriser le mode Invité (sans compte)</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteAllowClassSwitch" ${siteCfg.allowClassSwitch !== false ? 'checked' : ''}> 🎓 Autoriser les élèves à changer de classe / filière</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteAllowClassJoin" ${siteCfg.allowClassJoin !== false ? 'checked' : ''}> 🏫 Autoriser de rejoindre une classe par code</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteAllowReporting" ${siteCfg.allowQuestionReporting !== false ? 'checked' : ''}> 🚩 Autoriser le signalement de questions</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteSoundDef" ${siteCfg.soundEnabledByDefault !== false ? 'checked' : ''}> 🔊 Son actif à la 1ère visite</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteShowAudioBtn" ${siteCfg.showAudioToggleButton !== false ? 'checked' : ''}> 🎛️ Bouton flottant Audio 🔊/🔇</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteEnableShop" ${siteCfg.enableShop !== false ? 'checked' : ''}> 🛍️ Activer la Boutique</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteEnableBoosters" ${siteCfg.enableBoosters !== false ? 'checked' : ''}> 🧪 Autoriser les boosters / potions en quiz</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteEnableQuests" ${siteCfg.enableQuests !== false ? 'checked' : ''}> 📋 Activer les Missions du jour</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteEnableBadges" ${siteCfg.enableBadges !== false ? 'checked' : ''}> 🏆 Activer les Succès</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteEnableChrono" ${siteCfg.enableChrono !== false ? 'checked' : ''}> ⏱️ Autoriser le Mode Chrono</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteChronoDef" ${siteCfg.chronoEnabledByDefault !== false ? 'checked' : ''}> ⏱️ Chrono activé par défaut</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteShowHints" ${siteCfg.showHintsInQuiz !== false ? 'checked' : ''}> 💡 Indices actifs dans les quiz</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteShowExplanations" ${siteCfg.showExplanationsAfterAnswer !== false ? 'checked' : ''}> 📖 Afficher les explications après réponse</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteShowStreakCombo" ${siteCfg.showStreakAndCombo !== false ? 'checked' : ''}> 🔥 Afficher Série (Streak) &amp; Combo</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteStrictStars" ${siteCfg.strictStarsAntiCheat !== false ? 'checked' : ''}> 🛡️ Anti-triche 3★ strict (même en rejeu)</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteStrictCollege" ${siteCfg.strictCollegeSubjects !== false ? 'checked' : ''}> 🎓 Verrou strict Collège (bloquer SES/Philo)</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteHideGradeQuiz" ${siteCfg.hideGradeDuringQuiz !== false ? 'checked' : ''}> 🔒 Masquer la classe pendant un quiz</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteExpulsion" ${siteCfg.showExpulsionTransition !== false ? 'checked' : ''}> 🧭 Transition animée d'expulsion</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteConfirmQuit" ${siteCfg.confirmBeforeQuit !== false ? 'checked' : ''}> ❓ Confirmation avant Quitter</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteLogoutQuit" ${siteCfg.logoutOnQuit !== false ? 'checked' : ''}> 🚪 Déconnecter la session sur Quitter</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteEnableParticles" ${siteCfg.enableParticlesByDefault !== false ? 'checked' : ''}> ✨ Particules actives par défaut</label>
                            <label class="adm-feature-toggle"><input type="checkbox" id="admSiteEnableConfetti" ${siteCfg.enableConfetti !== false ? 'checked' : ''}> 🎉 Confettis de célébration</label>
                        </div>
                    </div>

                    <!-- Pilotage Apparence Client par défaut & verrouillage -->
                    <div class="adm-card" style="border-color: rgba(168,85,247,0.3); margin: 8px 0;">
                        <div class="adm-toolbar" style="margin-bottom:8px;">
                            <h3 style="font-family:'Cinzel',serif; font-size:14px; color:#d8b4fe; margin:0;">🎨 Apparence Client par Défaut &amp; Verrouillage</h3>
                            <label class="adm-feature-toggle" style="padding:4px 10px;">
                                <input type="checkbox" id="admSiteAllowClientApp" ${siteCfg.allowClientAppearance !== false ? 'checked' : ''}>
                                Autoriser les élèves à modifier l'apparence (Options)
                            </label>
                        </div>
                        <p class="adm-hint" style="margin-bottom:10px;">Si vous décochez l'autorisation ci-dessus, tous les clients héritent automatiquement et strictement de l'apparence définie ci-dessous.</p>
                        <div class="adm-grid-3">
                            <div class="adm-field">
                                <label>Thème visuel par défaut</label>
                                <select class="adm-select" id="admSiteDefTheme">
                                    ${shopThemes.map(t => `<option value="${esc(t.id)}"${(siteCfg.defaultTheme || 'default') === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}
                                </select>
                            </div>
                            <div class="adm-field">
                                <label>Préréglage interface par défaut</label>
                                <select class="adm-select" id="admSiteDefUiPreset">
                                    <option value="default"${(siteCfg.defaultUiPreset || 'default') === 'default' ? ' selected' : ''}>Thème actif (Défaut)</option>
                                    <option value="custom"${siteCfg.defaultUiPreset && siteCfg.defaultUiPreset !== 'default' ? ' selected' : ''}>Couleur personnalisée ci-contre</option>
                                </select>
                            </div>
                            <div class="adm-field">
                                <label>Préréglage boutons par défaut</label>
                                <select class="adm-select" id="admSiteDefBtnPreset">
                                    <option value="default"${(siteCfg.defaultBtnPreset || 'default') === 'default' ? ' selected' : ''}>Acier nocturne (Défaut)</option>
                                    <option value="custom"${siteCfg.defaultBtnPreset && siteCfg.defaultBtnPreset !== 'default' ? ' selected' : ''}>Couleur personnalisée ci-contre</option>
                                </select>
                            </div>
                        </div>
                        <div class="adm-grid-3" style="margin-top:8px;">
                            <div class="adm-field">
                                <label>Couleur interface / Accent</label>
                                <div style="display:flex; gap:8px; align-items:center;">
                                    <input type="color" id="admSiteDefUiColor" value="${esc(siteCfg.defaultUiColor || '#0d1f3a')}" title="Teinte d'arrière-plan">
                                    <input type="color" id="admSiteDefUiAccent" value="${esc(siteCfg.defaultUiAccent || '#c8a84b')}" title="Couleur d'accent">
                                </div>
                            </div>
                            <div class="adm-field">
                                <label>Couleur des boutons</label>
                                <input type="color" id="admSiteDefBtnColor" value="${esc(siteCfg.defaultBtnColor || '#24354f')}">
                            </div>
                            <div class="adm-field">
                                <label>Luminosité des boutons par défaut (%)</label>
                                <input class="adm-input" type="range" id="admSiteDefBtnBright" min="45" max="110" value="${defBright}" data-on-input="EQ.setText('admSiteDefBtnBrightVal', this.value + '%')">
                                <span id="admSiteDefBtnBrightVal" class="adm-hint">${defBright}%</span>
                            </div>
                        </div>
                    </div>

                    <div class="adm-grid-2" style="background:rgba(200,168,75,0.06); border:1px solid rgba(200,168,75,0.24); border-radius:10px; padding:12px;">
                        <label class="adm-feature-toggle" style="border:none; background:transparent; padding:0;">
                            <input type="checkbox" id="admSiteMaintMode" ${siteCfg.maintenanceMode ? 'checked' : ''}>
                            ⚠️ Activer le bandeau Maintenance / Mode Examen
                        </label>
                        <div class="adm-field">
                            <label>Message du bandeau Maintenance / Examen</label>
                            <input class="adm-input" id="admSiteMaintMsg" value="${esc(siteCfg.maintenanceMessage || '')}" placeholder="Ex: Session d'évaluation en cours — mode révision encadré.">
                        </div>
                    </div>

                    <div class="adm-toolbar" style="margin-top:14px;">
                        <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.saveSiteSettings()">💾 Enregistrer la configuration du site</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.resetSiteSettings()">Rétablir les valeurs de jeu par défaut</button>
                    </div>
                </div>
            </div>

            ${window.EduAdminTeacherPolicy ? window.EduAdminTeacherPolicy.renderShell() : ''}

            <div class="adm-card" id="admSecAi">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">🤖 Pool Multi-IA, Mode Adaptatif &amp; Personas Locales</h2>
                    <span class="adm-badge adm-badge-type">${(aiCfg.providers || []).filter(p => p.enabled !== false).length} API + ${localPersonas.filter(p => p.enabled !== false).length} personas</span>
                </div>
                <p class="adm-hint">Configurez un <b>lot de plusieurs IA externes</b> (Workflow <b>n8n</b>, OpenAI/Mistral/Groq/Ollama, Google Gemini) et/ou pilotez le <b>lot de personas IA pédagogiques locales</b> (Athéna, Socrate, Chronos, Da Vinci, Turing) utilisées en mode secours hors-ligne ou en repli adaptatif sans répétition.</p>

                <div class="adm-form" style="margin-top:14px;">
                    <div class="adm-grid-2">
                        <div class="adm-field" style="display:flex; align-items:center; gap:8px;">
                            <input type="checkbox" id="admAiAdaptive" ${aiCfg.adaptiveMode !== false ? 'checked' : ''} style="width:18px; height:18px; cursor:pointer;">
                            <label for="admAiAdaptive" style="margin:0; cursor:pointer;">Activer l'adaptation dynamique (Consolidation / Standard / Défi +)</label>
                        </div>
                        <div class="adm-field">
                            <label>Stratégie de sélection dans le pool Multi-IA</label>
                            <select class="adm-select" id="admAiStrategy">
                                <option value="random"${(aiCfg.selectionStrategy || 'random') === 'random' ? ' selected' : ''}>🎲 Aléatoire pondéré par question (recommandé)</option>
                                <option value="round_robin"${aiCfg.selectionStrategy === 'round_robin' ? ' selected' : ''}>🔄 Rotation circulaire (Round-Robin)</option>
                            </select>
                        </div>
                    </div>

                    <div class="adm-feature-grid" style="margin-bottom:10px;">
                        <label class="adm-feature-toggle"><input type="checkbox" id="admAiLocalPersonas" ${aiCfg.enableLocalPersonas !== false ? 'checked' : ''}> 🎭 Activer les personas IA locales (mode autonome / repli)</label>
                        <label class="adm-feature-toggle"><input type="checkbox" id="admAiShowBadge" ${aiCfg.showAiBadgeInQuiz !== false ? 'checked' : ''}> 🏷️ Afficher le badge IA / Moteur adaptatif dans les quiz</label>
                    </div>

                    <!-- Gestionnaire des personas IA locales -->
                    <div class="adm-card" style="border-color: rgba(179,136,255,0.3); margin: 8px 0 14px;">
                        <div class="adm-toolbar" style="margin-bottom:8px;">
                            <h3 style="font-family:'Cinzel',serif; font-size:14px; color:#e0c3fc; margin:0;">🎭 Personas IA Locales (rotation aléatoire &amp; changement après erreur)</h3>
                            <button type="button" class="adm-btn adm-btn-ghost" style="padding:4px 10px; font-size:0.8rem;" data-on-click="ADM.resetLocalPersonas()">↺ Rétablir les 5 personas</button>
                        </div>
                        <div class="adm-ai-pool" id="admLocalPersonasList">
                            ${localPersonas.map((p, idx) => `
                                <div class="adm-ai-provider-card ${p.enabled === false ? 'is-disabled' : ''}" style="border-left: 3px solid ${safeHex(p.color, '#4cc9f0')};">
                                    <div class="adm-ai-provider-head">
                                        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                            <span>${esc(p.icon || '🤖')}</span>
                                            <b>${esc(p.name)}</b>
                                            <span class="adm-ai-provider-type">${esc(p.role || 'Adaptative')}</span>
                                            ${p.hintPrefix ? `<span class="adm-hint">Indice : « ${esc(p.hintPrefix)} »</span>` : ''}
                                        </div>
                                        <div style="display:flex; gap:6px;">
                                            <button type="button" class="adm-btn adm-btn-ghost" style="padding:4px 10px; font-size:0.8rem;" data-on-click="ADM.toggleLocalPersona(${idx})">${p.enabled === false ? '▶ Activer' : '⏸ Pause'}</button>
                                            <button type="button" class="adm-btn adm-btn-danger" style="padding:4px 10px; font-size:0.8rem;" data-on-click="ADM.deleteLocalPersona(${idx})">🗑</button>
                                        </div>
                                    </div>
                                </div>
                            `).join('')}
                        </div>
                        <div class="adm-grid-3" style="margin-top:10px;">
                            <div class="adm-field">
                                <label>Nom de la persona</label>
                                <input class="adm-input" id="admNewPersonaName" placeholder="Ex: IA Hypatie">
                            </div>
                            <div class="adm-field">
                                <label>Rôle affiché dans le quiz</label>
                                <input class="adm-input" id="admNewPersonaRole" placeholder="Ex: Géométrie & Logique">
                            </div>
                            <div class="adm-field">
                                <label>Icône &amp; Couleur</label>
                                <div style="display:flex; gap:6px;">
                                    <input class="adm-input" id="admNewPersonaIcon" value="✨" style="width:62px; text-align:center;">
                                    <input type="color" id="admNewPersonaColor" value="#4cc9f0">
                                </div>
                            </div>
                        </div>
                        <div class="adm-grid-2" style="margin-top:8px;">
                            <div class="adm-field">
                                <label>Préfixe d'indice pédagogique (optionnel)</label>
                                <input class="adm-input" id="admNewPersonaHint" placeholder="Ex: Conseil d'Hypatie : ">
                            </div>
                            <div class="adm-field" style="display:flex; align-items:flex-end;">
                                <button type="button" class="adm-btn" data-on-click="ADM.addLocalPersona()">➕ Ajouter cette persona locale</button>
                            </div>
                        </div>
                    </div>

                    <div class="adm-ai-pool" id="admAiPoolList">
                        ${(aiCfg.providers || []).length === 0
                ? `<div class="adm-note">Aucun fournisseur IA externe ajouté dans le pool. Ajoutez-en ci-dessous (ou laissez vide pour utiliser le moteur adaptatif 100 % hors-ligne).</div>`
                : (aiCfg.providers || []).map((p, idx) => `
                                <div class="adm-ai-provider-card ${p.enabled === false ? 'is-disabled' : ''}">
                                    <div class="adm-ai-provider-head">
                                        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                            <b>${esc(p.name)}</b>
                                            <span class="adm-ai-provider-type">${esc(p.type)}</span>
                                            ${p.apiKey ? `<span class="adm-badge adm-badge-system">Clé serveur protégée</span>` : ''}
                                            ${p.model ? `<span class="adm-hint">Modèle : ${esc(p.model)}</span>` : ''}
                                            <span class="adm-hint">Poids : ${p.weight || 1}</span>
                                        </div>
                                        <div style="display:flex; gap:6px;">
                                            <button type="button" class="adm-btn adm-btn-ghost" style="padding:4px 10px; font-size:0.8rem;" data-on-click="ADM.toggleAiProvider(${idx})">${p.enabled === false ? '▶ Activer' : '⏸ Pause'}</button>
                                            <button type="button" class="adm-btn adm-btn-ghost" style="padding:4px 10px; font-size:0.8rem;" data-on-click="ADM.testSingleAiProvider(${idx})">🧪 Tester</button>
                                            <button type="button" class="adm-btn adm-btn-danger" style="padding:4px 10px; font-size:0.8rem;" data-on-click="ADM.deleteAiProvider(${idx})">🗑</button>
                                        </div>
                                    </div>
                                    <div class="adm-hint" style="word-break:break-all;">Endpoint : <code>${esc(p.endpoint || '(Gemini par défaut)')}</code></div>
                                </div>
                            `).join('')
            }
                    </div>

                    <!-- Formulaire d'ajout d'une IA dans le pool -->
                    <div class="adm-card" style="border-color: rgba(95,212,230,0.3); margin: 8px 0 14px;">
                        <h3 style="font-family:'Cinzel',serif; font-size:14px; color:var(--cyan); margin-bottom:10px;">➕ Ajouter une IA au pool aléatoire</h3>
                        <div class="adm-grid-3">
                            <div class="adm-field">
                                <label>Nom affiché</label>
                                <input class="adm-input" id="admNewAiName" placeholder="Ex: Gemini Flash / Mistral">
                            </div>
                            <div class="adm-field">
                                <label>Type de connecteur</label>
                                <select class="adm-select" id="admNewAiType">
                                    <option value="n8n_webhook">Workflow n8n (Webhook POST JSON)</option>
                                    <option value="openai_compatible">OpenAI / Groq / Mistral / Ollama</option>
                                    <option value="gemini">Google Gemini API</option>
                                </select>
                            </div>
                            <div class="adm-field">
                                <label>Poids aléatoire (1–10)</label>
                                <input class="adm-input" type="number" id="admNewAiWeight" min="1" max="10" value="1">
                            </div>
                        </div>
                        <div class="adm-grid-2" style="margin-top:8px;">
                            <div class="adm-field">
                                <label>URL de l'endpoint (Webhook n8n ou API IA)</label>
                                <input class="adm-input" id="admNewAiEndpoint" placeholder="https://n8n.votre-domaine.fr/webhook/eduquest-generate">
                            </div>
                            <div class="adm-field">
                                <label>Modèle (optionnel pour n8n)</label>
                                <input class="adm-input" id="admNewAiModel" placeholder="Ex: gpt-4o-mini, gemini-2.0-flash, mistral-small">
                            </div>
                        </div>
                        <div class="adm-grid-2" style="margin-top:8px;">
                            <div class="adm-field">
                                <label>Clé API / Jeton secret n8n (protégé côté serveur)</label>
                                <input class="adm-input" type="password" id="admNewAiKey" name="ai_api_key" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="sk-... / AIza... / jeton n8n">
                            </div>
                            <div class="adm-field">
                                <label>Webhook validation n8n (optionnel)</label>
                                <input class="adm-input" id="admNewAiValidateUrl" placeholder="https://n8n.votre-domaine.fr/webhook/eduquest-validate">
                            </div>
                        </div>
                        <div style="margin-top:10px;">
                            <button type="button" class="adm-btn" data-on-click="ADM.addAiProvider()">➕ Ajouter cette IA au pool</button>
                        </div>
                    </div>

                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label>Webhook principal n8n — génération de questions (POST JSON)</label>
                            <input class="adm-input" id="admAiGenUrl" value="${esc(aiCfg.generateWebhookUrl || '')}" placeholder="https://n8n.votre-domaine.fr/webhook/eduquest-generate">
                        </div>
                        <div class="adm-field">
                            <label>Webhook principal n8n — validation (optionnel)</label>
                            <input class="adm-input" id="admAiValUrl" value="${esc(aiCfg.validateWebhookUrl || '')}" placeholder="https://n8n.votre-domaine.fr/webhook/eduquest-validate">
                        </div>
                    </div>
                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label>En-tête HTTP secret n8n (ex: X-N8N-Token)</label>
                            <input class="adm-input" id="admAiN8nHeader" value="${esc(aiCfg.n8nAuthHeader || 'X-N8N-Token')}" placeholder="X-N8N-Token">
                        </div>
                        <div class="adm-field">
                            <label>Jeton secret n8n (protégé côté serveur)</label>
                            <input class="adm-input" type="password" id="admAiN8nToken" name="n8n_auth_token" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" value="${esc(aiCfg.n8nAuthToken || '')}" placeholder="Jeton partagé avec votre nœud Webhook n8n">
                        </div>
                    </div>
                    <div class="adm-feature-grid" style="margin:8px 0;">
                        <label class="adm-feature-toggle"><input type="checkbox" id="admAiAutoSaveSql" ${aiCfg.autoSaveGeneratedToSql !== false ? 'checked' : ''}> 🗄️ Enregistrer automatiquement les questions générées (n8n/IA) dans la base SQL</label>
                        <label class="adm-feature-toggle"><input type="checkbox" id="admAiSqlOnly" ${aiCfg.sqlOnlyQuestions ? 'checked' : ''}> 🎯 Mode 100 % SQL pour les questions (ne pas compléter par le secours JS quand SQL répond)</label>
                    </div>
                    <div class="adm-grid-2">
                        <div class="adm-field">
                            <label>Timeout des requêtes IA (ms)</label>
                            <input class="adm-input" type="number" id="admAiTimeout" min="1000" max="30000" step="500" value="${aiCfg.fetchTimeoutMs || 8000}">
                        </div>
                        <div class="adm-field" style="display:flex; align-items:center; gap:8px; margin-top:22px;">
                            <input type="checkbox" id="admAiFallback" ${aiCfg.fallbackToOffline !== false ? 'checked' : ''} style="width:18px; height:18px; cursor:pointer;">
                            <label for="admAiFallback" style="margin:0; cursor:pointer;">Repli automatique sur le moteur adaptatif local</label>
                        </div>
                    </div>

                    <div class="adm-toolbar" style="margin-top:14px;">
                        <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.saveAiSettings()">💾 Enregistrer la configuration Multi-IA</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.testAiSettings()">🧪 Tester le pool IA</button>
                        <button type="button" class="adm-btn adm-btn-ghost adm-right" data-on-click="ADM.resetAiSettings()">Rétablir par défaut</button>
                    </div>
                    <div id="admAiTestResult" style="margin-top:10px;"></div>
                </div>
            </div>

            <div class="adm-card" id="admSecBackup">
                <h2>🗄️ Sauvegarde &amp; Restauration Intégrale du Site</h2>
                <p class="adm-hint">Exportez l'intégralité des données du site (niveaux scolaires, matières, leçons manuelles, boutique, succès, récompenses économiques, crédits, configuration du site et IA) en un seul fichier JSON universel.</p>
                <div class="adm-toolbar">
                    <button type="button" class="adm-btn" data-on-click="ADM.exportConfig()">⬇️ Exporter toute la configuration</button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.downloadConfig()">💾 Télécharger (.json)</button>
                </div>
                <textarea class="adm-textarea" id="admExportArea" readonly placeholder="Cliquez sur « Exporter toute la configuration » pour afficher le JSON ici…" rows="5"></textarea>
                <div style="margin-top:12px;">
                    <button type="button" class="adm-btn" data-on-click="ADM.importConfig()">⬆️ Importer la configuration</button>
                    <textarea class="adm-textarea" id="admImportArea" placeholder="Collez ici un JSON exporté puis cliquez sur « Importer la configuration »…" rows="5" style="margin-top:6px;"></textarea>
                </div>
            </div>

            <div class="adm-card" id="admSecPin" style="border-color: rgba(200,168,75,0.32);">
                <h2>${ico('shield', 18, 'gold')} Verrouillage &amp; Code PIN du panneau</h2>
                <p class="adm-hint">Session jeu persistante de <b>${siteCfg.sessionDurationDays ?? 30} jours</b>. Seul le panneau d'administration se verrouille après inactivité, sans vous déconnecter du jeu.</p>
                ${(() => {
                const secCfg = (typeof DB !== 'undefined' && DB.getAdminSecurityConfig)
                    ? DB.getAdminSecurityConfig()
                    : { pinEnabled: false, inactivityMinutes: 15 };
                const audit = (typeof DB !== 'undefined' && DB.getAdminAuditLog) ? DB.getAdminAuditLog().slice(0, 12) : [];
                return `
                        <div class="adm-sec-grid">
                            <div class="adm-sec-box">
                                <div class="adm-sec-box-head">
                                    <h3 class="adm-sec-box-title">⏱️ Délai d'inactivité</h3>
                                    <span class="adm-pill-status is-on">${secCfg.inactivityMinutes} min</span>
                                </div>
                                <p class="adm-hint" style="margin:0;">Verrouille automatiquement ce panneau après 1 à 240 min sans action.</p>
                                <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                                    <input class="adm-input" type="number" id="admSecTimeout" min="1" max="240" value="${secCfg.inactivityMinutes}" style="width:96px;">
                                    <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.saveAdminTimeout()">Appliquer</button>
                                </div>
                                <div style="display:flex; gap:5px; flex-wrap:wrap;">
                                    ${[5, 10, 15, 30, 60, 120].map(m => `<button type="button" class="adm-btn adm-btn-ghost" style="padding:3px 8px; font-size:0.78rem;${secCfg.inactivityMinutes === m ? ' border-color:var(--gold); color:var(--gold-soft);' : ''}" data-on-click="EQ.setValue('admSecTimeout', ${m}); ADM.saveAdminTimeout()">${m} min</button>`).join('')}
                                </div>
                            </div>
                            <div class="adm-sec-box">
                                <div class="adm-sec-box-head">
                                    <h3 class="adm-sec-box-title">🔑 Code PIN fixe (optionnel)</h3>
                                    <span class="adm-pill-status ${secCfg.pinEnabled ? 'is-on' : ''}">${secCfg.pinEnabled ? 'Actif' : 'Désactivé'}</span>
                                </div>
                                <p class="adm-hint" style="margin:0;">Code personnel (4+ car.) demandé en plus du mot de passe. Distinct de la <b>2FA par application</b> ci-dessous.</p>
                                <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                                    <input class="adm-input" type="password" id="admSecPinInput" name="admin_new_pin" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" placeholder="${secCfg.pinEnabled ? 'Nouveau PIN (4+ car.)' : 'Choisir un PIN (4+ car.)'}" style="flex:1; min-width:140px;">
                                    <button type="button" class="adm-btn" data-on-click="ADM.saveAdminPin()">🔐 ${secCfg.pinEnabled ? 'Modifier' : 'Activer'}</button>
                                    ${secCfg.pinEnabled ? `<button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.disableAdminPin()">Désactiver</button>` : ''}
                                </div>
                            </div>
                        </div>
                        <details class="adm-sec-details">
                            <summary>
                                <span>📜 Derniers événements de sécurité (${audit.length})</span>
                                <span class="adm-hint" style="margin:0;">Cliquer pour afficher</span>
                            </summary>
                            ${audit.length ? `<div style="display:flex; justify-content:flex-end; margin:8px 0 6px;"><button type="button" class="adm-btn adm-btn-ghost" style="padding:4px 10px; font-size:0.8rem;" data-on-click="ADM.clearSecurityAudit()">Vider le journal</button></div>` : ''}
                            <div style="max-height:180px; overflow-y:auto; margin-top:8px; font-size:12.5px;">
                                ${audit.length ? audit.map(ev => `<div style="padding:4px 0; border-bottom:1px solid rgba(255,255,255,0.05); display:flex; gap:8px; flex-wrap:wrap;">
                                    <span style="color:var(--muted); font-family:monospace;">${esc((ev.ts || '').replace('T', ' ').slice(0, 19))}</span>
                                    <span style="color:var(--cyan); font-weight:700;">[${esc(ev.action)}]</span>
                                    <span>${esc(ev.detail || '')}</span>
                                    <span style="color:var(--muted); margin-left:auto;">${esc(ev.actor || '')}</span>
                                </div>`).join('') : '<div class="adm-hint">Aucun événement enregistré pour le moment.</div>'}
                            </div>
                        </details>
                    `;
            })()}
            </div>

            ${window.EduAdminTotp ? window.EduAdminTotp.renderCard() : ''}

            <div class="adm-card" id="admSecDanger">
                <h2 style="color:#ffab91;">☢️ Zone sensible &amp; Réinitialisations</h2>
                <p class="adm-hint">Réinitialisez des modules individuels ou effacez les caches locaux de cet appareil.</p>
                <div class="adm-toolbar" style="flex-wrap:wrap; gap:8px;">
                    <button type="button" class="adm-btn adm-btn-sm adm-btn-ghost" data-on-click="ADM.levelsReset()">Niveaux par défaut</button>
                    <button type="button" class="adm-btn adm-btn-sm adm-btn-ghost" data-on-click="ADM.filieresReset()">Filières par défaut</button>
                    <button type="button" class="adm-btn adm-btn-sm adm-btn-ghost" data-on-click="ADM.resetShopItems()">Boutique par défaut</button>
                    <button type="button" class="adm-btn adm-btn-sm adm-btn-ghost" data-on-click="ADM.resetBadgesCatalog()">Succès par défaut</button>
                    <button type="button" class="adm-btn adm-btn-sm adm-btn-ghost" data-on-click="ADM.questsReset()">Quêtes par défaut</button>
                    <button type="button" class="adm-btn adm-btn-sm adm-btn-ghost" data-on-click="ADM.rewardsReset()">Récompenses par défaut</button>
                </div>
                <div class="adm-toolbar" style="flex-wrap:wrap; gap:8px; margin-top:12px; padding-top:12px; border-top:1px solid rgba(255,255,255,0.08);">
                    <button type="button" class="adm-btn adm-btn-danger" data-on-click="ADM.resetAdminConfig()">Réinitialiser TOUT le panneau</button>
                    <button type="button" class="adm-btn adm-btn-danger adm-right" data-on-click="ADM.resetProgress()">Effacer la progression joueur (appareil)</button>
                </div>
            </div>`;
    }

    /* ============================== ONGLET : CRÉDITS & ÉQUIPE DES CRÉATEURS ============================== */

    function renderCredits() {
        const c = AdminStore.getCredits();
        const team = Array.isArray(c.team) ? c.team : [];

        return `
            <div class="adm-card">
                <h2>✨ Équipe des Créateurs d'EDUQUEST</h2>
                <p class="adm-hint">Voici les 7 créateurs d'EDUQUEST. Personnalisez le rôle, la biographie et <b>ajoutez ou modifiez la photo</b> de chaque membre (chemin local <code>Image/team/...</code>, URL web ou import direct 📁 Fichier). Une page dédiée <a href="credits.php" target="_blank" rel="noopener noreferrer"><b>credits.php</b></a> leur est consacrée.</p>

                <div class="adm-team-grid" style="display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%, 290px), 1fr)); gap:16px; margin:16px 0;">
                    ${team.map((m, idx) => `
                        <div class="adm-team-card" style="background:rgba(26,37,82,0.55); border:1px solid rgba(200,168,75,0.3); border-radius:var(--radius); padding:14px; position:relative;">
                            <div style="display:flex; align-items:center; gap:12px; margin-bottom:10px;">
                                <div class="adm-team-avatar-preview" id="preview-avatar-${idx}" style="width:52px; height:52px; border-radius:50%; border:2px solid var(--gold); overflow:hidden; display:flex; align-items:center; justify-content:center; background:rgba(13,19,48,0.8); flex-shrink:0;">
                                    ${(m.avatar && isSafeImgUrl(m.avatar)) ? `<img src="${esc(m.avatar)}" alt="${esc(m.name)}" style="width:100%; height:100%; object-fit:cover;" data-on-error="EQ.imgFallback(this, '👤')">` : `<span style="font-size:24px;">👤</span>`}
                                </div>
                                <div style="flex:1; min-width:0;">
                                    <h3 style="font-size:15px; color:var(--gold-soft); margin:0 0 2px 0;">${esc(m.name)}</h3>
                                    <span style="font-size:12px; color:var(--cyan); font-family:var(--font-mono, monospace);">${esc(m.id)}</span>
                                </div>
                            </div>

                            <div class="adm-field" style="margin-bottom:8px;">
                                <label style="font-size:12px;">Nom complet</label>
                                <input class="adm-input" id="admTeamName_${idx}" data-idx="${idx}" value="${esc(m.name)}" placeholder="Nom et prénom">
                            </div>

                            <div class="adm-field" style="margin-bottom:8px;">
                                <label style="font-size:12px;">Rôle / Titre</label>
                                <input class="adm-input" id="admTeamRole_${idx}" data-idx="${idx}" value="${esc(m.role || '')}" placeholder="Ex: Créateur & Développeur">
                            </div>

                            <div class="adm-field" style="margin-bottom:8px;">
                                <label style="font-size:12px;">Image / Photo (Chemin relatif, URL ou import)</label>
                                <div style="display:flex; gap:6px; align-items:center;">
                                    <input class="adm-input" id="admTeamAvatar_${idx}" data-idx="${idx}" value="${esc(m.avatar || '')}" placeholder="Image/team/... ou https://..." data-on-input="ADM.updateTeamAvatarPreview(${idx}, this.value)">
                                    <button type="button" class="adm-btn adm-btn-ghost" style="padding:6px 10px; font-size:12px; white-space:nowrap; flex-shrink:0;" title="Importer une photo depuis votre appareil" data-on-click="EQ.clickId('admTeamFile_${idx}')">
                                        📁 Fichier
                                    </button>
                                    <input type="file" id="admTeamFile_${idx}" accept="image/*" style="position:absolute; width:1px; height:1px; opacity:0; overflow:hidden; pointer-events:none;" data-on-change="ADM.handleTeamImageUpload(${idx}, event)">
                                    ${m.avatar ? `<button type="button" class="adm-btn adm-btn-ghost" style="padding:6px 8px; font-size:12px; flex-shrink:0;" title="Retirer la photo" data-on-click="ADM.clearTeamAvatar(${idx})">✕</button>` : ''}
                                </div>
                                <div id="admTeamAvatarStatus_${idx}" class="adm-hint" style="margin-top:4px; min-height:15px;"></div>
                            </div>

                            <div class="adm-field" style="margin-bottom:8px;">
                                <label style="font-size:12px;">Biographie / Description</label>
                                <textarea class="adm-textarea" id="admTeamBio_${idx}" rows="2" style="font-size:13px;" placeholder="Quelques mots sur la contribution...">${esc(m.bio || '')}</textarea>
                            </div>

                            <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px;">
                                <div class="adm-field" style="margin-bottom:0;">
                                    <label style="font-size:11px;">GitHub (optionnel)</label>
                                    <input class="adm-input" id="admTeamGithub_${idx}" style="font-size:12px;" value="${esc(m.github || '')}" placeholder="https://github.com/...">
                                </div>
                                <div class="adm-field" style="margin-bottom:0;">
                                    <label style="font-size:11px;">Lien web (optionnel)</label>
                                    <input class="adm-input" id="admTeamLinks_${idx}" style="font-size:12px;" value="${esc(m.links || '')}" placeholder="https://...">
                                </div>
                            </div>
                        </div>
                    `).join('')}
                </div>

                <div class="adm-toolbar">
                    <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.creditsSave()">💾 Enregistrer l'équipe et les crédits</button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.creditsReset()">Rétablir les 7 créateurs par défaut</button>
                    <a class="adm-btn adm-btn-ghost" href="credits.php" target="_blank" rel="noopener noreferrer">🌟 Ouvrir la page des crédits (credits.php)</a>
                </div>
            </div>

            <div class="adm-card">
                <h2>✨ Paramètres généraux des crédits &amp; Mentions</h2>
                <p class="adm-hint">Ces informations textuelles apparaissent également dans le <b>pied de page de toutes les pages</b> et dans la page légale.</p>

                <div class="adm-form">
                    <div class="adm-field"><label>Nom du studio / du projet</label>
                        <input class="adm-input" id="admCrStudio" maxlength="120" value="${esc(c.studioName)}" placeholder="EDUQUEST"></div>
                    <div class="adm-field"><label>Accroche (tagline)</label>
                        <input class="adm-input" id="admCrTagline" maxlength="120" value="${esc(c.tagline)}" placeholder="Apprendre en s'amusant"></div>
                    <div class="adm-field"><label>Créateurs résumé (affiché dans le pied de page)</label>
                        <input class="adm-input" id="admCrCreator" maxlength="250" value="${esc(c.creatorName)}" placeholder="Liste des créateurs"></div>
                    <div class="adm-field"><label>Site web (optionnel)</label>
                        <input class="adm-input" id="admCrWebsite" maxlength="200" value="${esc(c.website)}" placeholder="mon-site.fr"></div>
                    <div class="adm-field"><label>Dépôt GitHub du projet (optionnel)</label>
                        <input class="adm-input" id="admCrGithub" maxlength="200" value="${esc(c.githubUrl || '')}" placeholder="https://github.com/EDUQUEST2026-2027/EDUQUEST_PHP_SQL"></div>
                    <div class="adm-field"><label>E-mail de contact (optionnel)</label>
                        <input class="adm-input" id="admCrEmail" type="email" maxlength="200" value="${esc(c.contactEmail)}" placeholder="contact@mon-site.fr"></div>
                    <div class="adm-field"><label>Note complémentaire (optionnelle, infobulle du pied de page)</label>
                        <textarea class="adm-textarea" id="admCrNote" rows="2" maxlength="300" placeholder="Ex. : réalisé dans le cadre d'un projet scolaire…">${esc(c.extraNote)}</textarea></div>
                </div>

                <div class="adm-toolbar">
                    <button type="button" class="adm-btn adm-btn-ok" data-on-click="ADM.creditsSave()">💾 Enregistrer les crédits</button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.creditsReset()">Rétablir les valeurs par défaut</button>
                </div>
            </div>

            <div class="adm-card">
                <h2>${ico('scales', 18, 'gold')} Informations légales</h2>
                <p class="adm-hint">Le site est accompagné d'une <a href="legal.php" target="_blank" rel="noopener noreferrer">page légale</a>, d'une page <a href="credits.php" target="_blank" rel="noopener noreferrer">crédits</a> et d'un <b>bandeau de consentement aux cookies</b> (RGPD).</p>
                <div class="adm-toolbar">
                    <a class="adm-btn adm-btn-ghost" href="credits.php" target="_blank" rel="noopener noreferrer">🌟 Voir la page des Crédits</a>
                    <a class="adm-btn adm-btn-ghost" href="legal.php" target="_blank" rel="noopener noreferrer">Ouvrir la page légale</a>
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.openCookieBanner()">${ico('cookie', 15, 'gold')} Afficher le bandeau cookies</button>
                </div>
                <p class="adm-hint" id="admCrConsent" style="margin-top:8px;">${(() => {
                const st = window.EduCookies ? window.EduCookies.getConsent() : null;
                return !st
                    ? 'Aucun choix enregistré sur ce navigateur : le bandeau s\'affichera automatiquement à la prochaine visite.'
                    : 'Choix enregistré : « ' + esc(st.choice) + ' »' + (st.ts ? ' le ' + fmtDate(st.ts) : '') + '.';
            })()}</p>
            </div>`;
    }

    /* ============================== ACTIONS — NIVEAUX ============================== */

    function updateModeBadge() {
        const modeEl = document.getElementById('admMode');
        if (!modeEl) return;
        const sqlMode = Boolean(
            (typeof window !== 'undefined' && window.EduSync && window.EduSync.dbMode === 'sql')
            || (typeof window !== 'undefined' && window.EDUQUEST_SERVER && window.EDUQUEST_SERVER.dbMode === 'sql')
            || (typeof DB !== 'undefined' && DB.serverMode && (!window.EduSync || window.EduSync.dbMode !== 'fallback'))
        );
        modeEl.textContent = sqlMode ? '🟢 SQL Prioritaire' : '🟠 Mode Secours JS';
        modeEl.className = 'adm-mode' + (sqlMode ? ' api' : '');
    }

    const ADM = {
        async tab(id) {
            S.tab = id;
            S.navOpen = false;
            // Mémorise l'onglet dans l'adresse (#onglet) : un rafraîchissement rouvre le même onglet
            try { history.replaceState(null, '', '#' + id); } catch { }
            if (id === 'members') {
                try { await refreshMembers(); } catch { }
            }
            renderPanel();
            try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { }
        },
        toggleNav(open) {
            S.navOpen = typeof open === 'boolean' ? open : !S.navOpen;
            const shell = document.querySelector('.adm-shell');
            if (shell) shell.classList.toggle('is-nav-open', S.navOpen);
            if (S.navOpen) {
                centerActiveSidebarItem();
                if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(centerActiveSidebarItem);
                }
            }
        },
        setNavSearch(val) {
            S.navSearch = String(val || '');
            const nav = document.getElementById('admSidebarNav');
            if (nav) {
                nav.innerHTML = renderSidebarNav(getVisibleTabs());
                if (!S.navSearch.trim()) centerActiveSidebarItem();
            }
        },
        switchGate() {
            if (S.hasAnyAdmin) {
                S.gate = 'login';
            } else {
                S.gate = S.gate === 'login' ? 'setup' : 'login';
            }
            render();
        },

        /* ----- Connexion / premier admin (sécurisés) ----- */
        async login() {
            setError('admLoginErr', '');
            if (typeof DB.getAdminLockoutStatus === 'function') {
                const lockSt = DB.getAdminLockoutStatus();
                if (lockSt.locked) {
                    renderGate();
                    return;
                }
            }
            const email = ((document.getElementById('admLoginEmail') || {}).value || '').trim();
            const pass = (document.getElementById('admLoginPass') || {}).value || '';
            const pin = (document.getElementById('admLoginPin') || {}).value || '';
            const totp = ((document.getElementById('admLoginTotp') || {}).value || '').replace(/\s+/g, '');
            if (!email || !pass) { setError('admLoginErr', 'Renseignez l\'e-mail et le mot de passe.'); return; }

            const existingGameUser = DB.getCurrentUser ? DB.getCurrentUser() : null;
            const isSameAdminUnlock = Boolean(
                DB.serverMode
                && typeof DB.unlockAdminPanel === 'function'
                && existingGameUser
                && existingGameUser.role === 'admin'
                && String(existingGameUser.email || '').trim().toLowerCase() === email.toLowerCase()
            );

            if (isSameAdminUnlock) {
                // Déverrouillage direct du panneau admin sans jamais déconnecter la session jeu
                const ur = await DB.unlockAdminPanel(email, pass, pin, totp);
                if (!ur.ok) {
                    const st = DB.recordAdminLoginFailure ? DB.recordAdminLoginFailure(email) : null;
                    await new Promise(res => setTimeout(res, 300));
                    if (st && st.locked) { renderGate(); return; }
                    const left = st ? Math.max(0, st.maxAttempts - st.attempts) : 0;
                    setError('admLoginErr', (ur.error || 'Déverrouillage impossible.') + (st ? ` (${left} tentative(s) restante(s))` : ''));
                    return;
                }
            } else {
                const r = await DB.login(email, pass);
                if (!r.ok) {
                    const st = DB.recordAdminLoginFailure ? DB.recordAdminLoginFailure(email) : null;
                    await new Promise(res => setTimeout(res, 300));
                    if (st && st.locked) { renderGate(); return; }
                    const left = st ? Math.max(0, st.maxAttempts - st.attempts) : 0;
                    setError('admLoginErr', (r.error || 'Connexion impossible.') + (st ? ` (${left} tentative(s) restante(s))` : ''));
                    return;
                }
                const loggedUser = DB.getCurrentUser ? DB.getCurrentUser() : null;
                const isTeacherLogin = Boolean(loggedUser && loggedUser.role === 'enseignant');
                // Double authentification : la connexion ouvre le jeu ; le panneau s'ouvre avec mot de passe + PIN + code
                let totpUnlocked = false;
                if (!isTeacherLogin && totp && typeof DB.unlockAdminPanel === 'function') {
                    const ur = await DB.unlockAdminPanel(email, pass, pin, totp);
                    if (!ur.ok) {
                        setError('admLoginErr', ur.error || 'Code de double authentification refusé.');
                        return;
                    }
                    totpUnlocked = true;
                }
                const verified = isTeacherLogin
                    ? { ok: true }
                    : (DB.verifyAdminSession ? DB.verifyAdminSession() : { ok: Boolean(loggedUser && loggedUser.role === 'admin') });
                if (!verified.ok) {
                    if (DB.lockAdminPanelSession) DB.lockAdminPanelSession(true);
                    const st = DB.recordAdminLoginFailure ? DB.recordAdminLoginFailure(email) : null;
                    if (st && st.locked) { renderGate(); return; }
                    setError('admLoginErr', 'Ce compte n\'est ni administrateur ni enseignant.');
                    return;
                }
                if (!isTeacherLogin && !totpUnlocked && DB.getAdminSecurityConfig && DB.getAdminSecurityConfig().pinEnabled) {
                    const pinCheck = await DB.verifyAdminPin(pin);
                    if (!pinCheck.ok) {
                        if (DB.lockAdminPanelSession) DB.lockAdminPanelSession(true);
                        const st = DB.recordAdminLoginFailure ? DB.recordAdminLoginFailure(email) : null;
                        await new Promise(res => setTimeout(res, 300));
                        if (st && st.locked) { renderGate(); return; }
                        setError('admLoginErr', 'Code PIN administrateur incorrect.');
                        return;
                    }
                }
            }
            if (DB.clearAdminLoginFailures) DB.clearAdminLoginFailures();
            if (DB.openAdminPanelSession) DB.openAdminPanelSession();
            if (DB.appendAdminAudit) DB.appendAdminAudit('login_ok', 'Ouverture sécurisée du panneau administrateur');
            S.hasAnyAdmin = true;
            S.authed = true;
            applyHashTabIfValid();
            try { await refreshMembers(); } catch { }
            try { await refreshSiteGate(); } catch { }
            updateModeBadge();
            render();
            toast('Panneau d\'administration déverrouillé ✔', 'ok');
        },

        async setupFirst() {
            // Désactivé : les administrateurs sont désignés dans la base (joueurs.role = 'admin')
            S.hasAnyAdmin = true;
            S.gate = 'login';
            render();
        },

        lockPanel() {
            if (DB.lockAdminPanelSession) DB.lockAdminPanelSession();
            if (DB.appendAdminAudit) DB.appendAdminAudit('lock_manual', 'Verrouillage manuel du panneau');
            S.authed = false;
            S.gate = S.hasAnyAdmin ? 'login' : 'setup';
            renderGate('Panneau verrouillé. Saisissez vos identifiants pour le rouvrir.');
            toast('Panneau administrateur verrouillé 🔒', 'ok');
        },

        async logout() {
            if (DB.appendAdminAudit) DB.appendAdminAudit('logout', 'Déconnexion administrateur');
            try { await DB.logout(); } catch { }
            if (DB.lockAdminPanelSession) DB.lockAdminPanelSession();
            S.authed = false;
            S.members = [];
            S.subjectId = null;
            S.editingLesson = null;
            S.lessonDraft = null;
            S.editingBadge = null;
            S.editingShopItem = null;
            S.testModalQuestion = null;
            S.levelsDraft = null;
            S.filieresDraft = null;
            S.questsDraft = null;
            S.gate = S.hasAnyAdmin ? 'login' : 'setup';
            render();
            toast('Session administrateur déconnectée.', 'ok');
        },

        /* ----- Niveaux scolaires ----- */
        lvl(i, key, value) { if (S.levelsDraft && S.levelsDraft[i]) S.levelsDraft[i][key] = value; },
        lvlAdd() { S.levelsDraft = S.levelsDraft || []; S.levelsDraft.push({ id: '', label: '', band: 'college' }); renderTabContent(); },
        lvlDelete(i) {
            if (!S.levelsDraft) return;
            if (S.levelsDraft.length <= 1) { toast('Il faut au moins un niveau scolaire.', 'err'); return; }
            S.levelsDraft.splice(i, 1);
            renderTabContent();
        },
        lvlMove(i, dir) {
            const j = i + dir;
            if (!S.levelsDraft || j < 0 || j >= S.levelsDraft.length) return;
            const tmp = S.levelsDraft[i]; S.levelsDraft[i] = S.levelsDraft[j]; S.levelsDraft[j] = tmp;
            renderTabContent();
        },
        async levelsSave() {
            const r = AdminStore.saveLevels(S.levelsDraft);
            if (!r.ok) { toast(r.error || 'Enregistrement impossible.', 'err'); return; }
            S.levelsDraft = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Niveaux scolaires enregistrés ✔', 'ok');
            }
        },
        levelsCancel() { S.levelsDraft = null; renderTabContent(); },
        async levelsReset() {
            if (!confirm('Rétablir les niveaux scolaires par défaut (6ème → Terminale + BTS 1/2) ?')) return;
            AdminStore.resetLevels();
            S.levelsDraft = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Niveaux par défaut rétablis.', 'ok');
            }
        },

        /* ----- Matières ----- */
        openSubject(id) {
            S.subjectId = id || null;
            S.lessonPick = 0;
            S.sequenceFilter = 'all';
            // Mémorise la matière ouverte pour la retrouver après un rafraîchissement
            try {
                if (S.subjectId) sessionStorage.setItem('eduquest_admin_subject', S.subjectId);
                else sessionStorage.removeItem('eduquest_admin_subject');
            } catch { }
            S.editingLesson = null;
            S.lessonDraft = null;
            S.subjectList = [];
            if (S.subjectId && typeof AdminStore !== 'undefined') {
                const opened = subjectList().find(x => x.id === S.subjectId);
                if (opened) {
                    const allowed = (typeof AdminStore.defaultAllowedNiveauxForSubject === 'function')
                        ? AdminStore.defaultAllowedNiveauxForSubject(opened)
                        : (Array.isArray(opened.allowedNiveaux) ? opened.allowedNiveaux : []);
                    if (allowed.length > 0 && !allowed.includes(S.studyGrade)) {
                        S.studyGrade = allowed[0];
                    }
                }
            }
            renderTabContent();
        },
        onSubjectIslandSelect(val, inputId, previewId) {
            const input = document.getElementById(inputId);
            if (input) {
                input.value = val;
            }
            this.updateSubjectIconPreview(inputId, previewId);
        },
        updateSubjectIconPreview(inputId, previewId) {
            const input = document.getElementById(inputId);
            const preview = document.getElementById(previewId);
            if (!preview) return;
            const val = input ? input.value : '';
            preview.innerHTML = renderSubjectIcon(val);
        },
        handleSubjectImageUpload(fileInput, targetInputId, previewId) {
            if (!fileInput || !fileInput.files || !fileInput.files[0]) return;
            const file = fileInput.files[0];
            fileInput.value = '';
            if (!file.type || !file.type.startsWith('image/')) {
                toast('Veuillez sélectionner un fichier image valide.', 'err');
                return;
            }
            if (file.size > 1500 * 1024) {
                toast('Image trop volumineuse (max 1,5 Mo).', 'err');
                return;
            }
            const reader = new FileReader();
            reader.onload = (e) => {
                const rawDataUrl = e.target.result;
                const img = new Image();
                img.onload = () => {
                    try {
                        const maxDim = 160;
                        let w = img.naturalWidth || img.width || maxDim;
                        let h = img.naturalHeight || img.height || maxDim;
                        if (w > maxDim || h > maxDim) {
                            if (w > h) {
                                h = Math.max(1, Math.round((h * maxDim) / w));
                                w = maxDim;
                            } else {
                                w = Math.max(1, Math.round((w * maxDim) / h));
                                h = maxDim;
                            }
                        }
                        const canvas = document.createElement('canvas');
                        canvas.width = w;
                        canvas.height = h;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0, w, h);
                        const optimizedDataUrl = canvas.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/webp', 0.88);
                        if (optimizedDataUrl.length > 220000) {
                            toast('Image encodée trop lourde pour le stockage local.', 'err');
                            return;
                        }
                        const targetInput = document.getElementById(targetInputId);
                        if (targetInput) targetInput.value = optimizedDataUrl;
                        ADM.updateSubjectIconPreview(targetInputId, previewId);
                        toast('Image chargée et optimisée ✔', 'ok');
                    } catch {
                        if (typeof rawDataUrl === 'string' && rawDataUrl.length <= 220000 && isSafeImgUrl(rawDataUrl)) {
                            const targetInput = document.getElementById(targetInputId);
                            if (targetInput) targetInput.value = rawDataUrl;
                            ADM.updateSubjectIconPreview(targetInputId, previewId);
                            toast('Image chargée ✔', 'ok');
                        } else {
                            toast('Impossible d\'optimiser cette image (taille dépassée).', 'err');
                        }
                    }
                };
                img.onerror = () => {
                    toast('Fichier image illisible ou corrompu.', 'err');
                };
                img.src = rawDataUrl;
            };
            reader.readAsDataURL(file);
        },
        /* ----- Filières & Voies d'études ----- */
        fil(i, field, val) {
            if (!S.filieresDraft || !S.filieresDraft[i]) return;
            S.filieresDraft[i][field] = val;
        },
        filToggleNiveau(i, nivId) {
            if (!S.filieresDraft || !S.filieresDraft[i] || !nivId) return;
            const allLevelIds = AdminStore.getLevels().map(l => l.id);
            const fallbackLevels = AdminStore.getLevels().filter(l => l.band === 'lycee').map(l => l.id);
            let cur = (Array.isArray(S.filieresDraft[i].allowedNiveaux) && S.filieresDraft[i].allowedNiveaux.length)
                ? S.filieresDraft[i].allowedNiveaux.slice()
                : fallbackLevels.slice();
            if (cur.includes(nivId)) {
                if (cur.length <= 1) {
                    toast('Une filière doit être associée à au moins un niveau d\'étude.', 'err');
                    return;
                }
                cur = cur.filter(x => x !== nivId);
            } else {
                cur.push(nivId);
            }
            // Conserve l'ordre canonique des classes (6e -> BTS 2)
            S.filieresDraft[i].allowedNiveaux = allLevelIds.filter(id => cur.includes(id));
            renderTabContent();
        },
        filAdd() {
            if (!S.filieresDraft) S.filieresDraft = AdminStore.getFilieres();
            const existingIds = new Set(S.filieresDraft.map(f => String(f.id || '').toLowerCase()));
            let n = S.filieresDraft.length + 1;
            while (existingIds.has('filiere_' + n)) n++;
            S.filieresDraft.push({
                id: 'filiere_' + n,
                label: 'Nouvelle filière',
                shortLabel: 'Nouvelle',
                icon: '🧭',
                enabled: true,
                allowedNiveaux: ['2nde', '1ere', 'terminale'],
                desc: '',
            });
            renderTabContent();
        },
        filMove(i, dir) {
            if (!S.filieresDraft) return;
            const j = i + dir;
            if (j < 0 || j >= S.filieresDraft.length) return;
            const tmp = S.filieresDraft[i]; S.filieresDraft[i] = S.filieresDraft[j]; S.filieresDraft[j] = tmp;
            renderTabContent();
        },
        filDelete(i) {
            if (!S.filieresDraft || S.filieresDraft.length <= 1) return;
            S.filieresDraft.splice(i, 1);
            renderTabContent();
        },
        async filieresSave() {
            if (!S.filieresDraft) return;
            const r = AdminStore.saveFilieres(S.filieresDraft);
            if (!r.ok) { toast(r.error || 'Enregistrement impossible.', 'err'); return; }
            S.filieresDraft = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Filières enregistrées ✔', 'ok');
            }
        },
        filieresCancel() {
            S.filieresDraft = null;
            renderTabContent();
        },
        async filieresReset() {
            const count = (typeof AdminStore !== 'undefined' && Array.isArray(AdminStore.DEFAULT_FILIERES)) ? AdminStore.DEFAULT_FILIERES.length : 18;
            if (!confirm(`Rétablir les ${count} filières officielles par défaut ?`)) return;
            AdminStore.resetFilieres();
            S.filieresDraft = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Filières officielles rétablies.', 'ok');
            }
        },

        pickLesson(i) {
            S.lessonPick = Math.max(0, parseInt(i, 10) || 0);
            renderTabContent();
        },
        toggleNewSubject(isOpen) {
            S.newSubjectOpen = Boolean(isOpen);
        },
        setSubjectSearch(val) {
            S.subjectSearch = String(val || '');
            const focusPos = (document.getElementById('admSubjectSearch') || {}).selectionStart;
            renderTabContent();
            const inp = document.getElementById('admSubjectSearch');
            if (inp) {
                inp.focus();
                if (typeof focusPos === 'number') {
                    try { inp.setSelectionRange(focusPos, focusPos); } catch { }
                }
            }
        },
        async createSubject() {
            const name = (document.getElementById('admNewName') || {}).value || '';
            const icon = (document.getElementById('admNewIcon') || {}).value || '';
            const band = (document.getElementById('admNewBand') || {}).value || 'all';
            const fil = (document.getElementById('admNewFiliere') || {}).value || 'all';
            const allowedFilieres = fil === 'all' ? ['all'] : [fil];
            const specialtyFilieres = fil === 'all' ? [] : [fil];
            const r = AdminStore.createCustomSubject(name, icon, null, { band, allowedFilieres, specialtyFilieres });
            if (!r.ok) { toast(r.error || 'Création impossible.', 'err'); return; }
            S.subjectList = [];
            S.subjectId = r.id;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Matière « ' + name + ' » créée. Ajoutez vos leçons.', 'ok');
            }
        },
        async saveMeta() {
            if (!S.subjectId) return;
            const name = (document.getElementById('admMetaName') || {}).value || '';
            const icon = (document.getElementById('admMetaIcon') || {}).value || '';
            const band = (document.getElementById('admMetaBand') || {}).value || 'all';
            const enabled = Boolean((document.getElementById('admMetaEnabled') || {}).checked);
            const description = (document.getElementById('admMetaDesc') || {}).value || '';

            const sub = subjectList().find(x => x.id === S.subjectId);
            const allowedNiveaux = sub ? (sub.allowedNiveaux || []) : [];
            const allowedFilieres = sub ? (sub.allowedFilieres || ['all']) : ['all'];
            const specialtyFilieres = sub ? (sub.specialtyFilieres || []) : [];

            const r = AdminStore.saveSubjectMeta(S.subjectId, { name, icon, band, enabled, description, allowedNiveaux, allowedFilieres, specialtyFilieres });
            if (!r.ok) { toast(r.error || 'Enregistrement impossible.', 'err'); return; }
            S.subjectList = [];
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Matière, classes et filières enregistrées ✔', 'ok');
            }
        },
        _readSubjectMetaInputs() {
            const patch = {};
            const nameEl = document.getElementById('admMetaName');
            const iconEl = document.getElementById('admMetaIcon');
            const descEl = document.getElementById('admMetaDesc');
            const enabledEl = document.getElementById('admMetaEnabled');
            if (nameEl && nameEl.value.trim()) patch.name = nameEl.value;
            if (iconEl) patch.icon = iconEl.value;
            if (descEl) patch.description = descEl.value;
            if (enabledEl) patch.enabled = Boolean(enabledEl.checked);
            return patch;
        },
        async toggleSubjectFiliere(filId) {
            if (!S.subjectId) return;
            const sub = subjectList().find(x => x.id === S.subjectId);
            if (!sub) return;
            let current = AdminStore.defaultAllowedFilieresForSubject(sub);
            if (filId === 'all') {
                current = ['all'];
            } else {
                if (current.includes('all')) {
                    current = [filId];
                } else if (current.includes(filId)) {
                    current = current.filter(id => id !== filId);
                    if (current.length === 0) current = ['all'];
                } else {
                    current.push(filId);
                }
            }
            sub.allowedFilieres = current;
            const r = AdminStore.saveSubjectMeta(S.subjectId, { ...ADM._readSubjectMetaInputs(), allowedFilieres: current });
            if (!r.ok) { toast(r.error || 'Enregistrement impossible.', 'err'); return; }
            S.subjectList = [];
            renderTabContent();
            await flushAdminToServer();
        },
        async toggleSubjectSpecialty(filId) {
            if (!S.subjectId || !filId || filId === 'all') return;
            const sub = subjectList().find(x => x.id === S.subjectId);
            if (!sub) return;
            let specs = Array.isArray(sub.specialtyFilieres) ? sub.specialtyFilieres.slice() : [];
            if (specs.includes(filId)) {
                specs = specs.filter(id => id !== filId);
            } else {
                specs.push(filId);
            }
            sub.specialtyFilieres = specs;
            const r = AdminStore.saveSubjectMeta(S.subjectId, { ...ADM._readSubjectMetaInputs(), specialtyFilieres: specs });
            if (!r.ok) { toast(r.error || 'Enregistrement impossible.', 'err'); return; }
            S.subjectList = [];
            renderTabContent();
            await flushAdminToServer();
        },
        async onBandChange(band) {
            if (!S.subjectId) return;
            const sub = subjectList().find(x => x.id === S.subjectId);
            if (!sub) return;
            sub.band = band;
            const allLevels = AdminStore.getLevels();
            if (band === 'college') {
                sub.allowedNiveaux = allLevels.filter(l => l.band === 'college').map(l => l.id);
            } else if (band === 'lycee') {
                sub.allowedNiveaux = allLevels.filter(l => l.band === 'lycee').map(l => l.id);
            } else {
                sub.allowedNiveaux = allLevels.map(l => l.id);
            }
            const r = AdminStore.saveSubjectMeta(S.subjectId, { ...ADM._readSubjectMetaInputs(), band, allowedNiveaux: sub.allowedNiveaux });
            if (!r.ok) { toast(r.error || 'Enregistrement impossible.', 'err'); return; }
            S.subjectList = [];
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Cycle mis à jour : ' + (band === 'college' ? 'Collège' : band === 'lycee' ? 'Lycée' : 'Tous cycles'), 'ok');
            }
        },
        async toggleSubjectGrade(gradeId) {
            if (!S.subjectId) return;
            const sub = subjectList().find(x => x.id === S.subjectId);
            if (!sub) return;
            let current = (sub._allowedNiveauxExplicit && Array.isArray(sub.allowedNiveaux))
                ? sub.allowedNiveaux.slice()
                : ((typeof AdminStore !== 'undefined' && typeof AdminStore.defaultAllowedNiveauxForSubject === 'function')
                    ? AdminStore.defaultAllowedNiveauxForSubject(sub)
                    : (Array.isArray(sub.allowedNiveaux) && sub.allowedNiveaux.length ? sub.allowedNiveaux.slice() : AdminStore.getLevels().map(l => l.id)));
            if (current.includes(gradeId)) {
                current = current.filter(id => id !== gradeId);
            } else {
                current.push(gradeId);
            }
            sub.allowedNiveaux = current;
            const r = AdminStore.saveSubjectMeta(S.subjectId, { ...ADM._readSubjectMetaInputs(), allowedNiveaux: current });
            if (!r.ok) { toast(r.error || 'Enregistrement impossible.', 'err'); return; }
            S.subjectList = [];
            renderTabContent();
            await flushAdminToServer();
        },
        async setAllSubjectGrades(checked) {
            if (!S.subjectId) return;
            const sub = subjectList().find(x => x.id === S.subjectId);
            if (!sub) return;
            const allLevels = AdminStore.getLevels();
            const current = checked ? allLevels.map(l => l.id) : [];
            sub.allowedNiveaux = current;
            const r = AdminStore.saveSubjectMeta(S.subjectId, { ...ADM._readSubjectMetaInputs(), allowedNiveaux: current });
            if (!r.ok) { toast(r.error || 'Enregistrement impossible.', 'err'); return; }
            S.subjectList = [];
            renderTabContent();
            await flushAdminToServer();
        },
        setSubjectSubTab(tab) {
            S.subjectSubTab = tab;
            if (tab === 'procedural' && typeof QuestionBank === 'undefined'
                && typeof window.ensureFallbackQuestionBank === 'function' && !S._bankLoading) {
                S._bankLoading = true;
                window.ensureFallbackQuestionBank().finally(() => {
                    S._bankLoading = false;
                    if (S.subjectSubTab === 'procedural') renderTabContent();
                });
            }
            renderTabContent();
        },
        changeStudyGrade(grade) {
            S.studyGrade = grade;
            S.sequenceFilter = 'all';
            renderTabContent();
        },
        nextQuestionVariant() {
            S.questionVariant = (S.questionVariant || 0) + 1;
            renderTabContent();
            toast('Nouvelle variante n° ' + S.questionVariant + ' générée 🎲', 'ok');
        },
        resetQuestionVariant() {
            S.questionVariant = 0;
            renderTabContent();
            toast('Variante aléatoire réinitialisée.', 'ok');
        },
        async importProceduralQuestion(idx) {
            if (!S.subjectId) return;
            const sub = subjectList().find(x => x.id === S.subjectId);
            if (!sub) return;
            const procCount = Number(S.proceduralCount) || 30;
            const generated = (AdminStore.getSubjectQuestionsForGrade(sub.id, S.studyGrade, S.questionVariant, procCount) || {}).generated || [];
            const q = generated[idx];
            if (!q) { toast('Question introuvable.', 'err'); return; }
            const lessons = JSON.parse(JSON.stringify(sub.lessons || []));
            const clean = AdminStore.normalizeLesson({
                type: q.type || 'qcm',
                title: q.title || `Niveau ${lessons.length + 1} (${S.studyGrade.toUpperCase()})`,
                q: q.q || '',
                opts: q.opts,
                correct: q.correct,
                accepted: q.accepted,
                textWithBlanks: q.textWithBlanks,
                blanks: q.blanks,
                choices: q.choices,
                items: q.items,
                targets: q.targets,
                pairs: q.pairs,
                difficulty: q.difficulty,
                chapter: q.chapter || q.sequenceTitle,
                sequenceId: q.sequenceId,
                sequenceTitle: q.sequenceTitle,
                sequenceIndex: q.sequenceIndex,
                exp: q.exp || '',
            });
            lessons.push(clean);
            const r = AdminStore.saveLessons(sub.id, lessons);
            if (!r.ok) { toast(r.error || 'Erreur lors de l\'import.', 'err'); return; }
            S.subjectList = [];
            S.subjectSubTab = 'manual';
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Question importée et liée à sa séquence (niveau ' + lessons.length + ') ✔', 'ok');
            }
        },
        setSequenceFilter(seqId) {
            S.sequenceFilter = seqId || 'all';
            renderTabContent();
        },
        setProceduralCount(n) {
            S.proceduralCount = Math.min(100, Math.max(10, parseInt(n, 10) || 30));
            renderTabContent();
        },
        async sortManualLessons() {
            if (!S.subjectId) return;
            const res = AdminStore.sortSubjectLessonsBySequence(S.subjectId, S.studyGrade || '6eme');
            if (!res.ok) { toast(res.error || 'Tri impossible.', 'err'); return; }
            S.subjectList = [];
            S.editingLesson = null; S.lessonDraft = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast(`Leçons triées et liées en ${res.sequences || 1} séquence(s) (${res.count || 0} leçons) ✔`, 'ok');
            }
        },
        testLesson(i) {
            if (!S.subjectId) return;
            const sub = subjectList().find(x => x.id === S.subjectId);
            if (!sub || !sub.lessons[i]) return;
            S.testModalQuestion = JSON.parse(JSON.stringify(sub.lessons[i]));
            S.testModalAnswer = null;
            S.testModalResult = null;
            renderTabContent();
        },
        testProceduralQuestion(idx) {
            if (!S.subjectId) return;
            const procCount = Number(S.proceduralCount) || 30;
            const generated = (AdminStore.getSubjectQuestionsForGrade(S.subjectId, S.studyGrade, S.questionVariant, procCount) || {}).generated || [];
            const q = generated[idx];
            if (!q) return;
            S.testModalQuestion = JSON.parse(JSON.stringify(q));
            S.testModalAnswer = null;
            S.testModalResult = null;
            renderTabContent();
        },
        closeTestModal() {
            S.testModalQuestion = null;
            S.testModalAnswer = null;
            S.testModalResult = null;
            renderTabContent();
        },
        selectTestAnswer(ans) {
            S.testModalAnswer = ans;
            renderTabContent();
        },
        setTestTextAnswer(ans) {
            S.testModalAnswer = ans;
        },
        /** Réponse « texte à trous » saisie en liste séparée par des virgules. */
        setTestTextList(raw) {
            S.testModalAnswer = String(raw || '').split(',').map(s => s.trim());
        },
        /**
         * Synchronise le sélecteur de couleur et le champ hexadécimal de l'article de boutique.
         * @param {string} value Couleur saisie
         * @param {boolean} fromText true si la saisie vient du champ texte (#rrggbb), false du sélecteur
         */
        syncShopColor(value, fromText) {
            const v = String(value || '').trim();
            if (fromText) {
                const picker = document.getElementById('admShopColorPicker');
                if (picker && /^#[0-9a-f]{6}$/i.test(v)) picker.value = v;
            } else {
                const field = document.getElementById('admShopColor');
                if (field) field.value = v;
            }
            ADM.updateShopPreview();
        },
        setTestBlankChoice(idx, val) {
            if (!Array.isArray(S.testModalAnswer)) {
                const len = (S.testModalQuestion && Array.isArray(S.testModalQuestion.choices)) ? S.testModalQuestion.choices.length : (idx + 1);
                S.testModalAnswer = new Array(len).fill('');
            }
            S.testModalAnswer[idx] = val;
        },
        setTestDragAnswer(itemKey, targetVal) {
            if (!S.testModalAnswer || typeof S.testModalAnswer !== 'object' || Array.isArray(S.testModalAnswer)) {
                S.testModalAnswer = {};
            }
            S.testModalAnswer[itemKey] = targetVal;
        },
        submitTestAnswer() {
            const q = S.testModalQuestion;
            if (!q) return;
            const type = q.type || 'qcm';
            const isEmpty = S.testModalAnswer === null || S.testModalAnswer === undefined || S.testModalAnswer === ''
                || (type === 'drag_and_drop' && (typeof S.testModalAnswer !== 'object' || Object.keys(S.testModalAnswer).length === 0));
            if (isEmpty) {
                toast('Veuillez sélectionner ou saisir une réponse.', 'err');
                return;
            }
            let isCorrect = false;
            let correctStr = '';

            if (typeof QuizEngine !== 'undefined' && typeof QuizEngine.grade === 'function') {
                isCorrect = QuizEngine.grade(q, S.testModalAnswer);
            } else {
                if (type === 'qcm') isCorrect = Number(S.testModalAnswer) === Number(q.correct);
                else if (type === 'vrai_faux') isCorrect = Boolean(S.testModalAnswer) === Boolean(q.correct);
                else if (type === 'reponse_courte') {
                    const acc = (q.accepted || []).map(s => String(s).trim().toLowerCase());
                    isCorrect = acc.includes(String(S.testModalAnswer).trim().toLowerCase());
                } else if (type === 'drag_and_drop' && Array.isArray(q.items) && Array.isArray(q.targets)) {
                    isCorrect = q.items.length > 0 && q.items.every((it, idx) => S.testModalAnswer[it] === (q.pairs && q.pairs[it] ? q.pairs[it] : q.targets[idx]));
                } else {
                    isCorrect = false;
                }
            }

            if (type === 'qcm') {
                const opts = Array.isArray(q.opts) ? q.opts : [];
                const cIdx = Number(q.correct);
                correctStr = opts[cIdx] ? `${String.fromCharCode(65 + cIdx)}. ${opts[cIdx]}` : `Option ${String.fromCharCode(65 + cIdx)}`;
            } else if (type === 'vrai_faux') {
                correctStr = q.correct === true ? 'Vrai' : 'Faux';
            } else if (type === 'reponse_courte') {
                correctStr = (q.accepted || []).join(' ou ');
            } else if (type === 'texte_a_trous' || type === 'texte_a_choix') {
                correctStr = (q.blanks || []).map(b => (Array.isArray(b) ? b : [b]).join('/')).join(', ');
            } else {
                const items = Array.isArray(q.items) ? q.items : [];
                const targets = Array.isArray(q.targets) ? q.targets : [];
                correctStr = items.map((it, idx) => `${it} → ${(q.pairs && q.pairs[it]) || targets[idx] || ''}`).join(' ; ');
            }

            S.testModalResult = {
                isCorrect,
                correctStr,
                exp: q.exp || '',
            };
            renderTabContent();
        },
        async deleteSubject() {
            if (!S.subjectId) return;
            const sub = subjectList().find(x => x.id === S.subjectId);
            if (!sub) return;
            if (!confirm('Supprimer définitivement la matière « ' + sub.name + ' » et ses leçons ?')) return;
            const r = AdminStore.deleteCustomSubject(S.subjectId);
            if (!r.ok) { toast(r.error || 'Suppression impossible.', 'err'); return; }
            S.subjectId = null; S.subjectList = [];
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Matière supprimée.', 'ok');
            }
        },
        async resetSubject() {
            if (!S.subjectId) return;
            if (!confirm('Retirer toutes les modifications (nom, icône, leçons) de cette matière ?')) return;
            AdminStore.resetSubject(S.subjectId);
            S.subjectList = [];
            S.editingLesson = null; S.lessonDraft = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Matière rétablie à l\'original.', 'ok');
            }
        },

        /* ----- Leçons ----- */
        newLesson() {
            if (!S.subjectId) return;
            S.editingLesson = -1;
            S.lessonDraft = { type: 'qcm', title: '', q: '', opts: ['', '', '', ''], correct: 0, exp: '' };
            renderTabContent();
        },
        editLesson(i) {
            if (!S.subjectId) return;
            const sub = subjectList().find(x => x.id === S.subjectId);
            if (!sub || !sub.lessons[i]) return;
            S.editingLesson = i;
            S.lessonDraft = JSON.parse(JSON.stringify(sub.lessons[i]));
            S.lessonDraft.type = S.lessonDraft.type || 'qcm';
            renderTabContent();
        },
        cancelLesson() { S.editingLesson = null; S.lessonDraft = null; renderTabContent(); },
        updateQcmCorrectTag(selectedIdx) {
            document.querySelectorAll('.adm-correct-tag').forEach((el, i) => {
                el.style.display = (i === Number(selectedIdx)) ? '' : 'none';
            });
        },
        lessonType(type) {
            // Préserve les champs déjà saisis dans le DOM avant changement de type
            const cur = readLessonForm();
            const d = Object.assign({}, S.lessonDraft || {}, {
                title: cur.title || (S.lessonDraft && S.lessonDraft.title) || '',
                q: cur.q || (S.lessonDraft && S.lessonDraft.q) || '',
                exp: cur.exp || (S.lessonDraft && S.lessonDraft.exp) || '',
                textWithBlanks: cur.textWithBlanks || (S.lessonDraft && S.lessonDraft.textWithBlanks) || '',
            });
            const common = { title: d.title, exp: d.exp };
            S.lessonDraft = { type };
            if (type === 'qcm') Object.assign(S.lessonDraft, { q: d.q, opts: ['', '', '', ''], correct: 0 }, common);
            else if (type === 'vrai_faux') Object.assign(S.lessonDraft, { q: d.q, correct: true }, common);
            else if (type === 'reponse_courte') Object.assign(S.lessonDraft, { q: d.q, accepted: [''] }, common);
            else if (type === 'texte_a_trous') Object.assign(S.lessonDraft, { textWithBlanks: d.textWithBlanks || '', blanks: [['']] }, common);
            else if (type === 'texte_a_choix') Object.assign(S.lessonDraft, { q: d.q || '', textWithBlanks: d.textWithBlanks || '', blanks: [['']], choices: [['', '']] }, common);
            else Object.assign(S.lessonDraft, { q: d.q, items: ['', ''], targets: ['', ''] }, common);
            renderTabContent();
        },
        async lessonSave() {
            if (!S.subjectId) return;
            const lesson = readLessonForm();
            const err = AdminStore.validateLesson(lesson);
            if (err) { setError('admLessonErr', err); return; }
            const clean = AdminStore.normalizeLesson(lesson);
            const sub = subjectList().find(x => x.id === S.subjectId);
            if (!sub) return;
            const lessons = JSON.parse(JSON.stringify(sub.lessons || []));
            if (S.editingLesson === -1) lessons.push(clean);
            else lessons[S.editingLesson] = clean;
            const r = AdminStore.saveLessons(S.subjectId, lessons);
            if (!r.ok) { setError('admLessonErr', r.error || 'Enregistrement impossible.'); return; }
            S.subjectList = [];
            S.editingLesson = null; S.lessonDraft = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Leçon enregistrée ✔', 'ok');
            }
        },
        async deleteLesson(i) {
            if (!S.subjectId) return;
            if (!confirm('Supprimer la leçon ' + (i + 1) + ' ?')) return;
            const sub = subjectList().find(x => x.id === S.subjectId);
            if (!sub) return;
            const lessons = JSON.parse(JSON.stringify(sub.lessons || []));
            if (lessons.length <= 1) { toast('Une matière doit garder au moins une leçon.', 'err'); return; }
            lessons.splice(i, 1);
            const r = AdminStore.saveLessons(S.subjectId, lessons);
            if (!r.ok) { toast(r.error || 'Suppression impossible.', 'err'); return; }
            S.subjectList = [];
            S.editingLesson = null; S.lessonDraft = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Leçon supprimée.', 'ok');
            }
        },
        async lessonMove(i, dir) {
            if (!S.subjectId) return;
            const sub = subjectList().find(x => x.id === S.subjectId);
            if (!sub) return;
            const lessons = JSON.parse(JSON.stringify(sub.lessons || []));
            const j = i + dir;
            if (j < 0 || j >= lessons.length) return;
            const tmp = lessons[i]; lessons[i] = lessons[j]; lessons[j] = tmp;
            const r = AdminStore.saveLessons(S.subjectId, lessons);
            if (!r.ok) { toast(r.error || 'Déplacement impossible.', 'err'); return; }
            S.subjectList = [];
            if (S.editingLesson === i) S.editingLesson = j;
            else if (S.editingLesson === j) S.editingLesson = i;
            renderTabContent();
            await flushAdminToServer();
        },

        /* ----- Boutique ----- */
        setShopCategory(cat) {
            S.shopCategory = cat;
            renderTabContent();
        },
        newShopItem() {
            S.editingShopItem = {
                _isNew: true,
                id: '',
                name: '',
                category: S.shopCategory && S.shopCategory !== 'all' ? S.shopCategory : 'aura',
                cost: 100,
                color: '#c8a84b',
                img: '',
                desc: '',
                disabled: false
            };
            renderTabContent();
        },
        editShopItem(id) {
            const item = AdminStore.getShopItem(id);
            if (!item) return;
            S.editingShopItem = JSON.parse(JSON.stringify(item));
            renderTabContent();
        },
        cancelShopItem() {
            S.editingShopItem = null;
            renderTabContent();
        },
        updateShopPreview() {
            const name = (document.getElementById('admShopName') || {}).value || 'Nom de l\'article';
            const rawCost = parseInt((document.getElementById('admShopCost') || {}).value || '0', 10);
            const cost = Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : 0;
            const color = safeHex((document.getElementById('admShopColor') || {}).value, '#c8a84b');
            const img = ((document.getElementById('admShopImg') || {}).value || '').trim();

            const category = (document.getElementById('admShopCategory') || {}).value || 'aura';

            const t = document.getElementById('admPreviewTitle');
            const c = document.getElementById('admPreviewCost');
            const visual = document.getElementById('admPreviewVisual');
            const label = document.getElementById('admShopColorLabel');
            if (t) t.textContent = name;
            if (c) c.innerHTML = `${ico('coin', 13, 'gold')} ` + (cost === 0 ? 'Offert' : cost + ' pièces');
            if (visual) visual.innerHTML = shopPreviewVisual(category, color, img, name);
            if (label) label.textContent = shopColorLabel(category);
        },
        async saveShopItem() {
            const id = (document.getElementById('admShopId') || {}).value || '';
            const name = (document.getElementById('admShopName') || {}).value || '';
            const category = (document.getElementById('admShopCategory') || {}).value || 'aura';
            const cost = parseInt((document.getElementById('admShopCost') || {}).value || '0', 10);
            const color = (document.getElementById('admShopColor') || {}).value || '#c8a84b';
            const img = (document.getElementById('admShopImg') || {}).value || '';
            const desc = (document.getElementById('admShopDesc') || {}).value || '';
            const disabled = Boolean((document.getElementById('admShopDisabled') || {}).checked);

            const r = AdminStore.saveShopItem({ id, name, category, cost, color, img, desc, disabled });
            if (!r.ok) {
                setError('admShopErr', r.error || 'Erreur d\'enregistrement.');
                return;
            }
            S.editingShopItem = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Article « ' + name + ' » enregistré ✔', 'ok');
            }
        },
        async deleteShopItem(id) {
            const item = AdminStore.getShopItem(id);
            if (!item) return;
            if (!confirm('Supprimer ou masquer l\'article « ' + item.name + ' » de la boutique ?')) return;
            AdminStore.deleteShopItem(id);
            if (S.editingShopItem && S.editingShopItem.id === id) S.editingShopItem = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Article supprimé de la boutique.', 'ok');
            }
        },
        async resetShopItems() {
            if (!confirm('Rétablir tous les articles par défaut de la boutique ?')) return;
            AdminStore.resetShopItems();
            S.editingShopItem = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Boutique réinitialisée aux articles d\'origine.', 'ok');
            }
        },

        /* ----- Récompenses & Économie ----- */
        async rewardsSave() {
            const xpBase = parseInt((document.getElementById('admRwXpBase') || {}).value, 10);
            const coinsBase = parseInt((document.getElementById('admRwCoinsBase') || {}).value, 10);
            const chronoBonusMaxXp = parseInt((document.getElementById('admRwChronoXp') || {}).value, 10);
            const dailyChestCoins = parseInt((document.getElementById('admRwDailyChest') || {}).value, 10);
            const firstTryBonusXp = parseInt((document.getElementById('admRwFirstTryXp') || {}).value, 10);
            const questRewardMultiplier = parseFloat((document.getElementById('admRwQuestMult') || {}).value);
            const startingCoins = parseInt((document.getElementById('admRwStartingCoins') || {}).value, 10);
            const xpPerPlayerLevel = parseInt((document.getElementById('admRwXpPerLevel') || {}).value, 10);
            const comboMultiplierMax = parseFloat((document.getElementById('admRwComboMax') || {}).value);
            const extraTimeBonusSeconds = parseInt((document.getElementById('admRwExtraTimeSec') || {}).value, 10);
            const dailyQuestsCount = parseInt((document.getElementById('admRwDailyCount') || {}).value, 10);
            const loginQuestXp = parseInt((document.getElementById('admRwLoginXp') || {}).value, 10);
            const loginQuestCoins = parseInt((document.getElementById('admRwLoginCoins') || {}).value, 10);

            const r = AdminStore.saveRewardsConfig({
                xpBase, coinsBase, chronoBonusMaxXp, dailyChestCoins, firstTryBonusXp, questRewardMultiplier,
                startingCoins, xpPerPlayerLevel, comboMultiplierMax, extraTimeBonusSeconds,
                dailyQuestsCount, loginQuestXp, loginQuestCoins,
            });
            if (!r.ok) {
                toast(r.error || 'Erreur lors de la sauvegarde des récompenses.', 'err');
                return;
            }
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Récompenses et paramètres économiques enregistrés ✔', 'ok');
            }
        },
        async rewardsReset() {
            if (!confirm('Rétablir les récompenses par défaut ?')) return;
            AdminStore.resetRewardsConfig();
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Récompenses rétablies par défaut.', 'ok');
            }
        },
        async grantPlayerReward(xp, coins, reset = false) {
            let currentXp = parseInt(DB.getOption('dash_xp') || '0', 10);
            if (!Number.isFinite(currentXp)) currentXp = 0;
            const defaultCoins = (typeof AdminStore !== 'undefined' && AdminStore.getRewardsConfig)
                ? (Number(AdminStore.getRewardsConfig().startingCoins) || 30)
                : 30;
            let currentCoins = parseInt(DB.getOption('dash_coins') || String(defaultCoins), 10);
            if (!Number.isFinite(currentCoins)) currentCoins = defaultCoins;
            if (reset) {
                currentXp = 0;
                currentCoins = defaultCoins;
                DB.saveOption('dash_xp', '0');
                DB.saveOption('dash_coins', String(defaultCoins));
                toast(`Portefeuille local réinitialisé à ${defaultCoins} pièces.`, 'ok');
            } else {
                const addXp = Number.isFinite(Number(xp)) ? Number(xp) : 0;
                const addCoins = Number.isFinite(Number(coins)) ? Number(coins) : 0;
                currentXp += addXp;
                currentCoins += addCoins;
                DB.saveOption('dash_xp', String(currentXp));
                DB.saveOption('dash_coins', String(currentCoins));
                toast(`Ajouté avec succès : +${addXp} XP et +${addCoins} pièces !`, 'ok');
            }
            try { await refreshMembers(); } catch { }
        },

        /* ----- Pool des Quêtes Quotidiennes ----- */
        qField(idx, field, val) {
            if (!S.questsDraft || !S.questsDraft[idx]) return;
            if (field === 'target' || field === 'xp' || field === 'coins') {
                S.questsDraft[idx][field] = Math.max(0, parseInt(val, 10) || 0);
            } else {
                S.questsDraft[idx][field] = val;
            }
        },
        qAdd() {
            if (!S.questsDraft) S.questsDraft = AdminStore.getQuestPool();
            S.questsDraft.push({
                type: 'levels',
                icon: '🎯',
                title: 'Nouvelle mission quotidienne',
                target: 3,
                xp: 25,
                coins: 15,
                color: '#4cc9f0',
                enabled: true,
            });
            renderTabContent();
        },
        qDelete(idx) {
            if (!S.questsDraft || S.questsDraft.length <= 1) return;
            S.questsDraft.splice(idx, 1);
            renderTabContent();
        },
        async questsSave() {
            if (!S.questsDraft) return;
            const r = AdminStore.saveQuestPool(S.questsDraft);
            if (!r.ok) { toast(r.error || 'Enregistrement impossible.', 'err'); return; }
            S.questsDraft = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Pool de quêtes quotidiennes enregistré ✔', 'ok');
            }
        },
        async questsReset() {
            if (!confirm('Rétablir le pool de quêtes quotidiennes par défaut ?')) return;
            AdminStore.resetQuestPool();
            S.questsDraft = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Pool de quêtes rétabli par défaut.', 'ok');
            }
        },
        refreshTodayQuests() {
            if (typeof DailyQuests !== 'undefined' && typeof DailyQuests.resetToday === 'function') {
                DailyQuests.resetToday();
                toast('Quêtes du jour régénérées immédiatement ✔', 'ok');
            } else {
                toast('Module DailyQuests indisponible.', 'err');
            }
        },

        /* ----- Prévisualisation Vue Élève ----- */
        openStudentPreview() {
            const levels = (typeof AdminStore !== 'undefined' && AdminStore.getLevels) ? AdminStore.getLevels() : [];
            S.studentPreview = { niveau: levels[0] ? levels[0].id : '6eme', filiere: 'generale' };
            render();
        },
        updateStudentPreview(niv, fil) {
            if (!S.studentPreview) S.studentPreview = { niveau: '6eme', filiere: 'generale' };
            if (niv !== null) S.studentPreview.niveau = niv;
            if (fil !== null) S.studentPreview.filiere = fil;
            render();
        },
        closeStudentPreview() {
            S.studentPreview = null;
            render();
        },

        /* ----- Éditeur complet Progression & Suivi d'un compte (délégué à js/admin/member-data-modal.js) ----- */
        async openMemberGameData(email, inspectNiveau = null) {
            const mod = window.EduAdminMemberDataModal;
            if (!mod) { toast('Module d\'édition progression indisponible.', 'err'); return; }
            const prevTab = (S.memberDataModal && S.memberDataModal.email === email) ? S.memberDataModal.subTab : 'general';
            S.memberDataModal = { email, loading: true, saving: false, subTab: prevTab, subSearch: '', badgeSearch: '', shopSearch: '', data: null };
            renderTabContent();
            try {
                S.memberDataModal = await mod.load(email, inspectNiveau, prevTab);
                renderTabContent();
            } catch (err) {
                S.memberDataModal = null;
                renderTabContent();
                toast((err && err.message) || 'Impossible de charger les données du compte.', 'err');
            }
        },
        closeMemberGameData() {
            S.memberDataModal = null;
            renderTabContent();
        },
        mdTab(tab) {
            if (!S.memberDataModal) return;
            S.memberDataModal.subTab = tab;
            renderTabContent();
        },
        mdSearch(key, val, focusId = '') {
            if (!S.memberDataModal) return;
            S.memberDataModal[key] = String(val || '');
            renderTabContent();
            if (focusId) {
                const el = document.getElementById(focusId);
                if (el) {
                    el.focus();
                    try { el.setSelectionRange(el.value.length, el.value.length); } catch { }
                }
            }
        },
        mdSetField(key, val, rerender = false) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            S.memberDataModal.data[key] = val;
            if (key === 'niveau' && AdminStore.isFiliereApplicable(val) && typeof AdminStore.resolveFiliereForNiveau === 'function') {
                S.memberDataModal.data.filiere = AdminStore.resolveFiliereForNiveau(S.memberDataModal.data.filiere || 'generale', val);
            }
            if (rerender) renderTabContent();
        },
        mdSetStreak(key, val) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            S.memberDataModal.data.streakData[key] = Math.max(0, Number(val) || 0);
        },
        mdToggleClass(cid, checked) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            const list = new Set((S.memberDataModal.data.classIds || []).map(Number));
            if (checked) list.add(Number(cid));
            else list.delete(Number(cid));
            S.memberDataModal.data.classIds = Array.from(list);
        },
        async mdSwitchInspectNiveau(niv) {
            if (!S.memberDataModal) return;
            await ADM.openMemberGameData(S.memberDataModal.email, niv);
        },
        mdSetSubProgress(subId, completed, defaultStars, rerender = false) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            const map = S.memberDataModal.data.subjectProgress;
            const cur = map[subId] || { completed: 0, defaultStars: 3 };
            if (completed !== null && completed !== undefined) cur.completed = Math.max(0, Math.min(100, Math.round(Number(completed) || 0)));
            if (defaultStars !== null && defaultStars !== undefined) cur.defaultStars = Math.max(1, Math.min(3, Math.round(Number(defaultStars) || 3)));
            map[subId] = cur;
            S.memberDataModal.dirtySubjects[subId] = true;
            if (rerender) renderTabContent();
        },
        mdBulkProgress(completed, defaultStars) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            const allSubs = (AdminStore.applyOverrides && AdminStore.getDefaultSubjects)
                ? AdminStore.applyOverrides(AdminStore.getDefaultSubjects())
                : [];
            const q = String(S.memberDataModal.subSearch || '').trim().toLowerCase();
            allSubs.filter(s => !q || (s.name + ' ' + s.id).toLowerCase().includes(q)).forEach(s => {
                S.memberDataModal.data.subjectProgress[s.id] = { completed, defaultStars };
                S.memberDataModal.dirtySubjects[s.id] = true;
            });
            renderTabContent();
        },
        mdSetAdaptiveTier(bucketKey, tier) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            const map = S.memberDataModal.data.adaptiveBuckets;
            map[bucketKey] = Object.assign({ seenCount: 0, recentCount: 0, streak: 0 }, map[bucketKey] || {}, { tier });
            S.memberDataModal.dirtyAdaptive[bucketKey] = tier;
        },
        mdToggleBadge(id, checked) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            const set = new Set(S.memberDataModal.data.badges || []);
            if (checked) set.add(id);
            else set.delete(id);
            S.memberDataModal.data.badges = Array.from(set);
            renderTabContent();
        },
        mdAllBadges(unlock) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            S.memberDataModal.data.badges = unlock ? (AdminStore.getBadges ? AdminStore.getBadges().map(b => b.id) : []) : [];
            renderTabContent();
        },
        mdSetBooster(id, qty) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            S.memberDataModal.data.boosters[id] = Math.max(0, Math.min(99, Math.round(Number(qty) || 0)));
        },
        mdSetEquipped(slot, val) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            S.memberDataModal.data.equipped[slot] = String(val || '');
            if (val && slot !== 'title' && !S.memberDataModal.data.ownedSkins.includes(val)) {
                S.memberDataModal.data.ownedSkins.push(val);
            }
        },
        mdToggleSkin(id, checked) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            const set = new Set(S.memberDataModal.data.ownedSkins || []);
            if (checked) set.add(id);
            else set.delete(id);
            S.memberDataModal.data.ownedSkins = Array.from(set);
            renderTabContent();
        },
        mdAllSkins(grantAll) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            const allShop = AdminStore.getShopItems ? AdminStore.getShopItems().filter(i => i.category !== 'booster') : [];
            S.memberDataModal.data.ownedSkins = grantAll
                ? allShop.map(i => i.id)
                : allShop.filter(i => (Number(i.cost) || 0) === 0).map(i => i.id);
            renderTabContent();
        },
        mdSetQuestsAction(act) {
            if (!S.memberDataModal || !S.memberDataModal.data) return;
            S.memberDataModal.data.questsAction = act;
            renderTabContent();
        },
        async saveMemberGameData() {
            const m = S.memberDataModal;
            const mod = window.EduAdminMemberDataModal;
            if (!m || !m.data || !mod || m.saving) return;
            m.saving = true;
            renderTabContent();
            try {
                await mod.save(m);
                toast('Progression et données de suivi enregistrées ✔', 'ok');
                await refreshMembers();
                await ADM.openMemberGameData(m.email, m.data.inspectNiveau);
            } catch (err) {
                if (S.memberDataModal) S.memberDataModal.saving = false;
                renderTabContent();
                toast((err && err.message) || 'Erreur lors de la sauvegarde.', 'err');
            }
        },

        /* ----- Membres ----- */
        async addMember() {
            const email = (document.getElementById('admNewEmail') || {}).value || '';
            const pseudo = (document.getElementById('admNewPseudo') || {}).value || '';
            const pass = (document.getElementById('admNewPass') || {}).value || '';
            const role = (document.getElementById('admNewRole') || {}).value || 'eleve';
            if ((role === 'admin' || role === 'enseignant') && DB.validateAdminPassword) {
                const pwCheck = DB.validateAdminPassword(pass);
                if (!pwCheck.ok) { toast(pwCheck.error, 'err'); return; }
            }
            const r = await DB.createLocalMember(email, pseudo, pass, role);
            if (!r.ok) { toast(r.error || 'Création impossible.', 'err'); return; }
            if (DB.appendAdminAudit) DB.appendAdminAudit('member_created', `Création du compte ${email} (${role})`);
            await refreshMembers();
            renderTabContent();
            toast('Compte « ' + pseudo + ' » créé ✔', 'ok');
        },
        async setRole(email, role) {
            const r = await DB.updateLocalMember(email, { role });
            if (!r.ok) { toast(r.error || 'Changement impossible.', 'err'); }
            else {
                if (DB.appendAdminAudit) DB.appendAdminAudit('member_role', `Rôle de ${email} → ${role}`);
                toast('Rôle mis à jour ✔', 'ok');
            }
            await refreshMembers();
            renderTabContent();
        },
        async setMemberGrade(email, niveau) {
            const member = S.members.find(x => x.email === email);
            const payload = { niveau };
            if (AdminStore.isFiliereApplicable(niveau) && typeof AdminStore.resolveFiliereForNiveau === 'function') {
                payload.filiere = AdminStore.resolveFiliereForNiveau((member && member.filiere) || 'generale', niveau);
            }
            const r = await DB.updateLocalMemberData(email, payload);
            if (!r.ok) { toast(r.error || 'Modification impossible.', 'err'); }
            else { toast('Classe mise à jour : ' + AdminStore.levelLabel(niveau) + ' ✔', 'ok'); }
            await refreshMembers();
            renderTabContent();
        },
        async setMemberFiliere(email, filiere) {
            const r = await DB.updateLocalMemberData(email, { filiere });
            if (!r.ok) { toast(r.error || 'Modification impossible.', 'err'); }
            else { toast('Filière mise à jour : ' + AdminStore.filiereLabel(filiere) + ' ✔', 'ok'); }
            await refreshMembers();
            renderTabContent();
        },
        async bonusMember(email) {
            const st = DB.getLocalMemberStats(email);
            const r = await DB.updateLocalMemberData(email, { xp: (st.xp || 0) + 50, coins: (st.coins ?? 30) + 100 });
            if (!r.ok) { toast(r.error || 'Attribution impossible.', 'err'); }
            else { toast('+50 XP et +100 pièces offerts ✔', 'ok'); }
            await refreshMembers();
            renderTabContent();
        },
        async resetMemberProgress(email, username) {
            if (!confirm(`Réinitialiser toute la progression (XP, pièces, niveaux, succès) du compte « ${username} » ?`)) return;
            const r = await DB.updateLocalMemberData(email, { resetProgress: true });
            if (!r.ok) { toast(r.error || 'Réinitialisation impossible.', 'err'); }
            else { toast(`Progression de « ${username} » réinitialisée.`, 'ok'); }
            await refreshMembers();
            renderTabContent();
        },
        async renameMember(email, currentName) {
            const name = prompt('Nouveau pseudo pour « ' + currentName + ' » :', currentName);
            if (name === null) return;
            const me = DB.getCurrentUser();
            const r = me && me.email === email
                ? await DB.updateProfile({ username: name })
                : await DB.updateLocalMember(email, { username: name });
            if (!r.ok) { toast(r.error || 'Modification impossible.', 'err'); }
            else { toast('Pseudo mis à jour ✔', 'ok'); }
            await refreshMembers();
            renderTabContent();
        },
        async resetPass(email) {
            const target = S.members.find(m => m.email === email);
            const isAdminTarget = Boolean(target && target.role === 'admin');
            const pw = prompt('Nouveau mot de passe pour ' + email + (isAdminTarget ? ' (8 car. min., lettre + chiffre) :' : ' (6 caractères minimum) :'));
            if (!pw) return;
            if (isAdminTarget && DB.validateAdminPassword) {
                const pwCheck = DB.validateAdminPassword(pw);
                if (!pwCheck.ok) { toast(pwCheck.error, 'err'); return; }
            }
            const me = DB.getCurrentUser();
            let currentPassword = '';
            if (me && me.email === email) {
                // Sécurité : le serveur exige le mot de passe actuel pour modifier son propre mot de passe
                currentPassword = prompt('Mot de passe ACTUEL de votre compte (confirmation) :') || '';
                if (!currentPassword) return;
            }
            let confirmPassword = '';
            if (isAdminTarget && !(me && me.email === email)) {
                // Sécurité : le serveur exige VOTRE mot de passe pour modifier celui d'un autre administrateur
                confirmPassword = prompt('Confirmez VOTRE mot de passe administrateur :') || '';
                if (!confirmPassword) return;
            }
            const r = me && me.email === email
                ? await DB.updateProfile({ password: pw, currentPassword })
                : await DB.updateLocalMember(email, confirmPassword ? { password: pw, confirmPassword } : { password: pw });
            if (!r.ok) { toast(r.error || 'Modification impossible.', 'err'); }
            else {
                if (DB.appendAdminAudit) DB.appendAdminAudit('password_reset', `Mot de passe réinitialisé pour ${email}`);
                toast('Mot de passe réinitialisé ✔', 'ok');
            }
        },
        async toggleSuspendMember(email, suspend) {
            const api = window.EduAdminApi;
            if (!api || !api.isSqlMode()) { toast('La suspension nécessite le mode SQL.', 'err'); return; }
            let reason = '';
            if (suspend) {
                const r = prompt(`Motif de suspension temporaire pour ${email} (optionnel) :`, '');
                if (r === null) return;
                reason = r.trim();
            }
            try {
                await api.post('members.php', { action: 'suspend', email, suspend, reason });
                toast(suspend ? `Compte ${email} suspendu ✔` : `Compte ${email} réactivé ✔`, 'ok');
                await refreshMembers();
                renderTabContent();
            } catch (err) {
                toast((err && err.message) || 'Action impossible.', 'err');
            }
        },
        async revokeMemberSessions(email) {
            const api = window.EduAdminApi;
            if (!api || !api.isSqlMode()) { toast('Nécessite le mode SQL.', 'err'); return; }
            if (!confirm(`Déconnecter ${email} de tous ses appareils ? Il devra se reconnecter partout.`)) return;
            try {
                const res = await api.post('members.php', { action: 'revoke_sessions', email });
                toast(`Appareils de ${email} déconnectés ✔ (${res.revokedDevices || 0} jeton(s) « rester connecté » révoqué(s))`, 'ok');
            } catch (err) {
                toast((err && err.message) || 'Action impossible.', 'err');
            }
        },
        async issueTempPassword(email) {
            const api = window.EduAdminApi;
            if (!api || !api.isSqlMode()) { toast('Nécessite le mode SQL.', 'err'); return; }
            if (!confirm(`Générer un mot de passe temporaire à usage unique pour ${email} ?`)) return;
            const target = S.members.find(m => m.email === email);
            let confirmPassword = '';
            if (target && target.role === 'admin') {
                // Sécurité : le serveur exige VOTRE mot de passe pour réinitialiser un autre administrateur
                confirmPassword = prompt('Confirmez VOTRE mot de passe administrateur :') || '';
                if (!confirmPassword) return;
            }
            try {
                const res = await api.post('members.php', confirmPassword
                    ? { action: 'reset_temp_password', email, confirmPassword }
                    : { action: 'reset_temp_password', email });
                prompt(`Mot de passe temporaire généré pour ${email} (copiez-le maintenant, il ne sera plus affiché) :`, res.tempPassword || '');
                toast('Mot de passe temporaire généré ✔', 'ok');
            } catch (err) {
                toast((err && err.message) || 'Génération impossible.', 'err');
            }
        },
        async promoteLevelBatch() {
            const api = window.EduAdminApi;
            if (!api || !api.isSqlMode()) { toast('Le passage d\'année nécessite le mode SQL.', 'err'); return; }
            const fromNiveau = (document.getElementById('admPromoFrom') || {}).value || '';
            const toNiveau = (document.getElementById('admPromoTo') || {}).value || '';
            if (!fromNiveau || !toNiveau || fromNiveau === toNiveau) {
                toast('Choisissez deux niveaux différents.', 'err');
                return;
            }
            if (!confirm(`Passer TOUS les élèves de « ${fromNiveau} » vers « ${toNiveau} » ?`)) return;
            try {
                const res = await api.post('members.php', { action: 'promote_batch', fromNiveau, toNiveau });
                toast(`${res.promoted || 0} élève(s) promu(s) vers ${toNiveau} ✔`, 'ok');
                await refreshMembers();
                renderTabContent();
            } catch (err) {
                toast((err && err.message) || 'Promotion impossible.', 'err');
            }
        },
        async deleteMember(email, username) {
            if (!confirm('Supprimer définitivement le compte « ' + username + ' » (' + email + ') ?')) return;
            const r = await DB.deleteLocalMember(email);
            if (!r.ok) { toast(r.error || 'Suppression impossible.', 'err'); return; }
            if (DB.appendAdminAudit) DB.appendAdminAudit('member_deleted', `Suppression du compte ${email}`);
            await refreshMembers();
            renderTabContent();
            toast('Compte supprimé.', 'ok');
        },

        /* ----- Réglages ----- */
        onSettingsDefaultNiveauChange(niveau) {
            const sel = document.getElementById('admSiteDefaultFiliere');
            if (!sel || typeof AdminStore === 'undefined') return;
            const filOpts = (AdminStore.isFiliereApplicable(niveau) && typeof AdminStore.getFilieresForNiveau === 'function')
                ? AdminStore.getFilieresForNiveau(niveau)
                : AdminStore.getFilieres();
            const curVal = sel.value || 'generale';
            const resolved = (AdminStore.isFiliereApplicable(niveau) && typeof AdminStore.resolveFiliereForNiveau === 'function')
                ? AdminStore.resolveFiliereForNiveau(curVal, niveau)
                : curVal;
            sel.innerHTML = filOpts.map(f => `<option value="${esc(f.id)}"${resolved === f.id ? ' selected' : ''}>${esc(f.icon || '🧭')} ${esc(f.label)}</option>`).join('');
            if (filOpts.length && !filOpts.some(f => f.id === sel.value)) {
                sel.value = filOpts[0].id;
            }
        },
        async saveSiteSettings() {
            const title = (document.getElementById('admSiteTitle') || {}).value;
            const tagline = (document.getElementById('admSiteTagline') || {}).value;
            const announcement = (document.getElementById('admSiteAnnouncement') || {}).value;
            const exitTitle = (document.getElementById('admSiteExitTitle') || {}).value;
            const exitSubtitle = (document.getElementById('admSiteExitSubtitle') || {}).value;
            const dashboardFooterNote = (document.getElementById('admSiteDashFooter') || {}).value;
            const defaultNiveau = (document.getElementById('admSiteDefaultNiveau') || {}).value || '6eme';
            const rawDefaultFiliere = (document.getElementById('admSiteDefaultFiliere') || {}).value || 'generale';
            const defaultFiliere = (AdminStore.isFiliereApplicable(defaultNiveau) && typeof AdminStore.resolveFiliereForNiveau === 'function')
                ? AdminStore.resolveFiliereForNiveau(rawDefaultFiliere, defaultNiveau)
                : rawDefaultFiliere;
            const quizTimerSeconds = parseInt((document.getElementById('admSiteTimer') || {}).value, 10);
            const chronoUrgentSeconds = parseInt((document.getElementById('admSiteChronoUrgent') || {}).value, 10);
            const sessionDurationDays = parseInt((document.getElementById('admSiteSessionDays') || {}).value, 10);
            const xpMultiplier = parseFloat((document.getElementById('admSiteXpMult') || {}).value);
            const coinMultiplier = parseFloat((document.getElementById('admSiteCoinMult') || {}).value);
            const minPasswordLength = parseInt((document.getElementById('admSiteMinPwLen') || {}).value, 10);
            const loginMaxAttempts = parseInt((document.getElementById('admSiteLoginMax') || {}).value, 10);
            const tempPasswordTtlHours = parseInt((document.getElementById('admSiteTempPwTtl') || {}).value, 10);
            const initialPasswordTtlDays = parseInt((document.getElementById('admSiteInitialPwDays') || {}).value, 10);
            const sessionAbsoluteMaxDays = parseInt((document.getElementById('admSiteSessionAbsDays') || {}).value, 10);
            const teacherEmailAddRequiresConsent = Boolean((document.getElementById('admSiteTeacherEmailConsent') || {}).checked);
            const logRetentionDays = parseInt((document.getElementById('admSiteLogDays') || {}).value, 10);
            const logTruncateIp = Boolean((document.getElementById('admSiteLogTruncIp') || {}).checked);
            const inactiveStudentPurgeMonths = parseInt((document.getElementById('admSiteInactiveMonths') || {}).value, 10);
            const teacherMessageRetentionDays = parseInt((document.getElementById('admSiteMsgDays') || {}).value, 10);
            const maxXpPerDay = parseInt((document.getElementById('admSiteMaxXpDay') || {}).value, 10);
            const maxCoinsPerDay = parseInt((document.getElementById('admSiteMaxCoinsDay') || {}).value, 10);
            const aiDailyGlobalQuota = parseInt((document.getElementById('admSiteAiQuota') || {}).value, 10);
            const loginMaxPerIp = parseInt((document.getElementById('admSiteLoginMaxIp') || {}).value, 10);
            const registerMaxPerIpPerHour = parseInt((document.getElementById('admSiteRegMaxIp') || {}).value, 10);
            const maxXpDeltaPerSync = parseInt((document.getElementById('admSiteMaxXpDelta') || {}).value, 10);
            const maxCoinsDeltaPerSync = parseInt((document.getElementById('admSiteMaxCoinsDelta') || {}).value, 10);
            const sfxVol = parseInt((document.getElementById('admSiteSfxVol') || {}).value, 10);
            const musVol = parseInt((document.getElementById('admSiteMusVol') || {}).value, 10);
            const allowRegistration = Boolean((document.getElementById('admSiteAllowReg') || {}).checked);
            const allowGuestMode = Boolean((document.getElementById('admSiteAllowGuest') || {}).checked);
            const allowClassSwitch = Boolean((document.getElementById('admSiteAllowClassSwitch') || {}).checked);
            const allowClassJoin = Boolean((document.getElementById('admSiteAllowClassJoin') || {}).checked);
            const allowQuestionReporting = Boolean((document.getElementById('admSiteAllowReporting') || {}).checked);
            const soundEnabledByDefault = Boolean((document.getElementById('admSiteSoundDef') || {}).checked);
            const showAudioToggleButton = Boolean((document.getElementById('admSiteShowAudioBtn') || {}).checked);
            const enableShop = Boolean((document.getElementById('admSiteEnableShop') || {}).checked);
            const enableBoosters = Boolean((document.getElementById('admSiteEnableBoosters') || {}).checked);
            const enableQuests = Boolean((document.getElementById('admSiteEnableQuests') || {}).checked);
            const enableBadges = Boolean((document.getElementById('admSiteEnableBadges') || {}).checked);
            const enableChrono = Boolean((document.getElementById('admSiteEnableChrono') || {}).checked);
            const chronoEnabledByDefault = Boolean((document.getElementById('admSiteChronoDef') || {}).checked);
            const showHintsInQuiz = Boolean((document.getElementById('admSiteShowHints') || {}).checked);
            const showExplanationsAfterAnswer = Boolean((document.getElementById('admSiteShowExplanations') || {}).checked);
            const showStreakAndCombo = Boolean((document.getElementById('admSiteShowStreakCombo') || {}).checked);
            const strictStarsAntiCheat = Boolean((document.getElementById('admSiteStrictStars') || {}).checked);
            const strictCollegeSubjects = Boolean((document.getElementById('admSiteStrictCollege') || {}).checked);
            const hideGradeDuringQuiz = Boolean((document.getElementById('admSiteHideGradeQuiz') || {}).checked);
            const showExpulsionTransition = Boolean((document.getElementById('admSiteExpulsion') || {}).checked);
            const confirmBeforeQuit = Boolean((document.getElementById('admSiteConfirmQuit') || {}).checked);
            const logoutOnQuit = Boolean((document.getElementById('admSiteLogoutQuit') || {}).checked);
            const enableParticlesByDefault = Boolean((document.getElementById('admSiteEnableParticles') || {}).checked);
            const enableConfetti = Boolean((document.getElementById('admSiteEnableConfetti') || {}).checked);
            const allowClientAppearance = Boolean((document.getElementById('admSiteAllowClientApp') || {}).checked);
            const defaultTheme = (document.getElementById('admSiteDefTheme') || {}).value || 'default';
            const defaultUiPreset = (document.getElementById('admSiteDefUiPreset') || {}).value || 'default';
            const defaultUiColor = (document.getElementById('admSiteDefUiColor') || {}).value || '#0d1f3a';
            const defaultUiAccent = (document.getElementById('admSiteDefUiAccent') || {}).value || '#c8a84b';
            const defaultBtnPreset = (document.getElementById('admSiteDefBtnPreset') || {}).value || 'default';
            const defaultBtnColor = (document.getElementById('admSiteDefBtnColor') || {}).value || '#24354f';
            const defaultBtnBrightness = parseInt((document.getElementById('admSiteDefBtnBright') || {}).value, 10);
            const maintenanceMode = Boolean((document.getElementById('admSiteMaintMode') || {}).checked);
            const maintenanceMessage = (document.getElementById('admSiteMaintMsg') || {}).value || '';

            const r = AdminStore.saveSiteConfig({
                title, tagline, announcement, exitTitle, exitSubtitle, dashboardFooterNote,
                defaultNiveau, defaultFiliere,
                quizTimerSeconds, chronoUrgentSeconds, sessionDurationDays,
                xpMultiplier, coinMultiplier,
                minPasswordLength, loginMaxAttempts, maxXpDeltaPerSync, maxCoinsDeltaPerSync,
                tempPasswordTtlHours, initialPasswordTtlDays, sessionAbsoluteMaxDays, teacherEmailAddRequiresConsent,
                logRetentionDays, logTruncateIp, inactiveStudentPurgeMonths, teacherMessageRetentionDays,
                maxXpPerDay, maxCoinsPerDay, aiDailyGlobalQuota, loginMaxPerIp, registerMaxPerIpPerHour,
                sfxVolume: isNaN(sfxVol) ? 0.6 : sfxVol / 100,
                musicVolume: isNaN(musVol) ? 0.35 : musVol / 100,
                allowRegistration, allowGuestMode, allowClassSwitch, allowClassJoin, allowQuestionReporting,
                soundEnabledByDefault, showAudioToggleButton,
                enableShop, enableBoosters, enableQuests, enableBadges, enableChrono, chronoEnabledByDefault,
                showHintsInQuiz, showExplanationsAfterAnswer, showStreakAndCombo,
                strictStarsAntiCheat, strictCollegeSubjects,
                hideGradeDuringQuiz, showExpulsionTransition, confirmBeforeQuit, logoutOnQuit,
                enableParticlesByDefault, enableConfetti,
                allowClientAppearance, defaultTheme, defaultUiPreset, defaultUiColor, defaultUiAccent,
                defaultBtnPreset, defaultBtnColor, defaultBtnBrightness,
                maintenanceMode, maintenanceMessage
            });
            if (!r.ok) { toast(r.error || 'Erreur lors de la sauvegarde.', 'err'); return; }
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Configuration intégrale du site enregistrée ✔', 'ok');
            }
        },
        async resetSiteSettings() {
            if (!confirm('Rétablir la configuration générale par défaut du site ?')) return;
            AdminStore.resetSiteConfig();
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Configuration du site réinitialisée par défaut.', 'ok');
            }
        },
        async saveAiSettings() {
            const generateWebhookUrl = (document.getElementById('admAiGenUrl') || {}).value;
            const validateWebhookUrl = (document.getElementById('admAiValUrl') || {}).value;
            const n8nAuthHeader = ((document.getElementById('admAiN8nHeader') || {}).value || 'X-N8N-Token').trim();
            const n8nAuthToken = (document.getElementById('admAiN8nToken') || {}).value;
            const autoSaveGeneratedToSql = Boolean((document.getElementById('admAiAutoSaveSql') || {}).checked);
            const sqlOnlyQuestions = Boolean((document.getElementById('admAiSqlOnly') || {}).checked);
            const fetchTimeoutMs = parseInt((document.getElementById('admAiTimeout') || {}).value, 10);
            const fallbackToOffline = Boolean((document.getElementById('admAiFallback') || {}).checked);
            const adaptiveMode = Boolean((document.getElementById('admAiAdaptive') || {}).checked);
            const selectionStrategy = (document.getElementById('admAiStrategy') || {}).value || 'random';
            const enableLocalPersonas = Boolean((document.getElementById('admAiLocalPersonas') || {}).checked);
            const showAiBadgeInQuiz = Boolean((document.getElementById('admAiShowBadge') || {}).checked);

            const r = AdminStore.saveAiConfig({
                generateWebhookUrl, validateWebhookUrl, n8nAuthHeader, n8nAuthToken,
                autoSaveGeneratedToSql, sqlOnlyQuestions,
                fetchTimeoutMs, fallbackToOffline,
                adaptiveMode, selectionStrategy, enableLocalPersonas, showAiBadgeInQuiz,
            });
            if (!r.ok) { toast(r.error || 'Erreur lors de la sauvegarde de l\'IA.', 'err'); return; }
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Configuration Multi-IA / n8n enregistrée en SQL ✔', 'ok');
            }
        },
        async addLocalPersona() {
            const name = ((document.getElementById('admNewPersonaName') || {}).value || '').trim();
            const role = ((document.getElementById('admNewPersonaRole') || {}).value || '').trim() || 'Adaptative';
            const icon = ((document.getElementById('admNewPersonaIcon') || {}).value || '').trim() || '✨';
            const color = ((document.getElementById('admNewPersonaColor') || {}).value || '').trim() || '#4cc9f0';
            const hintPrefix = (document.getElementById('admNewPersonaHint') || {}).value || '';
            if (!name) { toast('Donnez un nom à cette persona IA.', 'err'); return; }
            const cur = AdminStore.getAiConfig();
            const personas = (cur.localPersonas || []).slice();
            personas.push({
                id: 'ai-' + AdminStore.slug(name) + '-' + (Date.now() % 1000),
                name, role, icon, color, hintPrefix, variantOffset: personas.length, enabled: true,
            });
            const r = AdminStore.saveAiConfig({ localPersonas: personas });
            if (!r.ok) { toast(r.error || 'Ajout impossible.', 'err'); return; }
            renderTabContent();
            if (await flushAdminToServer()) {
                toast(`Persona « ${name} » ajoutée au lot local ✔`, 'ok');
            }
        },
        async toggleLocalPersona(idx) {
            const cur = AdminStore.getAiConfig();
            const personas = (cur.localPersonas || []).slice();
            if (!personas[idx]) return;
            personas[idx].enabled = personas[idx].enabled === false;
            AdminStore.saveAiConfig({ localPersonas: personas });
            renderTabContent();
            if (await flushAdminToServer()) {
                toast(personas[idx].enabled ? `Persona « ${personas[idx].name} » activée.` : `Persona « ${personas[idx].name} » mise en pause.`, 'ok');
            }
        },
        async deleteLocalPersona(idx) {
            const cur = AdminStore.getAiConfig();
            const personas = (cur.localPersonas || []).slice();
            if (!personas[idx]) return;
            const removed = personas.splice(idx, 1)[0];
            AdminStore.saveAiConfig({ localPersonas: personas.length > 0 ? personas : null });
            renderTabContent();
            if (await flushAdminToServer()) {
                toast(`Persona « ${removed.name} » retirée.`, 'ok');
            }
        },
        async resetLocalPersonas() {
            AdminStore.saveAiConfig({ localPersonas: null });
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Les 5 personas IA locales par défaut ont été rétablies.', 'ok');
            }
        },
        async addAiProvider() {
            const name = ((document.getElementById('admNewAiName') || {}).value || '').trim();
            const type = (document.getElementById('admNewAiType') || {}).value || 'n8n_webhook';
            const endpoint = ((document.getElementById('admNewAiEndpoint') || {}).value || '').trim();
            const validateEndpoint = ((document.getElementById('admNewAiValidateUrl') || {}).value || '').trim();
            const model = ((document.getElementById('admNewAiModel') || {}).value || '').trim();
            const apiKey = ((document.getElementById('admNewAiKey') || {}).value || '').trim();
            const weight = Math.max(1, Math.min(10, parseInt((document.getElementById('admNewAiWeight') || {}).value, 10) || 1));

            if (!name) { toast('Donnez un nom à ce fournisseur IA.', 'err'); return; }
            if (type !== 'gemini' && !endpoint) { toast('Renseignez l\'URL de l\'endpoint.', 'err'); return; }
            if (type === 'gemini' && !apiKey && !endpoint) { toast('Renseignez la clé API Gemini ou une URL personnalisée.', 'err'); return; }

            const cur = AdminStore.getAiConfig();
            const providers = (cur.providers || []).slice();
            const providerEntry = {
                id: AdminStore.slug(name) + '-' + (Date.now() % 10000),
                name, type, endpoint, validateEndpoint, model, apiKey, weight, enabled: true,
            };
            if (type === 'n8n_webhook' && apiKey) {
                providerEntry.authHeader = cur.n8nAuthHeader || 'X-N8N-Token';
                providerEntry.authToken = apiKey;
            }
            providers.push(providerEntry);
            const r = AdminStore.saveAiConfig({ providers });
            if (!r.ok) { toast(r.error || 'Ajout impossible.', 'err'); return; }
            renderTabContent();
            if (await flushAdminToServer()) {
                toast(`IA « ${name} » ajoutée au pool aléatoire ✔`, 'ok');
            }
        },
        async toggleAiProvider(idx) {
            const cur = AdminStore.getAiConfig();
            const providers = (cur.providers || []).slice();
            if (!providers[idx]) return;
            providers[idx].enabled = providers[idx].enabled === false;
            AdminStore.saveAiConfig({ providers });
            renderTabContent();
            if (await flushAdminToServer()) {
                toast(providers[idx].enabled ? `IA « ${providers[idx].name} » activée.` : `IA « ${providers[idx].name} » mise en pause.`, 'ok');
            }
        },
        async deleteAiProvider(idx) {
            const cur = AdminStore.getAiConfig();
            const providers = (cur.providers || []).slice();
            if (!providers[idx]) return;
            const removed = providers.splice(idx, 1)[0];
            AdminStore.saveAiConfig({ providers });
            renderTabContent();
            if (await flushAdminToServer()) {
                toast(`IA « ${removed.name} » retirée du pool.`, 'ok');
            }
        },
        async testSingleAiProvider(idx) {
            const cur = AdminStore.getAiConfig();
            const p = (cur.providers || [])[idx];
            if (!p) return;
            const resEl = document.getElementById('admAiTestResult');
            if (resEl) resEl.innerHTML = `<div class="adm-note">Test de « ${esc(p.name)} » en cours…</div>`;
            if (typeof window !== 'undefined' && window.EduSync && typeof window.EduSync.flush === 'function') {
                try { await window.EduSync.flush(); } catch { }
            }
            if (typeof AiProvider !== 'undefined' && typeof AiProvider.testProvider === 'function') {
                const res = await AiProvider.testProvider(p);
                if (resEl) {
                    resEl.innerHTML = res.ok
                        ? `<div class="adm-note ok">✓ « ${esc(p.name)} » opérationnelle (${res.latencyMs}ms) — Exemple : <i>${esc(res.lesson.q)}</i></div>`
                        : `<div class="adm-note warn">⚠️ « ${esc(p.name)} » en échec (${res.latencyMs}ms) : ${esc(res.error)}</div>`;
                }
            }
        },
        async resetAiSettings() {
            if (!confirm('Rétablir la configuration IA par défaut ?')) return;
            AdminStore.resetAiConfig();
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Configuration IA réinitialisée par défaut.', 'ok');
            }
        },
        async testAiSettings() {
            const resEl = document.getElementById('admAiTestResult');
            if (resEl) resEl.innerHTML = '<div class="adm-note">Test du pool Multi-IA en cours…</div>';
            if (typeof window !== 'undefined' && window.EduSync && typeof window.EduSync.flush === 'function') {
                try { await window.EduSync.flush(); } catch { }
            }
            const active = (typeof AiProvider !== 'undefined' && typeof AiProvider.getActiveProviders === 'function')
                ? AiProvider.getActiveProviders()
                : [];
            const isConf = (typeof AiProvider !== 'undefined' && typeof AiProvider.isConfigured === 'function')
                ? AiProvider.isConfigured()
                : active.length > 0;
            if (active.length === 0 && !isConf) {
                if (resEl) resEl.innerHTML = '<div class="adm-note ok">✓ Mode autonome actif : aucune IA externe configurée, le moteur adaptatif local fonctionne 100 % hors-ligne sans répétition.</div>';
                return;
            }
            if (typeof AiProvider !== 'undefined' && typeof AiProvider.fetchQuestion === 'function') {
                try {
                    const start = Date.now();
                    const testRes = await AiProvider.fetchQuestion('maths', 0, '6eme');
                    const elapsed = Date.now() - start;
                    if (resEl) {
                        if (testRes && testRes.source === 'ai') {
                            resEl.innerHTML = `<div class="adm-note ok">✓ Pool Multi-IA opérationnel ! Réponse reçue via <b>${esc(testRes.providerName || 'IA')}</b> en ${elapsed}ms.</div>`;
                        } else {
                            resEl.innerHTML = `<div class="adm-note warn">⚠️ Fournisseurs distants injoignables (${elapsed}ms). Le moteur adaptatif local prend automatiquement le relais.</div>`;
                        }
                    }
                } catch (e) {
                    if (resEl) resEl.innerHTML = `<div class="adm-note warn">⚠️ Échec connexion IA : ${esc(e.message || String(e))} — Repli adaptatif local actif.</div>`;
                }
            } else {
                if (resEl) resEl.innerHTML = '<div class="adm-note ok">✓ Configuration locale active (moteur adaptatif disponible).</div>';
            }
        },
        exportConfig() {
            const area = document.getElementById('admExportArea');
            if (!area) return;
            area.value = AdminStore.exportJson();
            area.style.display = 'block';
            toast('Configuration exportée (copiez le JSON ou téléchargez le fichier).', 'ok');
        },
        downloadConfig() {
            const json = AdminStore.exportJson();
            const blob = new Blob([json], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'eduquest-admin-config.json';
            document.body.appendChild(a);
            a.click();
            setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
            toast('Fichier téléchargé.', 'ok');
        },
        async importConfig() {
            const area = document.getElementById('admImportArea');
            if (!area || !area.value.trim()) { toast('Collez d\'abord un JSON exporté.', 'err'); return; }
            const r = AdminStore.importJson(area.value);
            if (!r.ok) { toast(r.error || 'Import impossible.', 'err'); return; }
            if (DB.appendAdminAudit) DB.appendAdminAudit('import_json', 'Import de configuration JSON');
            area.value = '';
            S.subjectList = []; S.subjectId = null; S.levelsDraft = null; S.filieresDraft = null; S.questsDraft = null;
            renderPanel();
            if (await flushAdminToServer()) {
                toast('Configuration importée ✔', 'ok');
            }
        },
        async resetAdminConfig() {
            if (!confirm('Retirer TOUTES les personnalisations (niveaux, filières, matières, leçons, boutique, quêtes, succès) ?')) return;
            if (!confirm('Confirmez : cette action est irréversible.')) return;
            AdminStore.resetAll();
            if (DB.appendAdminAudit) DB.appendAdminAudit('reset_all', 'Réinitialisation intégrale du panneau');
            S.subjectList = []; S.subjectId = null; S.editingLesson = null; S.lessonDraft = null;
            S.editingBadge = null; S.editingShopItem = null; S.levelsDraft = null; S.filieresDraft = null; S.questsDraft = null;
            renderPanel();
            if (await flushAdminToServer()) {
                toast('Configuration administrateur réinitialisée.', 'ok');
            }
        },
        resetProgress() {
            if (!confirm('Effacer la progression, les XP, les pièces et les badges de cet appareil ? Les comptes sont conservés.')) return;
            if (!confirm('Confirmez : cette action est irréversible.')) return;
            const n = AdminStore.clearLocalGameData();
            if (DB.appendAdminAudit) DB.appendAdminAudit('reset_progress', `${n} donnée(s) de jeu purgée(s)`);
            toast(n + ' donnée(s) de jeu supprimée(s).', 'ok');
        },

        /* ----- Portail d'accès privé (mode tests) ----- */
        openSiteGateSettings() {
            S.tab = 'settings';
            renderPanel();
            const el = document.getElementById('admSiteGateCard');
            if (el && typeof el.scrollIntoView === 'function') {
                el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        },
        onGateModeChange(val) {
            const wrap = document.getElementById('admGateCodeWrap');
            if (wrap) wrap.style.opacity = val === 'admin_only' ? '0.55' : '1';
        },
        toggleSiteGateCodeVis() {
            const inp = document.getElementById('admGateCode');
            if (!inp) return;
            inp.type = inp.type === 'password' ? 'text' : 'password';
        },
        generateSiteGateCode() {
            const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
            let part = '';
            if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
                const buf = new Uint32Array(6);
                crypto.getRandomValues(buf);
                for (let i = 0; i < buf.length; i++) part += chars[buf[i] % chars.length];
            } else {
                for (let i = 0; i < 6; i++) part += chars[Math.floor(Math.random() * chars.length)];
            }
            const code = 'TEST-' + part;
            const inp = document.getElementById('admGateCode');
            if (inp) {
                inp.type = 'text';
                inp.value = code;
                inp.focus();
                inp.select();
            }
            const modeSel = document.getElementById('admGateMode');
            if (modeSel && modeSel.value === 'admin_only') {
                modeSel.value = 'code_or_admin';
                const wrap = document.getElementById('admGateCodeWrap');
                if (wrap) wrap.style.opacity = '1';
            }
            toast('Code généré : cliquez sur Enregistrer ou Activer pour l\'appliquer.', 'ok');
        },
        async toggleSiteGate(wantEnabled) {
            if (S.siteGateBusy) return;
            const enable = Boolean(wantEnabled);
            S.siteGateBusy = true;
            updateSiteGateUi();
            try {
                // Si l'admin est dans l'onglet Réglages et a saisi des valeurs non enregistrées, on les sauvegarde en même temps
                const codeEl = document.getElementById('admGateCode');
                const modeEl = document.getElementById('admGateMode');
                const titleEl = document.getElementById('admGateTitle');
                const msgEl = document.getElementById('admGateMessage');
                const typedCode = codeEl ? codeEl.value.trim() : '';

                let r;
                if (enable && (typedCode || modeEl || titleEl || msgEl)) {
                    const cur = getSiteGateState();
                    let mode = modeEl ? modeEl.value : cur.mode;
                    let switchedNote = false;
                    if (mode === 'code_or_admin' && !typedCode && !cur.hasCode) {
                        mode = 'admin_only';
                        switchedNote = true;
                    }
                    r = await callGateApi({
                        action: 'save',
                        enabled: true,
                        mode,
                        title: titleEl ? titleEl.value : cur.title,
                        message: msgEl ? msgEl.value : cur.message,
                        code: typedCode,
                    });
                    if (r.ok && switchedNote) r.switchedAdminOnly = true;
                } else {
                    r = await callGateApi({ action: 'toggle', enabled: enable });
                }

                if (!r.ok) {
                    toast(r.error || 'Impossible de modifier l\'état du portail.', 'err');
                    return;
                }
                if (codeEl) codeEl.value = '';
                if (enable) {
                    toast(
                        r.switchedAdminOnly
                            ? 'Portail activé 🔒 (admins uniquement — ajoutez un code si vous invitez des testeurs).'
                            : 'Portail d\'accès privé activé 🔒 Le site est bloqué aux externes.',
                        'ok'
                    );
                } else {
                    toast('Portail désactivé 🔓 Le site est de nouveau ouvert au public.', 'ok');
                }
            } finally {
                S.siteGateBusy = false;
                updateSiteGateUi();
            }
        },
        async saveSiteGate() {
            if (S.siteGateBusy) return;
            const cur = getSiteGateState();
            const mode = (document.getElementById('admGateMode') || {}).value || cur.mode;
            const codeEl = document.getElementById('admGateCode');
            const code = codeEl ? codeEl.value.trim() : '';
            const title = (document.getElementById('admGateTitle') || {}).value || '';
            const message = (document.getElementById('admGateMessage') || {}).value || '';

            S.siteGateBusy = true;
            updateSiteGateUi();
            try {
                const r = await callGateApi({
                    action: 'save',
                    enabled: Boolean(cur.enabled),
                    mode,
                    code,
                    title,
                    message,
                });
                if (!r.ok) {
                    toast(r.error || 'Erreur lors de la sauvegarde du portail.', 'err');
                    return;
                }
                if (codeEl) codeEl.value = '';
                toast(code ? 'Réglages et nouveau code du portail enregistrés ✔' : 'Réglages du portail enregistrés ✔', 'ok');
            } finally {
                S.siteGateBusy = false;
                updateSiteGateUi();
            }
        },
        async revokeSiteGate() {
            if (S.siteGateBusy) return;
            if (!confirm('Révoquer toutes les sessions testeurs actives ? Les testeurs devront ressaisir le code d\'accès.')) return;
            S.siteGateBusy = true;
            updateSiteGateUi();
            try {
                const r = await callGateApi({ action: 'revoke' });
                if (!r.ok) {
                    toast(r.error || 'Révocation impossible.', 'err');
                    return;
                }
                toast('Toutes les sessions testeurs ont été révoquées ✔', 'ok');
            } finally {
                S.siteGateBusy = false;
                updateSiteGateUi();
            }
        },
        async clearSiteGateCode() {
            if (S.siteGateBusy) return;
            if (!confirm('Supprimer le code d\'accès testeur ? Si le portail est actif, seuls les administrateurs pourront accéder au site.')) return;
            const cur = getSiteGateState();
            S.siteGateBusy = true;
            updateSiteGateUi();
            try {
                const r = await callGateApi({
                    action: 'save',
                    enabled: Boolean(cur.enabled),
                    mode: cur.enabled ? 'admin_only' : cur.mode,
                    clearCode: true,
                    title: cur.title,
                    message: cur.message,
                });
                if (!r.ok) {
                    toast(r.error || 'Suppression du code impossible.', 'err');
                    return;
                }
                toast('Code d\'accès testeur supprimé.', 'ok');
            } finally {
                S.siteGateBusy = false;
                updateSiteGateUi();
            }
        },

        /* ----- Sécurité du panneau (PIN, délai d'inactivité, journal d'audit) ----- */
        async saveAdminTimeout() {
            const mins = Math.min(240, Math.max(1, parseInt((document.getElementById('admSecTimeout') || {}).value, 10) || 15));
            if (DB.setAdminInactivityMinutes) DB.setAdminInactivityMinutes(mins);
            renderTabContent();
            if (await flushAdminToServer()) {
                toast(`Verrouillage du panneau admin réglé sur ${mins} min ✔`, 'ok');
            }
        },
        async saveAdminPin() {
            const pinEl = document.getElementById('admSecPinInput');
            const pin = pinEl ? pinEl.value : '';
            if (!DB.setAdminPin) return;
            const r = await DB.setAdminPin(pin);
            if (!r.ok) { toast(r.error || 'Code PIN invalide.', 'err'); return; }
            if (pinEl) pinEl.value = '';
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Code PIN administrateur enregistré ✔', 'ok');
            }
        },
        async disableAdminPin() {
            if (!confirm('Désactiver la double vérification par Code PIN ?')) return;
            if (DB.disableAdminPin) DB.disableAdminPin();
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Code PIN désactivé.', 'ok');
            }
        },
        clearSecurityAudit() {
            if (!confirm('Vider le journal d\'audit de sécurité ?')) return;
            if (DB.clearAdminAuditLog) DB.clearAdminAuditLog();
            renderTabContent();
            toast('Journal d\'audit vidé.', 'ok');
        },

        /* ----- Crédits & Équipe des Créateurs ----- */
        /**
         * Met à jour en direct l'aperçu circulaire d'avatar d'un créateur.
         * @param {number} idx - Index du créateur dans le tableau `team`.
         * @param {string} val - URL, chemin relatif ou Data URL de l'image.
         */
        updateTeamAvatarPreview(idx, val) {
            const preview = document.getElementById('preview-avatar-' + idx);
            if (!preview) return;
            const clean = String(val || '').trim();
            if (clean && isSafeImgUrl(clean)) {
                preview.innerHTML = `<img src="${esc(clean)}" alt="Avatar" style="width:100%; height:100%; object-fit:cover; object-position:center;" data-on-error="EQ.imgFallback(this, '👤')">`;
            } else {
                preview.innerHTML = '<span style="font-size:24px;">👤</span>';
            }
        },
        /**
         * Convertit une Data URL base64 en `Blob` binaire (repli déterministe si
         * `canvas.toBlob()` est indisponible ou renvoie `null`).
         * @param {string} dataUrl
         * @returns {Blob|null}
         */
        _dataUrlToBlob(dataUrl) {
            try {
                const parts = String(dataUrl || '').split(',');
                if (parts.length !== 2) return null;
                const mimeMatch = parts[0].match(/data:([^;]+);base64/i);
                const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
                const bin = atob(parts[1]);
                const arr = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
                return new Blob([arr], { type: mime });
            } catch (_) {
                return null;
            }
        },
        /**
         * Redimensionne et compresse une photo de profil côté client (max 480×480 px)
         * pour garantir un envoi rapide vers `api/upload.php` (même pour un selfie 10 Mo)
         * et une sauvegarde fiable en base ou dans `localStorage`.
         *
         * @param {File} file - Fichier image sélectionné par l'administrateur.
         * @returns {Promise<{blob: Blob, dataUrl: string, filename: string}>}
         */
        compressTeamAvatar(file) {
            return new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onerror = () => reject(new Error('Impossible de lire le fichier image.'));
                reader.onload = (e) => {
                    const rawDataUrl = e && e.target ? String(e.target.result || '') : '';
                    if (!rawDataUrl) { reject(new Error('Fichier image vide.')); return; }
                    const img = new Image();
                    img.onerror = () => reject(new Error('Fichier image illisible ou format non pris en charge par le navigateur.'));
                    img.onload = () => {
                        try {
                            const drawAt = (maxDim, quality) => {
                                let w = img.naturalWidth || img.width || maxDim;
                                let h = img.naturalHeight || img.height || maxDim;
                                if (w > maxDim || h > maxDim) {
                                    if (w >= h) {
                                        h = Math.max(1, Math.round((h * maxDim) / w));
                                        w = maxDim;
                                    } else {
                                        w = Math.max(1, Math.round((w * maxDim) / h));
                                        h = maxDim;
                                    }
                                }
                                const canvas = document.createElement('canvas');
                                canvas.width = w;
                                canvas.height = h;
                                const ctx = canvas.getContext('2d');
                                if (!ctx) throw new Error('Canvas indisponible');
                                // Fond sombre cohérent avec le médaillon (évite les artefacts sur PNG transparent)
                                ctx.fillStyle = '#0d1330';
                                ctx.fillRect(0, 0, w, h);
                                ctx.drawImage(img, 0, 0, w, h);
                                return { canvas, dataUrl: canvas.toDataURL('image/jpeg', quality) };
                            };

                            let quality = 0.84;
                            let out = drawAt(480, quality);
                            if (out.dataUrl.length > 160000) {
                                quality = 0.72;
                                out = drawAt(400, quality);
                            }
                            if (out.dataUrl.length > 160000) {
                                quality = 0.65;
                                out = drawAt(320, quality);
                            }

                            const baseName = String(file.name || 'avatar').replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_') + '.jpg';
                            const fallbackBlob = ADM._dataUrlToBlob(out.dataUrl) || file;
                            if (typeof out.canvas.toBlob === 'function') {
                                out.canvas.toBlob((blob) => {
                                    resolve({
                                        blob: blob || fallbackBlob,
                                        dataUrl: out.dataUrl,
                                        filename: baseName,
                                    });
                                }, 'image/jpeg', quality);
                            } else {
                                resolve({ blob: fallbackBlob, dataUrl: out.dataUrl, filename: baseName });
                            }
                        } catch (_) {
                            if (file.size <= 2 * 1024 * 1024 && isSafeImgUrl(rawDataUrl)) {
                                resolve({ blob: file, dataUrl: rawDataUrl, filename: file.name || 'avatar.jpg' });
                            } else {
                                reject(new Error('Impossible d\'optimiser cette image.'));
                            }
                        }
                    };
                    img.src = rawDataUrl;
                };
                reader.readAsDataURL(file);
            });
        },
        /**
         * Retire la photo d'un créateur et enregistre immédiatement.
         * @param {number} idx - Index du créateur.
         */
        async clearTeamAvatar(idx) {
            const input = document.getElementById('admTeamAvatar_' + idx);
            if (input) {
                input.value = '';
                ADM.updateTeamAvatarPreview(idx, '');
            }
            const saved = await ADM.creditsSave({ silentSuccess: true });
            if (saved) toast('Photo retirée et enregistrée ✔', 'ok');
        },
        /**
         * Gère l'import de photo d'un créateur avec pipeline résilient en 3 niveaux :
         *   1. Envoi `multipart/form-data` vers `api/upload.php` (+ CSRF en en-tête et champ)
         *   2. Repli JSON base64 vers `api/upload.php` (contourne un `upload_tmp_dir` bloqué)
         *   3. Repli automatique dans `admin_data` (MySQL `configuration_globale`) si la table
         *      `medias` ne peut pas être créée côté hébergeur.
         * Met à jour l'aperçu ET déclenche immédiatement la sauvegarde complète.
         *
         * @param {number} idx - Index du créateur.
         * @param {Event} event - Événement `change` de l'input file.
         */
        async handleTeamImageUpload(idx, event) {
            const fileInput = event && event.target;
            const file = fileInput && fileInput.files && fileInput.files[0];
            if (!file) return;

            const setStatus = (msg, kind) => {
                const el = document.getElementById('admTeamAvatarStatus_' + idx);
                if (el) {
                    el.textContent = msg || '';
                    el.style.color = kind === 'err' ? '#ff8a80' : (kind === 'ok' ? '#8ce99a' : 'var(--cyan)');
                }
            };

            try {
                const looksLikeImage = (file.type && file.type.startsWith('image/'))
                    || (!file.type && /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(file.name || ''));
                if (!looksLikeImage) {
                    setStatus('Format non reconnu (JPG, PNG, WebP ou GIF requis).', 'err');
                    toast('Veuillez sélectionner un fichier image valide (JPG, PNG, WebP, GIF).', 'err');
                    return;
                }
                if (file.size > 15 * 1024 * 1024) {
                    setStatus('Image trop lourde (15 Mo max).', 'err');
                    toast('L\'image dépasse 15 Mo. Choisissez une photo plus légère.', 'err');
                    return;
                }

                const applyAndPersist = async (url, label) => {
                    const input = document.getElementById('admTeamAvatar_' + idx);
                    if (input) {
                        input.value = url;
                        ADM.updateTeamAvatarPreview(idx, url);
                    }
                    const saved = await ADM.creditsSave({ silentSuccess: true });
                    if (saved) {
                        toast(label, 'ok');
                        const afterEl = document.getElementById('admTeamAvatarStatus_' + idx);
                        if (afterEl) {
                            afterEl.textContent = '✔ ' + label;
                            afterEl.style.color = '#8ce99a';
                        }
                    }
                };

                let optimized;
                try {
                    setStatus('Optimisation de la photo…', 'info');
                    toast('Optimisation de la photo…', 'ok');
                    optimized = await ADM.compressTeamAvatar(file);
                } catch (err) {
                    const msg = (err && err.message) || 'Impossible de traiter cette image.';
                    setStatus(msg, 'err');
                    toast(msg, 'err');
                    return;
                }

                // Aperçu immédiat avant même la fin de l'envoi réseau
                ADM.updateTeamAvatarPreview(idx, optimized.dataUrl);

                // Mode serveur PHP/MySQL : envoi vers api/upload.php (table `medias`) + sauvegarde immédiate
                if (typeof DB !== 'undefined' && DB.serverMode && window.EduSync) {
                    setStatus('Envoi sur le serveur…', 'info');
                    toast('Envoi et sauvegarde de la photo sur le serveur…', 'ok');

                    let uploadedUrl = '';
                    let authError = '';
                    let lastError = '';

                    // Niveau 1 : POST multipart/form-data (CSRF en en-tête + champ FormData)
                    try {
                        const sendMultipart = async () => {
                            const form = new FormData();
                            form.append('csrf', window.EduSync.csrf);
                            form.append('image', optimized.blob, optimized.filename);
                            const res = await fetch(window.EduSync.apiBase + 'upload.php', {
                                method: 'POST',
                                credentials: 'same-origin',
                                headers: { 'X-CSRF-Token': window.EduSync.csrf },
                                body: form,
                            });
                            const data = await res.json().catch(() => null);
                            return { res, data };
                        };
                        let { res, data } = await sendMultipart();
                        if (res.status === 419 && typeof window.EduSync.refreshSession === 'function') {
                            const ref = await window.EduSync.refreshSession();
                            if (ref && ref.ok) {
                                ({ res, data } = await sendMultipart());
                            }
                        }
                        if (data && typeof data.csrf === 'string' && data.csrf.trim() && typeof window.EduSync.setCsrf === 'function') {
                            window.EduSync.setCsrf(data.csrf.trim());
                        }
                        if (res.status === 401 || res.status === 403 || res.status === 419) {
                            authError = (data && data.error) || 'Session administrateur expirée : reconnectez-vous.';
                        } else if (res.ok && data && data.ok && isSafeImgUrl(data.url)) {
                            uploadedUrl = data.url;
                        } else {
                            lastError = (data && data.error) || ('HTTP ' + res.status);
                        }
                    } catch (_) {
                        lastError = 'Erreur réseau lors de l\'envoi multipart.';
                    }

                    // Niveau 2 : Repli JSON base64 vers api/upload.php (si multipart bloqué par l'hébergeur)
                    if (!uploadedUrl && !authError && isSafeImgUrl(optimized.dataUrl)) {
                        try {
                            const sendJsonUpload = async () => {
                                const res2 = await fetch(window.EduSync.apiBase + 'upload.php', {
                                    method: 'POST',
                                    credentials: 'same-origin',
                                    headers: {
                                        'Content-Type': 'application/json',
                                        'X-CSRF-Token': window.EduSync.csrf,
                                    },
                                    body: JSON.stringify({
                                        csrf: window.EduSync.csrf,
                                        imageDataUrl: optimized.dataUrl,
                                        filename: optimized.filename,
                                    }),
                                });
                                const data2 = await res2.json().catch(() => null);
                                return { res2, data2 };
                            };
                            let { res2, data2 } = await sendJsonUpload();
                            if (res2.status === 419 && typeof window.EduSync.refreshSession === 'function') {
                                const ref2 = await window.EduSync.refreshSession();
                                if (ref2 && ref2.ok) {
                                    ({ res2, data2 } = await sendJsonUpload());
                                }
                            }
                            if (data2 && typeof data2.csrf === 'string' && data2.csrf.trim() && typeof window.EduSync.setCsrf === 'function') {
                                window.EduSync.setCsrf(data2.csrf.trim());
                            }
                            if (res2.status === 401 || res2.status === 403 || res2.status === 419) {
                                authError = (data2 && data2.error) || 'Session administrateur expirée : reconnectez-vous.';
                            } else if (res2.ok && data2 && data2.ok && isSafeImgUrl(data2.url)) {
                                uploadedUrl = data2.url;
                            } else {
                                lastError = (data2 && data2.error) || lastError || ('HTTP ' + res2.status);
                            }
                        } catch (_) {
                            lastError = lastError || 'Impossible de joindre api/upload.php.';
                        }
                    }

                    if (authError) {
                        setStatus(authError, 'err');
                        toast(authError, 'err');
                        return;
                    }

                    if (uploadedUrl) {
                        await applyAndPersist(uploadedUrl, 'Photo enregistrée sur le serveur et sauvegardée dans les crédits ✔');
                        return;
                    }

                    // Niveau 3 : Si la table `medias` est indisponible côté hébergeur, sauvegarde directe
                    // de la photo compressée (< 200 Ko) dans configuration_globale (admin_data) via api/sync.php
                    if (isSafeImgUrl(optimized.dataUrl) && optimized.dataUrl.length <= 220000) {
                        setStatus('Enregistrement direct en base de données…', 'info');
                        await applyAndPersist(optimized.dataUrl, 'Photo compressée et enregistrée en base dans les crédits ✔');
                        return;
                    }

                    const failMsg = lastError || 'Envoi de l\'image impossible.';
                    setStatus(failMsg, 'err');
                    toast(failMsg, 'err');
                    return;
                }

                // Mode local hors-ligne : enregistre la version compressée (< 200 Ko) et sauvegarde immédiatement
                if (!isSafeImgUrl(optimized.dataUrl)) {
                    setStatus('Format d\'image non autorisé.', 'err');
                    toast('Format d\'image non autorisé.', 'err');
                    return;
                }
                if (optimized.dataUrl.length > 260000) {
                    setStatus('Photo encore trop lourde pour le stockage local (max ~200 Ko).', 'err');
                    toast('Photo encore trop lourde pour le stockage local (max ~200 Ko).', 'err');
                    return;
                }
                await applyAndPersist(optimized.dataUrl, 'Photo compressée et sauvegardée dans les crédits ✔');
            } finally {
                if (fileInput) {
                    try { fileInput.value = ''; } catch (_) { }
                }
            }
        },
        /**
         * Enregistre les crédits et les 7 fiches créateurs dans `AdminStore` puis,
         * en mode serveur PHP/MySQL, force immédiatement la synchronisation `api/sync.php`
         * afin que `credits.php` affiche les nouvelles photos sans délai.
         *
         * @param {{silentSuccess?: boolean}} [opts] - Options d'affichage du toast.
         * @returns {Promise<boolean>} `true` si enregistré (et synchronisé en mode serveur).
         */
        async creditsSave(opts = {}) {
            const val = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };
            const currentCredits = AdminStore.getCredits();
            const currentTeam = Array.isArray(currentCredits.team) ? currentCredits.team : [];

            const updatedTeam = currentTeam.map((m, idx) => {
                const nameEl = document.getElementById('admTeamName_' + idx);
                const roleEl = document.getElementById('admTeamRole_' + idx);
                const avatarEl = document.getElementById('admTeamAvatar_' + idx);
                const bioEl = document.getElementById('admTeamBio_' + idx);
                const githubEl = document.getElementById('admTeamGithub_' + idx);
                const linksEl = document.getElementById('admTeamLinks_' + idx);

                return {
                    id: m.id,
                    name: nameEl ? nameEl.value.trim() : m.name,
                    role: roleEl ? roleEl.value.trim() : (m.role || ''),
                    avatar: avatarEl ? avatarEl.value.trim() : (m.avatar || ''),
                    bio: bioEl ? bioEl.value.trim() : (m.bio || ''),
                    github: githubEl ? githubEl.value.trim() : (m.github || ''),
                    links: linksEl ? linksEl.value.trim() : (m.links || '')
                };
            });

            const r = AdminStore.saveCredits({
                studioName: val('admCrStudio'),
                tagline: val('admCrTagline'),
                creatorName: val('admCrCreator'),
                website: val('admCrWebsite'),
                githubUrl: val('admCrGithub'),
                contactEmail: val('admCrEmail'),
                extraNote: val('admCrNote'),
                team: updatedTeam,
            });
            if (!r.ok) { toast(r.error || 'Enregistrement impossible.', 'err'); return false; }

            // En mode serveur PHP/MySQL : pousse immédiatement en base au lieu d'attendre le debounce de 700 ms
            if (typeof DB !== 'undefined' && DB.serverMode && window.EduSync && typeof window.EduSync.flush === 'function') {
                const syncRes = await window.EduSync.flush();
                if (!syncRes || !syncRes.ok) {
                    const msg = syncRes && (syncRes.status === 401 || syncRes.status === 403 || syncRes.status === 419)
                        ? 'Session administrateur expirée ou PIN requis : reconnectez-vous pour enregistrer sur le serveur.'
                        : (syncRes && syncRes.error
                            ? 'Sauvegarde serveur impossible : ' + syncRes.error
                            : 'Sauvegarde serveur impossible : vérifiez la connexion MySQL.');
                    toast(msg, 'err');
                    return false;
                }
                if (Array.isArray(syncRes.ignored) && syncRes.ignored.includes('eduquest_admin_data')) {
                    toast('Le serveur a refusé la sauvegarde (vérifiez vos droits admin / code PIN).', 'err');
                    return false;
                }
            }

            window.dispatchEvent(new Event('eduquest:credits-updated'));
            renderTabContent();
            if (!opts.silentSuccess) {
                toast('Crédits et photos d\'équipe enregistrés ✔', 'ok');
            }
            return true;
        },
        async creditsReset() {
            if (!confirm('Restaurer les crédits et l\'équipe des 7 créateurs par défaut ?')) return;
            AdminStore.resetCredits();
            if (typeof DB !== 'undefined' && DB.serverMode && window.EduSync && typeof window.EduSync.flush === 'function') {
                await window.EduSync.flush();
            }
            window.dispatchEvent(new Event('eduquest:credits-updated'));
            renderTabContent();
            toast('Crédits et équipe réinitialisés.', 'ok');
        },
        openCookieBanner() {
            const zone = document.getElementById('admCrConsent');
            if (zone) {
                const st = window.EduCookies ? EduCookies.getConsent() : null;
                zone.textContent = !st
                    ? 'Aucun choix enregistré sur ce navigateur : le bandeau s\'affichera automatiquement à la prochaine visite.'
                    : 'Choix enregistré : « ' + st.choice + ' »' + (st.ts ? ' le ' + fmtDate(st.ts) : '') + '.';
            }
            if (window.EduCookies) EduCookies.showBanner();
            else toast('cookies.js n\'est pas chargé sur cette page.', 'err');
        },

        // Succès / Badges
        setBadgeCategory(cat) {
            S.badgeCategory = cat;
            renderTabContent();
        },
        setBadgeFiliereFilter(fil) {
            S.badgeFiliereFilter = fil || 'all';
            renderTabContent();
        },
        newBadge() {
            const defaultFil = (S.badgeFiliereFilter && !['all', 'universal', 'college'].includes(S.badgeFiliereFilter))
                ? [S.badgeFiliereFilter]
                : ['all'];
            const defaultBand = S.badgeFiliereFilter === 'college' ? 'college'
                : (defaultFil[0] !== 'all' ? 'lycee' : 'all');
            S.editingBadge = {
                id: 'succes_' + Date.now(),
                name: '',
                desc: '',
                icon: '🏆',
                category: 'progression',
                band: defaultBand,
                allowedFilieres: defaultFil,
                condition: '',
                _isNew: true,
            };
            renderTabContent();
        },
        editBadge(id) {
            const b = AdminStore.getBadge(id);
            if (!b) return;
            S.editingBadge = {
                ...b,
                band: b.band || 'all',
                allowedFilieres: Array.isArray(b.allowedFilieres) && b.allowedFilieres.length ? b.allowedFilieres.slice() : ['all'],
                _isNew: false,
            };
            renderTabContent();
        },
        toggleEditBadgeFiliere(filId) {
            if (!S.editingBadge) return;
            // Préserve les champs déjà saisis dans le formulaire avant re-rendu
            S.editingBadge.id = (document.getElementById('admBadgeId')?.value || S.editingBadge.id || '').trim();
            S.editingBadge.name = (document.getElementById('admBadgeName')?.value ?? S.editingBadge.name);
            S.editingBadge.icon = (document.getElementById('admBadgeIcon')?.value ?? S.editingBadge.icon);
            S.editingBadge.category = (document.getElementById('admBadgeCat')?.value || S.editingBadge.category || 'progression');
            S.editingBadge.band = (document.getElementById('admBadgeBand')?.value || S.editingBadge.band || 'all');
            S.editingBadge.desc = (document.getElementById('admBadgeDesc')?.value ?? S.editingBadge.desc);
            S.editingBadge.condition = (document.getElementById('admBadgeCond')?.value ?? S.editingBadge.condition);

            let cur = Array.isArray(S.editingBadge.allowedFilieres) ? S.editingBadge.allowedFilieres.slice() : ['all'];
            if (filId === 'all') {
                cur = ['all'];
            } else {
                if (cur.includes('all')) {
                    cur = [filId];
                } else if (cur.includes(filId)) {
                    cur = cur.filter(x => x !== filId);
                    if (cur.length === 0) cur = ['all'];
                } else {
                    cur.push(filId);
                }
            }
            S.editingBadge.allowedFilieres = cur;
            renderTabContent();
        },
        cancelBadgeEdit() {
            S.editingBadge = null;
            renderTabContent();
        },
        async saveBadge() {
            const id = (document.getElementById('admBadgeId')?.value || '').trim();
            const name = (document.getElementById('admBadgeName')?.value || '').trim();
            const icon = (document.getElementById('admBadgeIcon')?.value || '').trim() || '🏆';
            const cat = document.getElementById('admBadgeCat')?.value || 'progression';
            const band = document.getElementById('admBadgeBand')?.value || 'all';
            const desc = (document.getElementById('admBadgeDesc')?.value || '').trim();
            const condition = (document.getElementById('admBadgeCond')?.value || '').trim();
            const allowedFilieres = (S.editingBadge && Array.isArray(S.editingBadge.allowedFilieres) && S.editingBadge.allowedFilieres.length)
                ? S.editingBadge.allowedFilieres.slice()
                : ['all'];
            if (!id || !name) {
                toast('Identifiant et nom requis.', 'err');
                return;
            }
            AdminStore.saveBadge({ id, name, icon, category: cat, band, allowedFilieres, desc, condition });
            S.editingBadge = null;
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Succès et filière cible enregistrés ✔', 'ok');
            }
        },
        async deleteBadge(id) {
            if (!confirm(`Supprimer le succès « ${id} » ?`)) return;
            AdminStore.deleteBadge(id);
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Succès supprimé.', 'ok');
            }
        },
        async importBuiltInToSql(kind) {
            const imp = window.EduJsSqlImporter;
            const api = window.EduAdminApi;
            if (!imp || !api) {
                toast('Module d\'import JS → SQL indisponible.', 'err');
                return;
            }
            if (!api.isSqlMode()) {
                toast('Mode Secours JS actif : connectez MySQL pour importer en SQL.', 'err');
                return;
            }
            const labels = { subjects: 'Matières', badges: 'Succès & Badges', rules: 'Règles de jeu' };
            const label = labels[kind] || kind;
            const items = imp.extractBuiltIn(kind);
            if (!items.length) {
                toast(`Aucun élément JS trouvé pour ${label}.`, 'err');
                return;
            }
            if (!confirm(`Importer ${items.length} élément(s) « ${label} » depuis le JS vers MySQL (push-safe : les éléments déjà modifiés en admin sont préservés) ?`)) {
                return;
            }
            try {
                const res = await imp.importItems(kind, items, false);
                toast(`${label} → SQL : ${res.inserted} ajouté(s), ${res.updated} mis à jour, ${res.skipped} protégé(s) ✔`, 'ok');
            } catch (err) {
                toast((err && err.message) || `Erreur lors de l'import SQL (${label}).`, 'err');
            }
        },
        toggleBadgeUnlock(id) {
            const unlocked = DB.getBadges();
            if (unlocked.includes(id)) {
                DB.lockBadge(id);
                toast(`Succès « ${id} » verrouillé.`, 'ok');
            } else {
                DB.unlockBadge(id);
                toast(`Succès « ${id} » débloqué !`, 'ok');
            }
            renderTabContent();
        },
        unlockAllBadges() {
            const all = AdminStore.getBadges().map(b => b.id);
            DB.setBadges(all);
            renderTabContent();
            toast('Tous les succès ont été débloqués pour ce compte !', 'ok');
        },
        resetUserBadges() {
            if (!confirm('Réinitialiser tous les succès de votre compte ?')) return;
            DB.resetBadges();
            renderTabContent();
            toast('Succès de votre compte réinitialisés.', 'ok');
        },
        async resetBadgesCatalog() {
            if (!confirm('Rétablir la liste des succès par défaut ?')) return;
            AdminStore.resetBadges();
            renderTabContent();
            if (await flushAdminToServer()) {
                toast('Catalogue de succès réinitialisé par défaut.', 'ok');
            }
        },
    };

    const PUBLIC_ADM_ACTIONS = new Set(['login', 'setupFirst', 'switchGate']);
    const safeADM = {};
    Object.keys(ADM).forEach((key) => {
        const fn = ADM[key];
        safeADM[key] = (typeof fn === 'function' && !PUBLIC_ADM_ACTIONS.has(key))
            ? function (...args) {
                if (!isAdminAuthorized()) {
                    renderGate('Session administrateur expirée ou verrouillée. Veuillez vous reconnecter.');
                    toast('Authentification administrateur requise.', 'err');
                    return;
                }
                if (typeof DB !== 'undefined' && typeof DB.touchAdminPanelSession === 'function') {
                    DB.touchAdminPanelSession();
                }
                return fn.apply(this, args);
            }
            : fn;
    });
    window.ADM = safeADM;

    /* ============================== HELPERS DE RENDU PARTIEL ============================== */

    /** Re-rend uniquement la zone d'onglet (conserve la coquille). */
    function renderTabContent() {
        const zone = document.getElementById('admTab');
        if (zone) zone.innerHTML = renderTab();
        const barWrap = document.getElementById('admGateBarWrap');
        if (barWrap) barWrap.innerHTML = renderSiteGateBar();
        const modalWrap = document.getElementById('admModalWrap');
        if (modalWrap) modalWrap.innerHTML = (S.testModalQuestion ? renderTestModal() : '') + (S.studentPreview ? renderStudentPreviewModal() : '') + (S.memberDataModal ? renderMemberGameDataModal() : '');
        centerActiveSidebarItem();
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(centerActiveSidebarItem);
        }
        refreshStats();
        mountActiveExternalTab();
    }

    /* ============================== DÉMARRAGE & SURVEILLANCE SESSION ============================== */

    function setupSecurityWatchdog() {
        const touch = () => {
            if (S.authed && typeof DB !== 'undefined' && typeof DB.touchAdminPanelSession === 'function') {
                DB.touchAdminPanelSession();
            }
        };
        ['click', 'keydown', 'pointerdown'].forEach(ev => {
            document.addEventListener(ev, touch, { passive: true });
        });

        // Contrôle périodique d'inactivité et d'intégrité de session (toutes les 20s)
        setInterval(() => {
            if (!S.authed) return;
            if (!isAdminAuthorized()) {
                renderGate('Panneau d\'administration verrouillé automatiquement après inactivité (votre session jeu reste connectée).');
                toast('Panneau administrateur verrouillé 🔒', 'err');
            }
        }, 20000);

        // Verrouillage instantané si un autre onglet déconnecte ou modifie le compte admin
        window.addEventListener('storage', (e) => {
            if (!S.authed) return;
            if (e.key === 'eduquest_session' || e.key === 'eduquest_local_users') {
                if (!isAdminAuthorized()) {
                    renderGate('La session administrateur a été modifiée ou fermée dans un autre onglet.');
                }
            }
        });
    }

    async function boot() {
        updateModeBadge();

        // Protection anti-clickjacking : interdit l'affichage du panneau admin dans une iframe externe
        try {
            if (window.top !== window.self) {
                app.innerHTML = `<div class="adm-gate"><div class="adm-card">
                    <h2>${ico('shield', 20, 'gold')} Accès bloqué</h2>
                    <p class="adm-error">Pour des raisons de sécurité, le panneau d'administration ne peut pas être affiché à l'intérieur d'un cadre externe.</p>
                </div></div>`;
                return;
            }
        } catch {
            return;
        }

        setupSecurityWatchdog();

        if (typeof DB !== 'undefined' && DB.useApi) {
            const curApiUser = DB.getCurrentUser();
            if (!curApiUser || (curApiUser.role !== 'admin' && curApiUser.role !== 'enseignant')) {
                S.authed = false;
                renderApiNotice();
                return;
            }
            if (curApiUser.role === 'enseignant') {
                S.authed = true;
                S.hasAnyAdmin = true;
                if (!TEACHER_ALLOWED_TABS.has(S.tab)) S.tab = 'analytics';
                render();
                return;
            }
        }

        // Toujours vérifier l'existence d'un compte administrateur avant tout affichage
        let admins = [];
        try {
            const res = await DB.listLocalMembers();
            if (res && res.ok && Array.isArray(res.data)) {
                S.members = res.data;
                admins = res.data.filter(u => u.role === 'admin');
            }
        } catch { }
        // Création de compte administrateur désactivée : toujours l'écran de connexion.
        // Un compte devient administrateur via phpMyAdmin (joueurs.role = 'admin').
        S.hasAnyAdmin = true;

        // Exige une session panneau valide ET isolée à cet onglet (sessionStorage) + preuve d'intégrité
        const panelCheck = (typeof DB !== 'undefined' && typeof DB.checkAdminPanelSession === 'function')
            ? DB.checkAdminPanelSession()
            : { ok: false, reason: 'locked' };
        if (panelCheck.ok) {
            S.authed = true;
            S.hasAnyAdmin = true;
            applyHashTabIfValid();
        } else {
            S.gate = S.hasAnyAdmin ? 'login' : 'setup';
            S.authed = false;
            const msg = panelCheck.reason === 'expired'
                ? 'Panneau d\'administration verrouillé par inactivité (votre session jeu reste active).'
                : '';
            renderGate(msg);
            return;
        }

        render();
        refreshSiteGate();
    }

    async function refreshMembers() {
        const r = await DB.listLocalMembers();
        S.members = r.ok ? (r.data || []) : [];
        return S.members;
    }

    document.addEventListener('DOMContentLoaded', boot);
})();
