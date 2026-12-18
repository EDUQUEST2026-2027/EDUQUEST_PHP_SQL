/* EDUQUEST v3.4.0 — Module Accueil, Connexion & Options (extrait de js/app.js) */
function initAccueil() {
    const quitButton = document.getElementById('quitButton');
    const quitModal = document.getElementById('modalQuitConfirm');
    const confirmYes = document.getElementById('confirmQuitYes');
    const confirmCancel = document.getElementById('confirmQuitCancel');
    const adminLink = document.getElementById('adminPanelLink');

    // Afficher le bouton d'administration UNIQUEMENT si un compte administrateur ou enseignant est connecté
    function syncAdminLinkVisibility() {
        if (!adminLink) return;
        const user = (typeof DB !== 'undefined' && typeof DB.getCurrentUser === 'function')
            ? DB.getCurrentUser()
            : null;
        const isStaff = Boolean(user && (user.role === 'admin' || user.role === 'enseignant'));
        adminLink.hidden = !isStaff;
        if (isStaff) {
            adminLink.setAttribute('href', user.role === 'enseignant' ? 'prof.php' : 'admin.php');
        }
        const lbl = document.getElementById('adminPanelLinkLabel');
        if (lbl && isStaff) {
            lbl.textContent = user.role === 'enseignant' ? 'Espace Enseignant' : 'Administration';
        }
    }
    window._syncAdminLinkVisibility = syncAdminLinkVisibility;
    syncAdminLinkVisibility();
    window.addEventListener('storage', syncAdminLinkVisibility);

    // Raccourci clavier discret (Ctrl+Shift+A) sur l'accueil : actif uniquement pour un administrateur ou enseignant connecté
    if (document.getElementById('mainPage')) {
        document.addEventListener('keydown', (e) => {
            if (e.ctrlKey && e.shiftKey && String(e.key || '').toLowerCase() === 'a') {
                const user = (typeof DB !== 'undefined' && typeof DB.getCurrentUser === 'function')
                    ? DB.getCurrentUser()
                    : null;
                if (!user || (user.role !== 'admin' && user.role !== 'enseignant')) return;
                e.preventDefault();
                window.location.href = user.role === 'enseignant' ? 'prof.php' : 'admin.php';
            }
        });
    }

    function performQuitExpulsion() {
        const cfg = getSiteConfigSafe();
        // 1. Coupe tout son immédiatement
        if (typeof AudioManager !== 'undefined' && typeof AudioManager.stopAll === 'function') {
            AudioManager.stopAll();
        }
        // 1b. Déconnexion automatique sur Quitter (pilotable en admin)
        if (cfg.logoutOnQuit !== false && typeof DB !== 'undefined' && typeof DB.logout === 'function') {
            try { DB.logout(); } catch (_) {}
        }
        // 2. Bascule vers l'écran de sortie (textes pilotables en admin)
        applySiteBranding();
        if (quitModal) quitModal.hidden = true;
        const mainPage = document.getElementById('mainPage');
        const exitPage = document.getElementById('exitPage');
        if (mainPage) mainPage.classList.add('hidden');
        if (exitPage) exitPage.classList.remove('hidden');

        // 4. Tentative synchrone de fermeture dans le geste utilisateur
        try { window.close(); } catch (_) {}
        try { window.open('', '_self', ''); window.close(); } catch (_) {}

        // 5. Si l'onglet reste ouvert (sécurité navigateur), expulsion propre vers about:blank
        setTimeout(() => {
            try { window.close(); } catch (_) {}
            const subtitle = document.querySelector('#exitPage .exit-subtitle');
            if (subtitle) subtitle.textContent = 'Fermeture de la session EDUQUEST…';
            setTimeout(() => {
                try {
                    window.location.replace('about:blank');
                } catch (_) {
                    if (subtitle) subtitle.textContent = 'Session terminée. Vous pouvez fermer cet onglet.';
                }
            }, 650);
        }, 450);
    }

    if (quitButton) {
        quitButton.addEventListener('click', () => {
            if (typeof AudioManager !== 'undefined' && typeof AudioManager.playSfx === 'function') {
                AudioManager.playSfx('click');
            }
            const cfg = getSiteConfigSafe();
            if (cfg.confirmBeforeQuit === false) {
                performQuitExpulsion();
                return;
            }
            if (quitModal) {
                quitModal.hidden = false;
                if (confirmCancel) confirmCancel.focus();
            } else if (confirm('Voulez-vous vraiment quitter EDUQUEST ?')) {
                performQuitExpulsion();
            }
        });
    }

    if (confirmYes) {
        confirmYes.addEventListener('click', performQuitExpulsion);
    }
    if (confirmCancel && quitModal) {
        confirmCancel.addEventListener('click', () => {
            quitModal.hidden = true;
        });
    }
    if (quitModal) {
        quitModal.addEventListener('click', (e) => {
            if (e.target === quitModal) quitModal.hidden = true;
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !quitModal.hidden) quitModal.hidden = true;
        });
    }
}

/* ==========================================================================
   4. AUTHENTIFICATION & COMPTE (Modale #modalLogin)
   ========================================================================== */
function initConnexion() {
    /* --- Récupération des éléments HTML de la page login.html --- */

    const classicLogin   = document.getElementById('classicLogin');   // Bouton "Connexion" (email+mdp)
    const registerBtn    = document.getElementById('registerBtn');    // Bouton "Créer un compte"
    const logoutBtn      = document.getElementById('logoutBtn');      // Bouton "Se déconnecter"
    const tabLogin       = document.getElementById('tabLogin');       // Onglet "Se connecter"
    const tabRegister    = document.getElementById('tabRegister');    // Onglet "Créer un compte"
    const panelLogin     = document.getElementById('panelLogin');     // Panneau du formulaire connexion
    const panelRegister  = document.getElementById('panelRegister'); // Panneau du formulaire inscription
    const userInfo       = document.getElementById('userInfo');       // Bloc "connecté en tant que"
    const userNameDisplay = document.getElementById('userNameDisplay'); // Texte du pseudo connecté

    /* --- Affichage conditionnel selon l'état de connexion --- */

    /**
     * Met à jour l'interface selon si un utilisateur est connecté ou non.
     * - Si connecté : affiche le bloc userInfo avec le pseudo du joueur
     * - Si non connecté : cache le bloc userInfo
     *
     * Appelée au chargement et après chaque logout.
     */
    function updateUserDisplay() {
        const user = DB.getCurrentUser(); // Retourne { username, email, role } ou null
        if (userInfo) {
            userInfo.style.display = user ? 'block' : 'none';
        }
        if (userNameDisplay && user) {
            userNameDisplay.innerHTML = `${eqIcon('user', 16, 'gold')} <span>${escapeHtml(user.username)}</span>`;
        }
        // Bouton du menu d'accueil : « MON COMPTE » une fois connecté (au lieu de « SE CONNECTER »)
        const openLoginLabel = document.querySelector('#openLoginBtn .menu-btn-text');
        if (openLoginLabel) {
            openLoginLabel.textContent = user ? 'MON COMPTE' : 'SE CONNECTER';
            const openLoginBtn = document.getElementById('openLoginBtn');
            if (openLoginBtn) {
                openLoginBtn.setAttribute('aria-label', user ? `Mon compte (${user.username})` : 'Se connecter');
            }
        }
        if (typeof window._syncAdminLinkVisibility === 'function') {
            window._syncAdminLinkVisibility();
        }
    }

    // Mise à jour immédiate dès le chargement de la page
    updateUserDisplay();

    // Si le mode Invité est désactivé et que l'utilisateur a été redirigé vers index.php?loginRequired=1
    try {
        const sp = new URLSearchParams(window.location.search || '');
        if (sp.get('loginRequired') === '1' && !DB.isLoggedIn()) {
            const m = document.getElementById('modalLogin');
            if (m) m.hidden = false;
            showNotification('Connexion requise pour jouer sur cet établissement.', 'info');
        }
    } catch { /* ignore */ }

    /* --- Gestion des onglets Connexion / Inscription --- */

    function isRegistrationAllowed() {
        const cfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function')
            ? AdminStore.getSiteConfig()
            : null;
        return !cfg || cfg.allowRegistration !== false;
    }

    if (tabLogin && tabRegister) {
        if (!isRegistrationAllowed()) {
            tabRegister.hidden = true;
            if (panelRegister) panelRegister.hidden = true;
        }

        tabLogin.addEventListener('click', () => {
            tabLogin.classList.add('active');
            tabRegister.classList.remove('active');
            if (panelLogin)    panelLogin.hidden    = false;
            if (panelRegister) panelRegister.hidden = true;
        });

        tabRegister.addEventListener('click', () => {
            if (!isRegistrationAllowed()) {
                showNotification('Les inscriptions sont temporairement fermées par l\'administrateur.', 'error');
                return;
            }
            tabRegister.classList.add('active');
            tabLogin.classList.remove('active');
            if (panelRegister) panelRegister.hidden = false;
            if (panelLogin)    panelLogin.hidden    = true;
        });
    }

    /* --- Connexion classique (email + mot de passe) --- */
    const handleClassicLogin = async (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        if (classicLogin && classicLogin.disabled) return;
        const email    = String((document.getElementById('loginEmail')    || {}).value || '').trim();
        const password = String((document.getElementById('loginPassword') || {}).value || '');

        if (!email || !password) {
            showNotification('Veuillez remplir tous les champs.', 'error');
            return;
        }

        if (classicLogin) classicLogin.disabled = true;
        showNotification('Connexion en cours...');
        try {
            const result = await DB.login(email, password);
            if (result && result.ok) {
                updateUserDisplay();
                showNotification('Bienvenue, ' + result.username + ' !');
                setTimeout(() => {
                    const m = document.getElementById('modalLogin');
                    if (m) m.hidden = true;
                    window.location.reload();
                }, 800);
            } else {
                showNotification((result && result.error) || 'Erreur de connexion.', 'error');
            }
        } catch (_) {
            showNotification('Erreur lors de la connexion.', 'error');
        } finally {
            if (classicLogin) classicLogin.disabled = false;
        }
    };
    if (panelLogin && panelLogin.tagName === 'FORM') {
        panelLogin.addEventListener('submit', handleClassicLogin);
    } else if (classicLogin) {
        classicLogin.addEventListener('click', handleClassicLogin);
    }

    /* --- Inscription (création d'un nouveau compte) --- */
    const handleRegisterSubmit = async (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        if (registerBtn && registerBtn.disabled) return;
        if (!isRegistrationAllowed()) {
            showNotification('Les inscriptions sont temporairement fermées par l\'administrateur.', 'error');
            return;
        }
        const email    = String((document.getElementById('regEmail')    || {}).value || '').trim();
        const username = String((document.getElementById('regUsername') || {}).value || '').trim();
        const password = String((document.getElementById('regPassword') || {}).value || '');
        const confirm  = String((document.getElementById('regConfirm')  || {}).value || '');
        const minPwLen = Math.max(6, parseInt(getSiteConfigSafe().minPasswordLength, 10) || 8);

        if (!email || !username || !password || !confirm) {
            showNotification('Veuillez remplir tous les champs.', 'error');
            return;
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            showNotification('Adresse e-mail invalide.', 'error');
            return;
        }
        if (password !== confirm) {
            showNotification('Les mots de passe ne correspondent pas.', 'error');
            return;
        }
        if (password.length < minPwLen) {
            showNotification(`Le mot de passe doit faire au moins ${minPwLen} caractères.`, 'error');
            return;
        }
        // RGPD (article 8, loi Informatique et Libertés art. 45) : moins de 15 ans = accord parental
        const ageOk = !!(document.getElementById('regAgeOk') || {}).checked;
        if (!ageOk) {
            showNotification('Coche la case : 15 ans ou plus, ou accord d\'un parent.', 'error');
            return;
        }

        if (registerBtn) registerBtn.disabled = true;
        showNotification('Création du compte...');
        try {
            const result = await DB.register(email, username, password, { ageOk });
            if (result && result.ok) {
                showNotification(
                    result.migratedGuest
                        ? 'Compte créé et progression conservée ! Bienvenue, ' + result.username + ' !'
                        : 'Compte créé ! Bienvenue, ' + result.username + ' !'
                );
                setTimeout(() => {
                    const m = document.getElementById('modalLogin');
                    if (m) m.hidden = true;
                    window.location.reload();
                }, 800);
            } else {
                showNotification((result && result.error) || 'Erreur lors de l\'inscription.', 'error');
            }
        } catch (_) {
            showNotification('Erreur lors de l\'inscription.', 'error');
        } finally {
            if (registerBtn) registerBtn.disabled = false;
        }
    };
    if (panelRegister && panelRegister.tagName === 'FORM') {
        panelRegister.addEventListener('submit', handleRegisterSubmit);
    } else if (registerBtn) {
        registerBtn.addEventListener('click', handleRegisterSubmit);
    }

    /* --- Rejoindre une classe réelle via code d'invitation --- */
    const joinClassBox = document.getElementById('joinClassBox');
    if (joinClassBox) {
        joinClassBox.style.display = getSiteConfigSafe().allowClassJoin === false ? 'none' : 'flex';
    }
    async function joinClassByInvitationCode(rawCode) {
        const code = String(rawCode || '').trim().toUpperCase();
        if (!code) { showNotification('Saisis le code donné par ton enseignant.', 'error'); return false; }
        if (!window.EduSync || typeof window.EduSync.postApi !== 'function') {
            showNotification('Fonction disponible uniquement en mode connecté SQL.', 'error');
            return false;
        }
        const res = await window.EduSync.postApi('classes.php', { action: 'join', code });
        if (res && res.classe) {
            if (res.classe.niveau && typeof DB !== 'undefined' && typeof DB.setNiveau === 'function') {
                DB.setNiveau(res.classe.niveau);
            }
            if (res.classe.filiere && typeof DB !== 'undefined' && typeof DB.setFiliere === 'function') {
                const niv = (res.classe.niveau || (DB.getNiveau && DB.getNiveau()) || '2nde');
                const normFil = (typeof AdminStore !== 'undefined' && typeof AdminStore.normalizeFiliereId === 'function')
                    ? AdminStore.normalizeFiliereId(res.classe.filiere, niv)
                    : res.classe.filiere;
                DB.setFiliere(normFil);
            }
        }
        showNotification('Classe rejointe : ' + ((res.classe && res.classe.nom) || code) + ' !');
        window.dispatchEvent(new CustomEvent('eduquest:class-joined', { detail: res.classe || null }));
        return true;
    }

    const joinClassBtn = document.getElementById('joinClassBtn');
    if (joinClassBtn) {
        joinClassBtn.addEventListener('click', async () => {
            const inp = document.getElementById('joinClassCode');
            joinClassBtn.disabled = true;
            try {
                const ok = await joinClassByInvitationCode(inp && inp.value);
                if (ok && inp) inp.value = '';
            } catch (err) {
                showNotification((err && err.message) || 'Code de classe invalide.', 'error');
            } finally {
                joinClassBtn.disabled = false;
            }
        });
    }

    // Lien direct / QR Code d'invitation (?join=CODE sur index.php ou dashboard.php)
    (function handleDirectClassJoinLink() {
        if (typeof window === 'undefined' || !window.location) return;
        let code = '';
        try {
            const params = new URLSearchParams(window.location.search || '');
            const urlCode = String(params.get('join') || '').trim().toUpperCase();
            if (/^[A-Z0-9-]{3,24}$/.test(urlCode)) {
                code = urlCode;
                params.delete('join');
                const nextQs = params.toString();
                const cleanUrl = window.location.pathname + (nextQs ? ('?' + nextQs) : '') + (window.location.hash || '');
                if (window.history && typeof window.history.replaceState === 'function') {
                    window.history.replaceState(null, '', cleanUrl);
                }
            } else if (window.sessionStorage) {
                const pending = String(window.sessionStorage.getItem('eduquest_pending_join_code') || '').trim().toUpperCase();
                if (/^[A-Z0-9-]{3,24}$/.test(pending)) {
                    code = pending;
                }
            }
        } catch (_) { return; }
        if (!code || getSiteConfigSafe().allowClassJoin === false) return;

        const curUser = (typeof DB !== 'undefined' && typeof DB.getCurrentUser === 'function') ? DB.getCurrentUser() : null;
        if (!curUser) {
            try { if (window.sessionStorage) window.sessionStorage.setItem('eduquest_pending_join_code', code); } catch (_) {}
            if (document.getElementById('dashboardPage') && !document.getElementById('modalLogin')) {
                window.location.href = 'index.php?join=' + encodeURIComponent(code);
                return;
            }
            const inp = document.getElementById('joinClassCode');
            if (inp) inp.value = code;
            setTimeout(() => {
                if (typeof window._openLoginModal === 'function') window._openLoginModal();
                else {
                    const m = document.getElementById('modalLogin');
                    if (m) m.hidden = false;
                }
                showNotification('Connecte-toi ou crée ton compte pour rejoindre la classe (' + code + ') !');
            }, 250);
            return;
        }

        try { if (window.sessionStorage) window.sessionStorage.removeItem('eduquest_pending_join_code'); } catch (_) {}
        setTimeout(async () => {
            if (!confirm('Veux-tu rejoindre la classe associée au code « ' + code + ' » ?')) return;
            try {
                const ok = await joinClassByInvitationCode(code);
                if (ok && document.getElementById('dashboardPage')) {
                    setTimeout(() => window.location.reload(), 700);
                }
            } catch (err) {
                showNotification((err && err.message) || 'Code de classe invalide.', 'error');
            }
        }, 300);
    })();

    /* --- Déconnexion --- */
    if (logoutBtn) {
        logoutBtn.addEventListener('click', async () => {
            logoutBtn.disabled = true;
            try {
                await DB.logout();
                showNotification('Déconnecté.');
                updateUserDisplay();
                setTimeout(() => {
                    const m = document.getElementById('modalLogin');
                    if (m) m.hidden = true;
                    window.location.reload();
                }, 600);
            } catch (_) {
                showNotification('Erreur lors de la déconnexion.', 'error');
            } finally {
                logoutBtn.disabled = false;
            }
        });
    }

    /* --- Déconnecter tous mes appareils (audit V-06) : cet appareil reste connecté --- */
    const logoutAllBtn = document.getElementById('logoutAllBtn');
    if (logoutAllBtn) {
        if (!window.EduSync || typeof window.EduSync.postApi !== 'function') {
            logoutAllBtn.hidden = true; // mode secours JS sans serveur : aucune session distante
        } else {
            logoutAllBtn.addEventListener('click', async () => {
                if (!confirm('Déconnecter tous vos autres appareils (ordinateurs, tablettes, téléphones) ? Cet appareil reste connecté.')) return;
                logoutAllBtn.disabled = true;
                try {
                    await window.EduSync.postApi('auth.php', { action: 'logout_everywhere' });
                    showNotification('Tous vos autres appareils ont été déconnectés.');
                } catch (err) {
                    showNotification((err && err.message) || 'Action impossible pour le moment.', 'error');
                } finally {
                    logoutAllBtn.disabled = false;
                }
            });
        }
    }

    /* --- Export et suppression de mes données (audit V-12) --- */
    const exportMyDataBtn = document.getElementById('exportMyDataBtn');
    const deleteMyAccountBtn = document.getElementById('deleteMyAccountBtn');
    if (!window.EduSync || typeof window.EduSync.postApi !== 'function') {
        if (exportMyDataBtn) exportMyDataBtn.hidden = true; // mode secours JS sans serveur : données déjà locales
        if (deleteMyAccountBtn) deleteMyAccountBtn.hidden = true;
    } else {
        if (exportMyDataBtn) {
            exportMyDataBtn.addEventListener('click', async () => {
                exportMyDataBtn.disabled = true;
                try {
                    const res = await window.EduSync.postApi('auth.php', { action: 'export_my_data' });
                    const blob = new Blob([JSON.stringify(res.data || {}, null, 2)], { type: 'application/json;charset=utf-8' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = res.filename || 'eduquest-mes-donnees.json';
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 2000);
                    showNotification('Tes données ont été exportées.');
                } catch (err) {
                    showNotification((err && err.message) || 'Export impossible pour le moment.', 'error');
                } finally {
                    exportMyDataBtn.disabled = false;
                }
            });
        }
        if (deleteMyAccountBtn) {
            deleteMyAccountBtn.addEventListener('click', async () => {
                if (!confirm('Supprimer définitivement ton compte, ta progression et tes données ? Cette action est irréversible.')) return;
                const password = prompt('Pour confirmer, saisis ton mot de passe actuel :');
                if (!password) return;
                deleteMyAccountBtn.disabled = true;
                try {
                    await window.EduSync.postApi('auth.php', { action: 'delete_my_account', password, confirm: true });
                    try { await DB.logout(); } catch (_) { /* la session serveur est déjà fermée */ }
                    showNotification('Ton compte a été supprimé.');
                    setTimeout(() => window.location.reload(), 800);
                } catch (err) {
                    showNotification((err && err.message) || 'Suppression impossible pour le moment.', 'error');
                } finally {
                    deleteMyAccountBtn.disabled = false;
                }
            });
        }
    }

    const modalLogin = document.getElementById('modalLogin');
    const closeLoginX = document.getElementById('closeLoginX');
    const closeLoginModal = () => {
        if (modalLogin) modalLogin.hidden = true;
    };
    if (closeLoginX) closeLoginX.addEventListener('click', closeLoginModal);
    if (modalLogin) {
        modalLogin.addEventListener('click', (e) => {
            if (e.target === modalLogin) closeLoginModal();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !modalLogin.hidden) closeLoginModal();
        });
    }
    window._openLoginModal = function () {
        updateUserDisplay();
        if (modalLogin) modalLogin.hidden = false;
    };
}

/* ==========================================================================
   5. GESTION DES OPTIONS & APPARENCE (Modale #modalOptions — v1.30.0)
   Disponible en overlay sur TOUTES les pages de jeu (index, dashboard, map)
   sans jamais rediriger le joueur vers l'accueil.
   ========================================================================== */
// _optionsOpenedFromHash déclaré globalement dans js/app.js

/**
 * Monte automatiquement la modale #modalOptions sur dashboard.php et map.php
 * (si absente du HTML initial) afin d'ouvrir les Options sur place sans quitter la page.
 */
function ensureOptionsModal() {
    const existing = document.getElementById('modalOptions');
    if (existing) return existing;
    if (typeof document === 'undefined' || !document.body) return null;
    if (document.getElementById('admApp')) return null; // Jamais injecter sur admin.php
    const hasTrigger = document.querySelector('.options-wheel, #openOptionsBtn, #dashboard-app, .map-header');
    if (!hasTrigger) return null;

    const modal = document.createElement('div');
    modal.id = 'modalOptions';
    modal.className = 'modal-overlay';
    modal.hidden = true;
    modal.innerHTML = `
        <section class="options-container" role="dialog" aria-modal="true" aria-labelledby="optionsModalTitle">
            <button type="button" class="modal-top-close" id="closeOptionsX" aria-label="Fermer les options" title="Fermer">${eqIcon('close', 16)}</button>
            <h1 class="options-header" id="optionsModalTitle">${eqIcon('settings', 26, 'gold')} OPTIONS</h1>

            <div class="option-group">
                <label class="checkbox-container">
                    <span class="checkbox">
                        <input type="checkbox" id="sonsActifs" checked>
                        <span class="checkbox-mark">✓</span>
                    </span>
                    <span class="option-label">${eqIcon('volumeOn', 17, 'gold')} Sons globaux (musique et bruitages)</span>
                </label>
            </div>

            <div class="option-group">
                <label class="checkbox-container">
                    <span class="checkbox">
                        <input type="checkbox" id="musiqueActive" checked>
                        <span class="checkbox-mark">✓</span>
                    </span>
                    <span class="option-label">${eqIcon('music', 17, 'cyan')} Musique de fond</span>
                </label>
            </div>

            <div class="option-group">
                <label class="checkbox-container">
                    <span class="checkbox">
                        <input type="checkbox" id="effetsActifs" checked>
                        <span class="checkbox-mark">✓</span>
                    </span>
                    <span class="option-label">${eqIcon('bell', 17, 'gold')} Bruitages et effets sonores</span>
                </label>
            </div>

            <div class="option-group">
                <label class="option-label" for="volumeMusique">${eqIcon('volumeOn', 17, 'gold')} Volume Musique</label>
                <div class="slider-container">
                    <input type="range" min="0" max="100" value="75" class="slider" id="volumeMusique">
                    <span class="volume-value" id="valueMusiqueDisplay">75%</span>
                </div>
            </div>

            <div class="option-group">
                <label class="option-label" for="volumeEffets">${eqIcon('volumeLow', 17, 'cyan')} Volume Effets Sonores</label>
                <div class="slider-container">
                    <input type="range" min="0" max="100" value="80" class="slider" id="volumeEffets">
                    <span class="volume-value" id="valueEffetsDisplay">80%</span>
                </div>
            </div>

            <div class="option-group" id="optionsChronoGroup">
                <label class="checkbox-container">
                    <span class="checkbox">
                        <input type="checkbox" id="modeChrono" checked>
                        <span class="checkbox-mark">✓</span>
                    </span>
                    <span class="option-label">${eqIcon('timer', 17, 'gold')} Mode Défi Chronométré (<span id="chronoDurationLabel">45s</span>)</span>
                </label>
            </div>

            <div class="option-group">
                <label class="checkbox-container">
                    <span class="checkbox">
                        <input type="checkbox" id="particules" checked>
                        <span class="checkbox-mark">✓</span>
                    </span>
                    <span class="option-label">${eqIcon('sparkle', 17, 'gold')} Effets de particules</span>
                </label>
            </div>

            <div class="option-group">
                <label class="checkbox-container">
                    <span class="checkbox">
                        <input type="checkbox" id="animationsActives" checked>
                        <span class="checkbox-mark">✓</span>
                    </span>
                    <span class="option-label">${eqIcon('palette', 17, 'violet')} Animations esthétiques de l'interface</span>
                </label>
                <p class="adm-hint" style="margin-top: 4px; padding-left: 36px;">
                    Désactive les ondulations, flottements d'îles et pulsations décoratives.
                </p>
            </div>

            <div class="option-group">
                <label class="checkbox-container">
                    <span class="checkbox">
                        <input type="checkbox" id="ecoMode">
                        <span class="checkbox-mark">✓</span>
                    </span>
                    <span class="option-label">${eqIcon('battery', 17, 'emerald')} Économie d'énergie</span>
                </label>
                <p class="adm-hint" style="margin-top: 4px; padding-left: 36px;">
                    Désactive les animations d'arrière-plan pour économiser la batterie.
                </p>
            </div>

            <div class="option-group">
                <label class="option-label" for="optionsNiveauSelect">${eqIcon('gradCap', 17, 'gold')} Classe / Niveau scolaire</label>
                <div style="margin-top: 8px;">
                    <select class="dash-grade-select" id="optionsNiveauSelect" style="width: 100%; max-width: 100%;"></select>
                </div>
                <p class="adm-hint" id="optionsNiveauHint" style="margin-top: 4px; padding-left: 4px;">
                    Adapte automatiquement les matières et questions aux programmes officiels.
                </p>
            </div>

            <div class="option-group" id="optionsFiliereGroup">
                <label class="option-label" for="optionsFiliereSelect">${eqIcon('compass', 17, 'cyan')} Filière / Spécialité (Lycée &amp; BTS)</label>
                <div style="margin-top: 8px;">
                    <select class="dash-grade-select" id="optionsFiliereSelect" style="width: 100%; max-width: 100%;"></select>
                </div>
                <p class="adm-hint" style="margin-top: 4px; padding-left: 4px;">
                    Débloque les matières officielles propres à ta filière.
                </p>
            </div>

            <div id="optionsAppearanceSection">
                <div class="options-section-title">${eqIcon('palette', 18, 'gold')} Apparence &amp; Thèmes</div>

                <div class="option-group" id="optionsThemeGroup">
                    <div class="options-theme-header">
                        <span class="option-label">${eqIcon('planet', 17, 'cyan')} Thèmes visuels <span class="options-theme-count" id="optionsThemeCount"></span></span>
                        <button type="button" class="options-theme-shop-link" id="optionsOpenThemeShop">Boutique Thèmes →</button>
                    </div>
                    <div class="options-theme-grid" id="optionsThemeGrid" role="radiogroup" aria-label="Sélection du thème visuel"></div>
                    <p class="adm-hint" style="margin-top: 6px; padding-left: 4px;">
                        Achète de nouveaux thèmes dans la Boutique pour les débloquer ici.
                    </p>
                </div>

                <div class="option-group">
                    <label class="option-label" for="btnColorPicker">${eqIcon('sliders', 17, 'gold')} Couleur des boutons</label>
                    <div class="color-presets-row" id="btnColorPresets" role="group" aria-label="Préréglages couleur des boutons">
                        <button type="button" class="color-swatch" data-btn-preset="default" data-btn="#24354f" style="background: #24354f;" title="Acier nocturne (Défaut)"></button>
                        <button type="button" class="color-swatch" data-btn-preset="foret" data-btn="#234730" style="background: #234730;" title="Vert forêt"></button>
                        <button type="button" class="color-swatch" data-btn-preset="or" data-btn="#5c451c" style="background: #5c451c;" title="Bronze doré"></button>
                        <button type="button" class="color-swatch" data-btn-preset="cobalt" data-btn="#1d3c6a" style="background: #1d3c6a;" title="Bleu cobalt"></button>
                        <button type="button" class="color-swatch" data-btn-preset="prune" data-btn="#49245c" style="background: #49245c;" title="Prune cosmique"></button>
                        <button type="button" class="color-swatch" data-btn-preset="ardoise" data-btn="#2d3748" style="background: #2d3748;" title="Ardoise douce"></button>
                        <label class="color-picker-wrap">
                            <span>Libre :</span>
                            <input type="color" id="btnColorPicker" class="color-picker-input" value="#24354f" aria-label="Couleur personnalisée des boutons">
                        </label>
                    </div>
                </div>

                <div class="option-group">
                    <label class="option-label" for="btnBrightness">${eqIcon('sun', 17, 'gold')} Luminosité des boutons</label>
                    <div class="slider-container">
                        <input type="range" min="45" max="110" value="80" class="slider" id="btnBrightness">
                        <span class="volume-value" id="valueBtnBrightnessDisplay">80%</span>
                    </div>
                    <div class="appearance-reset-row">
                        <button type="button" class="btn-appearance-reset" id="resetAppearanceBtn">${eqIcon('refresh', 14)} Réinitialiser l'apparence</button>
                    </div>
                </div>
            </div>

            <div class="options-project-info" style="margin-top: 10px; margin-bottom: 12px; padding: 10px 12px; border-radius: 8px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); text-align: center; font-size: 13px; color: var(--muted, #94a3b8); display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 8px;">
                <span>${eqIcon('sparkle', 14, 'gold')} Projet EDUQUEST</span> ·
                <a href="credits.php" style="color: var(--gold-soft, #f3cf7a); text-decoration: none; font-weight: 700;">✨ Les Créateurs</a> ·
                <a href="https://github.com/EDUQUEST2026-2027/EDUQUEST_PHP_SQL" target="_blank" rel="noopener noreferrer" id="optionsGithubLink" style="color: var(--cyan, #38bdf8); text-decoration: none; font-weight: 600;">${eqIcon('github', 14, 'cyan')} Dépôt GitHub</a>
            </div>

            <div class="options-buttons">
                <button type="button" class="option-button" id="saveOptions">${eqIcon('save', 16, 'gold')} SAUVEGARDER</button>
                <button type="button" class="option-button danger" id="backButton">${eqIcon('arrowLeft', 16)} FERMER</button>
            </div>
        </section>
    `;
    document.body.appendChild(modal);
    return modal;
}

/** Retourne tous les thèmes actifs du catalogue Boutique (Astral garanti en premier). */
function getShopThemesCatalog() {
    const catalog = (typeof getShopCatalogSafe === 'function') ? getShopCatalogSafe() : [];
    const themes = catalog.filter(item => item && !item.disabled && item.category === 'theme');
    if (!themes.some(t => t.id === 'default')) {
        themes.unshift({ id: 'default', name: 'Thème Astral (Origine)', category: 'theme', color: '#c8a84b', cost: 0 });
    }
    return themes;
}

function initOptions() {
    ensureOptionsModal();

    const volumeMusique      = document.getElementById('volumeMusique');
    const volumeEffets       = document.getElementById('volumeEffets');
    const sonsActifs         = document.getElementById('sonsActifs');
    const musiqueActive      = document.getElementById('musiqueActive');
    const effetsActifs       = document.getElementById('effetsActifs');
    const saveOptionsBtn     = document.getElementById('saveOptions');
    const backButton         = document.getElementById('backButton');
    const closeOptionsX      = document.getElementById('closeOptionsX');
    const modalOptionsEl     = document.getElementById('modalOptions');
    const particulesCheckbox = document.getElementById('particules');
    const ecoModeCheckbox    = document.getElementById('ecoMode');
    const animationsCheckbox = document.getElementById('animationsActives');
    const modeChronoCheckbox = document.getElementById('modeChrono');
    const chronoDurLabel     = document.getElementById('chronoDurationLabel');
    const optNiveauSelect    = document.getElementById('optionsNiveauSelect');
    const optNiveauHint      = document.getElementById('optionsNiveauHint');
    const optFiliereGroup    = document.getElementById('optionsFiliereGroup');
    const optFiliereSelect   = document.getElementById('optionsFiliereSelect');

    // Contrôles d'apparence (Thèmes débloqués depuis la Boutique, Couleur & Luminosité boutons)
    const optionsThemeGrid     = document.getElementById('optionsThemeGrid');
    const optionsThemeCount    = document.getElementById('optionsThemeCount');
    const optionsOpenThemeShop = document.getElementById('optionsOpenThemeShop');
    const btnColorPresets      = document.getElementById('btnColorPresets');
    const btnColorPicker       = document.getElementById('btnColorPicker');
    const btnBrightness        = document.getElementById('btnBrightness');
    const btnBrightnessDisp    = document.getElementById('valueBtnBrightnessDisplay');
    const resetAppearanceBtn   = document.getElementById('resetAppearanceBtn');

    if (!saveOptionsBtn) return;

    // Etat courant d'apparence en cours d'édition
    let curUiPreset  = getOption('uiPreset') || 'default';
    let curUiColor   = getOption('uiColor') || '#0d1f3a';
    let curUiAccent  = getOption('uiAccent') || '#c8a84b';
    let curBtnPreset = getOption('btnPreset') || 'default';
    let curBtnColor  = getOption('btnColor') || '#24354f';
    let curThemeId   = getOption('dash_equippedTheme') || (getSiteConfigSafe().defaultTheme || 'default');

    // 1. Durée dynamique du chrono (AdminStore.siteConfig.quizTimerSeconds)
    if (chronoDurLabel) {
        const durSec = (typeof QuizTimer !== 'undefined' && typeof QuizTimer.getConfiguredDuration === 'function')
            ? QuizTimer.getConfiguredDuration()
            : (parseInt(getSiteConfigSafe().quizTimerSeconds, 10) || 45);
        chronoDurLabel.textContent = durSec + 's';
    }

    // 2. Peuplement dynamique du sélecteur de classe depuis AdminStore.getLevels()
    if (optNiveauSelect && typeof AdminStore !== 'undefined' && typeof AdminStore.getLevels === 'function') {
        const levels = AdminStore.getLevels();
        if (Array.isArray(levels) && levels.length > 0) {
            optNiveauSelect.innerHTML = levels.map(l => {
                const isBts = l.id === 'bts1' || l.id === 'bts2';
                const cycle = isBts ? 'Supérieur' : (l.band === 'lycee' ? 'Lycée' : 'Collège');
                return `<option value="${escapeHtml(l.id)}">🎓 ${escapeHtml(l.label || l.id)} (${cycle})</option>`;
            }).join('');
        }
    }

    // 3. Peuplement dynamique du sélecteur de filière filtré par niveau d'études (2nde / 1ère-Tle / BTS)
    function populateFiliereOptionsForNiveau(niveauId, preferredFiliere) {
        if (!optFiliereSelect || typeof AdminStore === 'undefined') return;
        const filieres = (typeof AdminStore.getFilieresForNiveau === 'function')
            ? AdminStore.getFilieresForNiveau(niveauId)
            : (typeof AdminStore.getActiveFilieres === 'function' ? AdminStore.getActiveFilieres() : []);
        if (Array.isArray(filieres) && filieres.length > 0) {
            optFiliereSelect.innerHTML = filieres.map(f =>
                `<option value="${escapeHtml(f.id)}">${escapeHtml(f.icon || '🧭')} ${escapeHtml(f.label || f.id)}</option>`
            ).join('');
            const resolved = (typeof AdminStore.resolveFiliereForNiveau === 'function')
                ? AdminStore.resolveFiliereForNiveau(preferredFiliere || optFiliereSelect.value, niveauId)
                : (preferredFiliere || filieres[0].id);
            optFiliereSelect.value = filieres.some(f => f.id === resolved) ? resolved : filieres[0].id;
        }
    }

    function syncFiliereGroupVisibility(preferredFiliere) {
        if (!optFiliereGroup || !optNiveauSelect) return;
        const niv = optNiveauSelect.value;
        const applicable = (typeof AdminStore !== 'undefined' && typeof AdminStore.isFiliereApplicable === 'function')
            ? AdminStore.isFiliereApplicable(niv)
            : ['2nde', '1ere', 'terminale', 'bts1', 'bts2'].includes(niv);
        optFiliereGroup.hidden = !applicable;
        if (applicable) {
            populateFiliereOptionsForNiveau(niv, preferredFiliere);
        }
    }

    /** Affiche la grille des thèmes (débloqués par achat en Boutique vs verrouillés). */
    function renderOptionsThemes() {
        if (!optionsThemeGrid) return;
        const themes = getShopThemesCatalog();
        const ownedList = getOwnedSkinsSafe();
        const activeTheme = curThemeId || 'default';

        const unlocked = [];
        const locked = [];
        themes.forEach(t => {
            if (isShopItemOwned(t, ownedList)) unlocked.push(t);
            else locked.push(t);
        });
        const ordered = unlocked.concat(locked);

        if (optionsThemeCount) {
            optionsThemeCount.textContent = `${unlocked.length}/${themes.length} débloqués`;
        }

        const shopEnabled = getSiteConfigSafe().enableShop !== false;
        if (optionsOpenThemeShop) {
            optionsOpenThemeShop.hidden = !shopEnabled;
        }

        optionsThemeGrid.innerHTML = ordered.map(t => {
            const isOwned = isShopItemOwned(t, ownedList);
            const isActive = isOwned && activeTheme === t.id;
            const color = safeHexColor(t.color, '#c8a84b');
            const label = eqStripEmoji(t.name).replace(/^Thème\s+/i, '');
            const statusText = isActive
                ? '✓ Actif'
                : (isOwned ? 'Débloqué' : `🔒 ${Number(t.cost) || 0} pièces`);
            return `<button type="button" class="options-theme-card ${isActive ? 'is-active' : ''} ${isOwned ? 'is-unlocked' : 'is-locked'}" data-theme-id="${escapeHtml(t.id)}" data-owned="${isOwned ? 'true' : 'false'}" role="radio" aria-checked="${isActive ? 'true' : 'false'}" style="--tc:${color};" title="${escapeHtml(eqStripEmoji(t.name))}${isOwned ? '' : ' — À débloquer dans la Boutique'}">
                <span class="options-theme-dot" aria-hidden="true"></span>
                <span class="options-theme-info">
                    <span class="options-theme-name">${escapeHtml(label)}</span>
                    <span class="options-theme-status">${escapeHtml(statusText)}</span>
                </span>
            </button>`;
        }).join('');
    }

    function selectUnlockedTheme(themeId) {
        const themes = getShopThemesCatalog();
        const theme = themes.find(t => t.id === themeId);
        if (!theme) return;
        const ownedList = getOwnedSkinsSafe();
        if (!isShopItemOwned(theme, ownedList)) {
            showNotification(`🔒 Achète « ${eqStripEmoji(theme.name)} » (${theme.cost} pièces) dans la Boutique pour le débloquer !`, 'error');
            return;
        }
        curThemeId = theme.id;
        curUiPreset = 'default'; // Garantit que le thème choisi s'affiche sans être masqué par une teinte custom
        saveOption('dash_equippedTheme', curThemeId);
        saveOption('uiPreset', 'default');
        applyAppearanceSettings();
        renderOptionsThemes();
        if (typeof checkBadges === 'function') {
            try { checkBadges({ theme: curThemeId, themeEquipped: curThemeId !== 'default' }); } catch (_) {}
        }
        if (typeof AudioManager !== 'undefined' && typeof AudioManager.playSfx === 'function') {
            AudioManager.playSfx('click');
        }
        window.dispatchEvent(new CustomEvent('eduquest:options-updated', { detail: { theme: curThemeId } }));
        showNotification(`🎨 Thème « ${eqStripEmoji(theme.name)} » appliqué !`);
    }

    let _audioSaveTimer = null;
    function scheduleAudioSave(key, val) {
        if (_audioSaveTimer) clearTimeout(_audioSaveTimer);
        _audioSaveTimer = setTimeout(() => {
            _audioSaveTimer = null;
            saveOption(key, val);
        }, 140);
    }

    function updateVolumeMusique(applyLive = true, immediateSave = false) {
        if (!volumeMusique) return;
        const disp = document.getElementById('valueMusiqueDisplay');
        if (disp) disp.textContent = volumeMusique.value + '%';
        if (applyLive) {
            if (immediateSave) saveOption('volumeMusique', volumeMusique.value);
            else scheduleAudioSave('volumeMusique', volumeMusique.value);
            if (typeof AudioManager !== 'undefined' && typeof AudioManager.setMusicVolume === 'function') {
                AudioManager.setMusicVolume(volumeMusique.value);
            }
        }
    }

    function updateVolumeEffets(applyLive = true, immediateSave = false) {
        if (!volumeEffets) return;
        const disp = document.getElementById('valueEffetsDisplay');
        if (disp) disp.textContent = volumeEffets.value + '%';
        if (applyLive) {
            if (immediateSave) saveOption('volumeEffets', volumeEffets.value);
            else scheduleAudioSave('volumeEffets', volumeEffets.value);
            if (typeof AudioManager !== 'undefined' && typeof AudioManager.setSfxVolume === 'function') {
                AudioManager.setSfxVolume(volumeEffets.value);
            }
        }
    }

    function updateBtnBrightnessDisplay() {
        if (!btnBrightness) return;
        const pct = parseInt(btnBrightness.value, 10) || 80;
        if (btnBrightnessDisp) btnBrightnessDisp.textContent = pct + '%';
        document.documentElement.style.setProperty('--btn-brightness', (pct / 100).toFixed(2));
    }

    function refreshAppearanceSwatches() {
        if (btnColorPresets) {
            btnColorPresets.querySelectorAll('.color-swatch').forEach(sw => {
                sw.classList.toggle('active', sw.dataset.btnPreset === curBtnPreset);
            });
        }
        if (btnColorPicker && /^#[0-9a-f]{6}$/i.test(curBtnColor)) btnColorPicker.value = curBtnColor;
        renderOptionsThemes();
    }

    function updateSoundControlsState(userInitiated = false) {
        if (!sonsActifs || !musiqueActive || !effetsActifs) return;
        const allActive        = sonsActifs.checked;
        const musiqueContainer = musiqueActive.closest('.checkbox-container');
        const effetsContainer  = effetsActifs.closest('.checkbox-container');

        if (!allActive) {
            if (!musiqueActive.disabled) musiqueActive.dataset.prevChecked = String(musiqueActive.checked);
            if (!effetsActifs.disabled)  effetsActifs.dataset.prevChecked  = String(effetsActifs.checked);
            musiqueActive.checked  = false;
            musiqueActive.disabled = true;
            effetsActifs.checked   = false;
            effetsActifs.disabled  = true;
            if (musiqueContainer) musiqueContainer.classList.add('disabled');
            if (effetsContainer)  effetsContainer.classList.add('disabled');
        } else {
            musiqueActive.disabled = false;
            effetsActifs.disabled  = false;
            if (musiqueActive.dataset.prevChecked !== undefined) {
                musiqueActive.checked = musiqueActive.dataset.prevChecked !== 'false';
            }
            if (effetsActifs.dataset.prevChecked !== undefined) {
                effetsActifs.checked = effetsActifs.dataset.prevChecked !== 'false';
            }
            if (musiqueContainer) musiqueContainer.classList.remove('disabled');
            if (effetsContainer)  effetsContainer.classList.remove('disabled');
        }

        if (userInitiated) {
            saveCurrentOptionsLocally();
            if (typeof AudioManager !== 'undefined' && typeof AudioManager.syncWithOptions === 'function') {
                AudioManager.syncWithOptions(true);
            }
        }
    }

    function isQuizActiveInDom() {
        if (document.getElementById('dashQuizOverlay')) return true;
        const mapModal = document.getElementById('level-modal');
        return Boolean(mapModal && !mapModal.hidden);
    }

    function chargerOptionsUI() {
        const siteCfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function')
            ? AdminStore.getSiteConfig()
            : null;
        const defaultBgm = siteCfg && siteCfg.defaultBgmVolume != null ? String(siteCfg.defaultBgmVolume) : '35';
        const defaultSfx = siteCfg && siteCfg.defaultSfxVolume != null ? String(siteCfg.defaultSfxVolume) : '60';
        const defaultSoundOn = !siteCfg || siteCfg.soundEnabledByDefault !== false;
        const chronoAllowed = !siteCfg || siteCfg.enableChrono !== false;
        const defaultChronoOn = chronoAllowed && (!siteCfg || siteCfg.chronoEnabledByDefault !== false);
        const allowClientAppearance = !siteCfg || siteCfg.allowClientAppearance !== false;

        const chronoGroup = document.getElementById('optionsChronoGroup');
        if (chronoGroup) chronoGroup.style.display = chronoAllowed ? '' : 'none';
        const appearanceSection = document.getElementById('optionsAppearanceSection');
        if (appearanceSection) appearanceSection.style.display = allowClientAppearance ? '' : 'none';

        if (chronoDurLabel) {
            const durSec = (typeof QuizTimer !== 'undefined' && typeof QuizTimer.getConfiguredDuration === 'function')
                ? QuizTimer.getConfiguredDuration()
                : (parseInt(siteCfg && siteCfg.quizTimerSeconds, 10) || 45);
            chronoDurLabel.textContent = durSec + 's';
        }

        if (volumeMusique) volumeMusique.value = getOption('volumeMusique') || defaultBgm;
        if (volumeEffets) volumeEffets.value   = getOption('volumeEffets')  || defaultSfx;
        updateVolumeMusique(false);
        updateVolumeEffets(false);

        ['particules', 'ecoMode', 'sonsActifs', 'musiqueActive', 'effetsActifs', 'modeChrono', 'animationsActives'].forEach(id => {
            const value = getOption(id);
            const el    = document.getElementById(id);
            if (!el) return;
            if (id === 'modeChrono' && !chronoAllowed) {
                el.checked = false;
                return;
            }
            if (value !== null) {
                el.checked = value === 'true';
            } else if (['sonsActifs', 'musiqueActive', 'effetsActifs'].includes(id)) {
                el.checked = defaultSoundOn;
            } else if (id === 'modeChrono') {
                el.checked = defaultChronoOn;
            } else if (id === 'animationsActives') {
                el.checked = true;
            } else if (id === 'particules') {
                el.checked = !siteCfg || siteCfg.enableParticlesByDefault !== false;
            } else {
                el.checked = false;
            }
        });

        if (optNiveauSelect && typeof DB !== 'undefined' && DB.getNiveau) {
            optNiveauSelect.value = DB.getNiveau() || (siteCfg && siteCfg.defaultNiveau) || '6eme';
        }
        const savedFil = (typeof DB !== 'undefined' && DB.getFiliere)
            ? (DB.getFiliere() || (siteCfg && siteCfg.defaultFiliere) || 'generale')
            : 'generale';
        syncFiliereGroupVisibility(savedFil);

        // Verrouillage du sélecteur de classe/filière (pendant un exercice ou verrouillage global admin)
        const adminLocksClass = Boolean(siteCfg && siteCfg.allowClassSwitch === false && !isStaffSessionSafe());
        const lockGrade = adminLocksClass || ((!siteCfg || siteCfg.hideGradeDuringQuiz !== false) && isQuizActiveInDom());
        if (optNiveauSelect) optNiveauSelect.disabled = lockGrade;
        if (optFiliereSelect) optFiliereSelect.disabled = lockGrade;
        if (optNiveauHint) {
            optNiveauHint.textContent = adminLocksClass
                ? '🔒 Changement de classe verrouillé par votre établissement.'
                : (lockGrade
                    ? '🔒 Changement de classe verrouillé pendant un exercice en cours.'
                    : 'Adapte automatiquement les matières et questions aux programmes officiels.');
        }

        if (sonsActifs && !sonsActifs.checked && musiqueActive && effetsActifs) {
            musiqueActive.dataset.prevChecked = getOption('musiqueActive') || 'true';
            effetsActifs.dataset.prevChecked  = getOption('effetsActifs')  || 'true';
            musiqueActive.disabled = true;
            effetsActifs.disabled  = true;
        }
        updateSoundControlsState(false);

        // Apparence (thème boutique débloqué + boutons)
        const adminTheme     = (siteCfg && siteCfg.defaultTheme) || 'default';
        const adminUiPreset  = (siteCfg && siteCfg.defaultUiPreset) || 'default';
        const adminUiColor   = (siteCfg && siteCfg.defaultUiColor) || '#0d1f3a';
        const adminUiAccent  = (siteCfg && siteCfg.defaultUiAccent) || '#c8a84b';
        const adminBtnPreset = (siteCfg && siteCfg.defaultBtnPreset) || 'default';
        const adminBtnColor  = (siteCfg && siteCfg.defaultBtnColor) || '#24354f';
        const adminBtnBright = (siteCfg && siteCfg.defaultBtnBrightness != null) ? String(siteCfg.defaultBtnBrightness) : '80';

        const savedTheme = getOption('dash_equippedTheme') || adminTheme;
        const ownedList = getOwnedSkinsSafe();
        const themeObj = getShopThemesCatalog().find(t => t.id === savedTheme);
        curThemeId   = (themeObj && isShopItemOwned(themeObj, ownedList)) ? themeObj.id : 'default';
        curUiPreset  = getOption('uiPreset') || adminUiPreset;
        curUiColor   = getOption('uiColor') || adminUiColor;
        curUiAccent  = getOption('uiAccent') || adminUiAccent;
        curBtnPreset = getOption('btnPreset') || adminBtnPreset;
        curBtnColor  = getOption('btnColor') || adminBtnColor;
        if (btnBrightness) {
            btnBrightness.value = getOption('btnBrightness') || adminBtnBright;
            updateBtnBrightnessDisplay();
        }
        refreshAppearanceSwatches();
    }

    function saveCurrentOptionsLocally() {
        const patch = {
            dash_equippedTheme: curThemeId || 'default',
            uiPreset: curUiPreset,
            uiColor: curUiColor,
            uiAccent: curUiAccent,
            btnPreset: curBtnPreset,
            btnColor: curBtnColor,
        };
        if (volumeMusique) patch.volumeMusique = volumeMusique.value;
        if (volumeEffets) patch.volumeEffets = volumeEffets.value;
        if (particulesCheckbox) patch.particules = String(particulesCheckbox.checked);
        if (ecoModeCheckbox) patch.ecoMode = String(ecoModeCheckbox.checked);
        if (sonsActifs) {
            patch.sonsActifs = String(sonsActifs.checked);
            if (musiqueActive) {
                patch.musiqueActive = sonsActifs.checked ? String(musiqueActive.checked) : String(musiqueActive.dataset.prevChecked !== 'false');
            }
            if (effetsActifs) {
                patch.effetsActifs = sonsActifs.checked ? String(effetsActifs.checked) : String(effetsActifs.dataset.prevChecked !== 'false');
            }
        }
        if (animationsCheckbox) patch.animationsActives = String(animationsCheckbox.checked);
        if (modeChronoCheckbox) patch.modeChrono = String(modeChronoCheckbox.checked);
        if (btnBrightness) patch.btnBrightness = String(btnBrightness.value);

        if (typeof DB !== 'undefined' && typeof DB.saveOptions === 'function') {
            DB.saveOptions(patch);
        } else {
            Object.entries(patch).forEach(([k, v]) => saveOption(k, v));
        }

        if (optNiveauSelect && !optNiveauSelect.disabled && typeof DB !== 'undefined' && DB.setNiveau && optNiveauSelect.value) {
            DB.setNiveau(optNiveauSelect.value);
        }
        syncFiliereGroupVisibility(optFiliereSelect ? optFiliereSelect.value : undefined);
        if (optFiliereSelect && !optFiliereSelect.disabled && optFiliereGroup && !optFiliereGroup.hidden && typeof DB !== 'undefined' && DB.setFiliere && optFiliereSelect.value) {
            DB.setFiliere(optFiliereSelect.value);
        }

        if (typeof _effectiveSubjectsCache !== 'undefined') _effectiveSubjectsCache.clear();
        const niv = currentNiveau();
        const fil = currentFiliere(niv);
        if (typeof getEffectiveSubjects === 'function' && (document.getElementById('dashboard-app') || document.querySelector('.map-header'))) {
            DASH_SUBJECTS = getEffectiveSubjects(niv, fil);
        }

        applyAppearanceSettings();
        applyParticulesSetting();
        applyEcoModeSetting();
        applyAnimationsSetting();

        window.dispatchEvent(new CustomEvent('eduquest:options-updated', {
            detail: { niveau: niv, filiere: fil, theme: curThemeId || 'default' }
        }));
    }

    function closeOptionsModal() {
        if (modalOptionsEl) modalOptionsEl.hidden = true;
        _optionsOpenedFromHash = false;
        if (window.location.hash === '#options' && window.history && typeof window.history.replaceState === 'function') {
            try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch (_) {}
        }
    }

    // Exposition globale : ouvre/ferme les options SUR PLACE sans jamais rediriger vers l'accueil
    window._syncOptionsModalUI = chargerOptionsUI;
    window._closeOptionsModal = closeOptionsModal;
    window._openOptionsModal = function () {
        chargerOptionsUI();
        if (modalOptionsEl) modalOptionsEl.hidden = false;
    };

    chargerOptionsUI();

    /* --- Écouteurs audio --- */
    if (sonsActifs) sonsActifs.addEventListener('change', () => updateSoundControlsState(true));
    if (musiqueActive) {
        musiqueActive.addEventListener('change', () => {
            saveCurrentOptionsLocally();
            if (typeof AudioManager !== 'undefined' && typeof AudioManager.syncWithOptions === 'function') {
                AudioManager.syncWithOptions(true);
            }
        });
    }
    if (effetsActifs) {
        effetsActifs.addEventListener('change', () => {
            saveCurrentOptionsLocally();
            if (effetsActifs.checked && (!sonsActifs || sonsActifs.checked) && typeof AudioManager !== 'undefined') {
                AudioManager.playSfx('click');
            }
        });
    }

    if (volumeMusique) {
        volumeMusique.addEventListener('input', () => updateVolumeMusique(true, false));
        volumeMusique.addEventListener('change', () => {
            if (_audioSaveTimer) { clearTimeout(_audioSaveTimer); _audioSaveTimer = null; }
            saveCurrentOptionsLocally();
        });
    }
    if (volumeEffets) {
        volumeEffets.addEventListener('input', () => updateVolumeEffets(true, false));
        volumeEffets.addEventListener('change', () => {
            if (_audioSaveTimer) { clearTimeout(_audioSaveTimer); _audioSaveTimer = null; }
            saveCurrentOptionsLocally();
            if (typeof AudioManager !== 'undefined') AudioManager.playSfx('click');
        });
    }

    /* --- Écouteurs Thèmes (débloqués via Boutique) & Apparence --- */
    let _appearanceSaveTimer = null;
    function scheduleAppearanceSave() {
        if (_appearanceSaveTimer) clearTimeout(_appearanceSaveTimer);
        _appearanceSaveTimer = setTimeout(() => {
            _appearanceSaveTimer = null;
            saveCurrentOptionsLocally();
        }, 120);
    }

    if (optionsThemeGrid) {
        optionsThemeGrid.addEventListener('click', (e) => {
            const card = e.target.closest('.options-theme-card');
            if (!card) return;
            selectUnlockedTheme(card.dataset.themeId);
        });
    }
    if (optionsOpenThemeShop) {
        optionsOpenThemeShop.addEventListener('click', () => {
            if (typeof window._dashOpenThemeShop === 'function') {
                closeOptionsModal();
                window._dashOpenThemeShop();
            } else {
                window.location.href = 'dashboard.php#boutique-themes';
            }
        });
    }
    if (btnColorPresets) {
        btnColorPresets.querySelectorAll('.color-swatch').forEach(sw => {
            sw.addEventListener('click', () => {
                curBtnPreset = sw.dataset.btnPreset || 'default';
                curBtnColor  = sw.dataset.btn || '#24354f';
                refreshAppearanceSwatches();
                saveCurrentOptionsLocally();
            });
        });
    }
    if (btnColorPicker) {
        btnColorPicker.addEventListener('input', () => {
            curBtnPreset = 'custom';
            curBtnColor  = btnColorPicker.value;
            document.documentElement.setAttribute('data-btn-custom', 'true');
            document.documentElement.style.setProperty('--ui-btn-bg', curBtnColor);
            document.documentElement.style.setProperty('--ui-btn-border', curBtnColor);
            document.documentElement.style.setProperty('--ui-btn-text', _contrastTextForHex(curBtnColor));
            refreshAppearanceSwatches();
            scheduleAppearanceSave();
        });
        btnColorPicker.addEventListener('change', () => {
            if (_appearanceSaveTimer) { clearTimeout(_appearanceSaveTimer); _appearanceSaveTimer = null; }
            saveCurrentOptionsLocally();
        });
    }
    if (btnBrightness) {
        btnBrightness.addEventListener('input', () => {
            updateBtnBrightnessDisplay();
            scheduleAppearanceSave();
        });
        btnBrightness.addEventListener('change', () => {
            if (_appearanceSaveTimer) { clearTimeout(_appearanceSaveTimer); _appearanceSaveTimer = null; }
            saveCurrentOptionsLocally();
        });
    }
    if (resetAppearanceBtn) {
        resetAppearanceBtn.addEventListener('click', () => {
            const cfg = getSiteConfigSafe();
            curThemeId   = cfg.defaultTheme || 'default';
            curUiPreset  = cfg.defaultUiPreset || 'default';
            curUiColor   = cfg.defaultUiColor || '#0d1f3a';
            curUiAccent  = cfg.defaultUiAccent || '#c8a84b';
            curBtnPreset = cfg.defaultBtnPreset || 'default';
            curBtnColor  = cfg.defaultBtnColor || '#24354f';
            if (btnBrightness) {
                btnBrightness.value = String(cfg.defaultBtnBrightness != null ? cfg.defaultBtnBrightness : 80);
                updateBtnBrightnessDisplay();
            }
            refreshAppearanceSwatches();
            saveCurrentOptionsLocally();
            showNotification('🎨 Apparence réinitialisée par défaut !');
        });
    }

    /* --- Écouteurs affichage, classe & filière --- */
    if (ecoModeCheckbox) ecoModeCheckbox.addEventListener('change', saveCurrentOptionsLocally);
    if (particulesCheckbox) particulesCheckbox.addEventListener('change', saveCurrentOptionsLocally);
    if (animationsCheckbox) animationsCheckbox.addEventListener('change', saveCurrentOptionsLocally);
    if (modeChronoCheckbox) modeChronoCheckbox.addEventListener('change', saveCurrentOptionsLocally);
    if (optNiveauSelect) {
        optNiveauSelect.addEventListener('change', () => {
            syncFiliereGroupVisibility();
            saveCurrentOptionsLocally();
        });
    }
    if (optFiliereSelect) optFiliereSelect.addEventListener('change', saveCurrentOptionsLocally);

    /* --- Boutons Sauvegarder, Fermer & Fermeture rapide --- */
    saveOptionsBtn.addEventListener('click', () => {
        saveCurrentOptionsLocally();
        if (typeof AudioManager !== 'undefined' && typeof AudioManager.syncWithOptions === 'function') {
            AudioManager.syncWithOptions(true);
        }
        showNotification('Options sauvegardées et appliquées !');
        setTimeout(closeOptionsModal, 450);
    });

    if (backButton) {
        backButton.addEventListener('click', () => {
            saveCurrentOptionsLocally();
            closeOptionsModal();
        });
    }

    if (closeOptionsX) {
        closeOptionsX.addEventListener('click', () => {
            saveCurrentOptionsLocally();
            closeOptionsModal();
        });
    }

    if (modalOptionsEl) {
        modalOptionsEl.addEventListener('click', (e) => {
            if (e.target === modalOptionsEl) {
                saveCurrentOptionsLocally();
                closeOptionsModal();
            }
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !modalOptionsEl.hidden) {
                saveCurrentOptionsLocally();
                closeOptionsModal();
            }
        });
    }
}

/* ==========================================================================
   6. CÉLÉBRATIONS (confettis)
   Moteur de confettis Canvas autonome, optimisé mobile & respectueux des options.
   ========================================================================== */

const Celebrate = (() => {
    const COLORS = ['#ffd166', '#c8a84b', '#6bca82', '#4cc9f0', '#f72585', '#b388ff', '#ff9f43'];
    let canvas = null, ctx = null, particles = [], rafId = null;
    let burstTimer = null;
    let lastConfettiAt = 0;
    let viewW = 0, viewH = 0;
    const CONFETTI_COOLDOWN_MS = 1800;

    function isMobileViewport() {
        if (typeof window === 'undefined') return false;
        const narrow = window.innerWidth <= 768;
        const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
        return narrow || coarse;
    }

    function particlesBlocked() {
        if (typeof getOption === 'function') {
            if (getOption('animationsActives') === 'false') return true;
            if (getOption('particules') === 'false') return true;
            if (getOption('ecoMode') === 'true') return true;
        }
        return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    let needsResize = true;

    function ensureCanvas() {
        if (canvas) {
            if (needsResize || canvas.width === 0) resize();
            return;
        }
        canvas = document.createElement('canvas');
        canvas.className = 'confetti-canvas';
        canvas.setAttribute('aria-hidden', 'true');
        canvas.style.position = 'fixed';
        canvas.style.top = '0';
        canvas.style.left = '0';
        canvas.style.width = '100vw';
        canvas.style.height = '100vh';
        canvas.style.pointerEvents = 'none';
        canvas.style.zIndex = '999999';
        document.body.appendChild(canvas);
        ctx = canvas.getContext('2d');
        resize();
        window.addEventListener('resize', () => { needsResize = true; }, { passive: true });
    }

    function resize() {
        if (!canvas || !ctx) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        viewW = window.innerWidth;
        viewH = window.innerHeight;
        canvas.width = Math.round(viewW * dpr);
        canvas.height = Math.round(viewH * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        needsResize = false;
    }

    function releaseCanvasMemory() {
        if (canvas) {
            canvas.width = 0;
            canvas.height = 0;
            needsResize = true;
        }
    }

    function clear() {
        particles = [];
        if (burstTimer) {
            clearTimeout(burstTimer);
            burstTimer = null;
        }
        if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = null;
        }
        if (ctx && canvas && canvas.width > 0) {
            ctx.clearRect(0, 0, viewW || window.innerWidth, viewH || window.innerHeight);
        }
        releaseCanvasMemory();
    }

    function spawn(x, y, count, spread, power, angle) {
        const mobile = isMobileViewport();
        const maxParticles = mobile ? 36 : 110;
        const room = Math.max(0, maxParticles - particles.length);
        const actualCount = Math.min(count, room);
        if (actualCount <= 0) return;

        for (let i = 0; i < actualCount; i++) {
            const a = angle + (Math.random() - 0.5) * spread;
            const v = power * (0.5 + Math.random() * 0.65);
            particles.push({
                x, y,
                vx: Math.cos(a) * v,
                vy: Math.sin(a) * v,
                w: mobile ? (4.5 + Math.random() * 3.5) : (6 + Math.random() * 5),
                h: mobile ? (3 + Math.random() * 3.5) : (4 + Math.random() * 5),
                rot: Math.random() * Math.PI,
                vr: (Math.random() - 0.5) * 0.28,
                color: COLORS[(Math.random() * COLORS.length) | 0],
                shape: Math.random() < 0.35 ? 'circle' : 'rect',
                life: 0,
                maxLife: mobile ? (65 + Math.random() * 38) : (105 + Math.random() * 55),
            });
        }
        if (!rafId) rafId = requestAnimationFrame(tick);
    }

    function tick() {
        if (needsResize || (canvas && canvas.width === 0)) resize();
        ctx.clearRect(0, 0, viewW, viewH);
        const alive = [];
        const maxY = viewH + 36;
        for (let i = 0; i < particles.length; i++) {
            const p = particles[i];
            if (p.life >= p.maxLife || p.y >= maxY) continue;
            p.life++;
            p.vy += 0.19;
            p.vx *= 0.985;
            p.vy *= 0.985;
            p.x += p.vx + Math.sin(p.life / 10) * 0.45;
            p.y += p.vy;
            p.rot += p.vr;
            ctx.save();
            ctx.globalAlpha = Math.max(0, 1 - p.life / p.maxLife);
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            ctx.fillStyle = p.color;
            if (p.shape === 'circle') {
                ctx.beginPath(); ctx.arc(0, 0, p.w / 2.5, 0, Math.PI * 2); ctx.fill();
            } else {
                ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.rot)));
            }
            ctx.restore();
            alive.push(p);
        }
        particles = alive;
        if (particles.length) {
            rafId = requestAnimationFrame(tick);
        } else {
            rafId = null;
            releaseCanvasMemory();
        }
    }

    function confettiEnabledBySite() {
        const cfg = (typeof AdminStore !== 'undefined' && typeof AdminStore.getSiteConfig === 'function')
            ? AdminStore.getSiteConfig()
            : null;
        return !cfg || cfg.enableConfetti !== false;
    }

    return {
        /** Célébration calibrée (sobre sur mobile, anti-spam intégré). */
        confetti() {
            if (particlesBlocked() || !confettiEnabledBySite()) return;
            const now = Date.now();
            if (now - lastConfettiAt < CONFETTI_COOLDOWN_MS) return;
            lastConfettiAt = now;
            ensureCanvas();
            const w = viewW || window.innerWidth, h = viewH || window.innerHeight;
            if (isMobileViewport()) {
                spawn(w * 0.2, h * 0.65, 11, 0.75, 11, -Math.PI / 2.5);
                spawn(w * 0.8, h * 0.65, 11, 0.75, 11, -Math.PI * 1.5 / 2.5);
            } else {
                spawn(0, h * 0.75, 28, 0.85, 15, -Math.PI / 3);
                spawn(w, h * 0.75, 28, 0.85, 15, -Math.PI * 2 / 3);
                if (burstTimer) clearTimeout(burstTimer);
                burstTimer = setTimeout(() => {
                    burstTimer = null;
                    if (!particlesBlocked() && confettiEnabledBySite()) {
                        ensureCanvas();
                        spawn((viewW || w) / 2, (viewH || h) * 0.35, 20, Math.PI * 2, 8, 0);
                    }
                }, 160);
            }
        },
        /** Petite explosion centrée sur un élément (ex : bouton « Réclamer »). */
        burst(el) {
            if (particlesBlocked() || !confettiEnabledBySite()) return;
            ensureCanvas();
            const r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
            const x = r ? r.left + r.width / 2 : (viewW || window.innerWidth) / 2;
            const y = r ? r.top + r.height / 2 : (viewH || window.innerHeight) / 2;
            const mobile = isMobileViewport();
            spawn(x, y, mobile ? 12 : 24, Math.PI * 2, mobile ? 7 : 9, 0);
        },
        clear,
    };
})();
window.Celebrate = Celebrate;

/* Quêtes journalières : déplacées dans js/features/daily-quests.js (v1.26).
   Ce fichier doit être chargé AVANT app.js ; il expose window.DailyQuests. */
if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.DailyQuests
    && (document.getElementById('dashboard-app') || document.querySelector('.map-header'))) {
    console.error('[EDUQUEST] js/features/daily-quests.js manquant : ajoutez-le avant app.js.');
}

/* ==========================================================================
   7. CARTE DES MATIÈRES (page map.php)
   Gère l'affichage et l'interaction de la carte de progression par matière.
   ========================================================================== */
/**
 * Initialise la page map.php.
 * Sort immédiatement si l'en-tête .map-header n'existe pas (pas sur cette page).
 *
 * FONCTIONNEMENT GÉNÉRAL :
 * - La matière et l'icône sont passées dans l'URL (ex: map.php?matiere=Mathématiques&icon=Image/ile/maths.svg)
 * - La progression est chargée de façon asynchrone via DB.loadProgress()
 * - Les 6 boutons de niveau (dots) sont mis à jour visuellement selon la progression
 * - Un clic sur un dot ouvre une modale pour simuler la complétion d'un niveau
 * - La progression est sauvegardée via DB.saveProgress() à chaque modification
 *
 * FORMAT DE LA PROGRESSION (objet JavaScript) :
 * {
 *   levels: {
 *     1: { unlocked: true,  stars: 3 },
 *     2: { unlocked: true,  stars: 0 },
 *     3: { unlocked: false, stars: 0 },
 *     ...
 *   }
 * }
 */
/**
 * Retourne un indice pédagogique adapté pour la leçon et la matière.
 */
