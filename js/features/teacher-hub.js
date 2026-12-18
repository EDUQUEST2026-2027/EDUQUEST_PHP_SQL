/* =============================================================================
   JS/FEATURES/TEACHER-HUB.JS — EDUQUEST v3.4.0
   Espace Classe côté Élève sur dashboard.php :
   - « Missions de mes profs » : progression calculée par le serveur, lancement
     direct de la matière cible et réclamation de la récompense (+XP / +pièces).
   - « Messages & Annonces » : annonces de classe épinglées, conseils et
     encouragements individuels avec accusé de lecture en un clic.
   - « Invitations » (audit V-04) : un enseignant qui ajoute l'élève par e-mail
     envoie une invitation ; l'élève l'accepte ou la refuse ici. Avant
     l'acceptation, l'enseignant n'a accès à aucune donnée de l'élève.
   - Masqué automatiquement si l'élève n'a ni mission active ni message reçu.
   ============================================================================= */
(function (root) {
    'use strict';

    const state = {
        initialized: false,
        loading: false,
        collapsed: false,
        activeTab: 'missions', // 'missions' | 'messages' | 'classes'
        assignments: [],
        messages: [],
        classes: [],
        invitations: [],
        invitationBusyId: 0,
        unreadCount: 0,
        claimingId: 0,
        callbacks: {
            onUpdate: null,
            onLaunchSubject: null,
            notify: null,
        },
    };

    function esc(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function canUseSqlApi() {
        return Boolean(
            root.EduSync
            && root.EduSync.isSqlMode
            && root.EduSync.user
            && typeof root.EduSync.postApi === 'function'
        );
    }

    function fmtShortDate(iso) {
        if (!iso) return '';
        const d = new Date(String(iso).replace(' ', 'T'));
        if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
        return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
    }

    function objectiveLabel(a) {
        const t = Number(a.objectifCible) || 1;
        if (a.objectifType === 'reach_level') return 'Atteindre le niveau ' + t;
        if (a.objectifType === 'stars_count') return 'Cumuler ' + t + ' étoile' + (t > 1 ? 's' : '') + ' ★';
        if (a.objectifType === 'quiz_perfect') return 'Obtenir 3★ sur ' + t + ' niveau' + (t > 1 ? 'x' : '');
        return 'Valider ' + t + ' niveau' + (t > 1 ? 'x' : '');
    }

    function levelName(niv) {
        if (!niv) return '';
        if (root.AdminStore && typeof root.AdminStore.levelLabel === 'function') {
            return root.AdminStore.levelLabel(niv);
        }
        return niv;
    }

    function emitUpdate(opts) {
        if (typeof state.callbacks.onUpdate === 'function') {
            state.callbacks.onUpdate(opts || {});
        }
    }

    function notify(msg, type) {
        if (typeof state.callbacks.notify === 'function') {
            state.callbacks.notify(msg, type);
        }
    }

    async function refresh() {
        if (!canUseSqlApi() || state.loading) return;
        state.loading = true;
        try {
            const results = await Promise.all([
                root.EduSync.postApi('assignments.php', { action: 'my_assignments' }).catch(function () { return null; }),
                root.EduSync.postApi('teacher-messages.php', { action: 'inbox' }).catch(function () { return null; }),
                root.EduSync.postApi('classes.php', { action: 'my_classes' }).catch(function () { return null; }),
            ]);
            const asgnRes = results[0];
            const msgRes = results[1];
            const clsRes = results[2];
            if (asgnRes && asgnRes.ok) {
                state.assignments = Array.isArray(asgnRes.assignments) ? asgnRes.assignments : [];
            }
            if (msgRes && msgRes.ok) {
                state.messages = Array.isArray(msgRes.messages) ? msgRes.messages : [];
                state.unreadCount = Number(msgRes.unreadCount) || 0;
            }
            if (clsRes && clsRes.ok) {
                state.classes = Array.isArray(clsRes.classes) ? clsRes.classes : [];
                state.invitations = Array.isArray(clsRes.invitations) ? clsRes.invitations : [];
            }
            // Bascule automatiquement sur l'onglet actif pertinent
            if (state.assignments.length === 0 && state.messages.length > 0) {
                state.activeTab = 'messages';
            } else if (state.assignments.length === 0 && state.messages.length === 0 && state.classes.length > 0) {
                state.activeTab = 'classes';
            } else if (state.messages.length === 0 && state.assignments.length > 0) {
                state.activeTab = 'missions';
            }
            emitUpdate({ walletChanged: false });
        } finally {
            state.loading = false;
        }
    }

    async function refreshAfterLevel() {
        if (!canUseSqlApi()) return;
        try {
            if (typeof root.EduSync.flush === 'function') {
                await root.EduSync.flush();
            }
        } catch (_e) { /* ignore */ }
        await refresh();
    }

    async function claim(devoirId, btnEl) {
        const id = Number(devoirId) || 0;
        if (!id || !canUseSqlApi() || state.claimingId === id) return;
        state.claimingId = id;
        try {
            if (typeof root.EduSync.flush === 'function') {
                await root.EduSync.flush();
            }
            const res = await root.EduSync.postApi('assignments.php', {
                action: 'claim_reward',
                devoirId: id,
            });
            if (root.DB && typeof root.DB.saveOption === 'function') {
                if (typeof res.xp === 'number') root.DB.saveOption('dash_xp', String(res.xp));
                if (typeof res.coins === 'number') root.DB.saveOption('dash_coins', String(res.coins));
            }
            if (btnEl && root.Celebrate && typeof root.Celebrate.burst === 'function') {
                root.Celebrate.burst(btnEl);
            }
            if (root.AudioManager && typeof root.AudioManager.playSfx === 'function') {
                root.AudioManager.playSfx('coin');
            }
            state.assignments = state.assignments.map(function (a) {
                if (Number(a.id) !== id) return a;
                return Object.assign({}, a, { claimed: true, canClaim: false, statut: 'termine', pct: 100 });
            });
            emitUpdate({ walletChanged: true });
            notify('🎓 Mission validée : +' + (res.xpGained || 0) + ' XP et +' + (res.coinsGained || 0) + ' pièces !');
        } catch (err) {
            notify((err && err.message) || 'Impossible de réclamer la récompense.', 'error');
        } finally {
            state.claimingId = 0;
        }
    }

    async function markRead(messageId) {
        if (!canUseSqlApi()) return;
        const id = Number(messageId) || 0;
        try {
            if (id > 0) {
                await root.EduSync.postApi('teacher-messages.php', { action: 'mark_read', messageId: id });
                state.messages = state.messages.map(function (m) {
                    if (Number(m.id) !== id) return m;
                    return Object.assign({}, m, { isRead: true });
                });
            } else {
                await root.EduSync.postApi('teacher-messages.php', { action: 'mark_read', markAll: true });
                state.messages = state.messages.map(function (m) {
                    return Object.assign({}, m, { isRead: true });
                });
            }
            state.unreadCount = state.messages.filter(function (m) { return !m.isRead; }).length;
            emitUpdate({ walletChanged: false });
        } catch (err) {
            notify((err && err.message) || 'Action impossible.', 'error');
        }
    }

    function launchSubject(matiere, niveau) {
        if (typeof state.callbacks.onLaunchSubject === 'function') {
            state.callbacks.onLaunchSubject(matiere, niveau);
        }
    }

    function toggleCollapse() {
        state.collapsed = !state.collapsed;
        try {
            sessionStorage.setItem('eduquest_thub_collapsed', state.collapsed ? '1' : '0');
        } catch (_e) { /* ignore */ }
        emitUpdate({ walletChanged: false });
    }

    async function leaveClass(classeId, classeNom) {
        const id = Number(classeId) || 0;
        if (!id || !canUseSqlApi()) return;
        const label = classeNom ? (' « ' + classeNom + ' »') : '';
        if (!confirm('Quitter la classe' + label + ' ? Tu conserves 100 % de ton compte, tes XP, tes pièces et ta progression libre.')) {
            return;
        }
        try {
            await root.EduSync.postApi('classes.php', { action: 'leave', classeId: id });
            state.classes = state.classes.filter(function (c) { return Number(c.id) !== id; });
            state.assignments = state.assignments.filter(function (a) { return Number(a.classeId) !== id; });
            state.messages = state.messages.filter(function (m) { return Number(m.classeId) !== id; });
            state.unreadCount = state.messages.filter(function (m) { return !m.isRead; }).length;
            emitUpdate({ walletChanged: false });
            notify('Tu as quitté la classe' + label + '. Bon jeu libre sur EduQuest !');
        } catch (err) {
            notify((err && err.message) || 'Impossible de quitter cette classe.', 'error');
        }
    }

    async function answerInvitation(invitationId, accept) {
        const id = Number(invitationId) || 0;
        if (!id || !canUseSqlApi() || state.invitationBusyId === id) return;
        const inv = state.invitations.find(function (i) { return Number(i.id) === id; }) || {};
        const label = inv.nom ? (' « ' + inv.nom + ' »') : '';
        if (!accept && !confirm('Refuser l\'invitation à rejoindre la classe' + label + ' ? L\'enseignant ne pourra pas suivre ta progression.')) {
            return;
        }
        state.invitationBusyId = id;
        try {
            const res = await root.EduSync.postApi('classes.php', {
                action: accept ? 'accept_invitation' : 'decline_invitation',
                invitationId: id,
            });
            state.invitations = state.invitations.filter(function (i) { return Number(i.id) !== id; });
            if (accept) {
                notify('Bienvenue dans la classe' + label + ' !');
                root.dispatchEvent(new CustomEvent('eduquest:class-joined', { detail: (res && res.classe) || null }));
                if (res && res.aligned && root.document && root.document.getElementById('dashboardPage')) {
                    // Niveau / filière alignés sur la classe : recharge pour afficher le nouveau parcours
                    setTimeout(function () { root.location.reload(); }, 700);
                }
            } else {
                notify('Invitation refusée' + label + '.');
                emitUpdate({ walletChanged: false });
            }
        } catch (err) {
            notify((err && err.message) || 'Action impossible sur cette invitation.', 'error');
        } finally {
            state.invitationBusyId = 0;
        }
    }

    function acceptInvitation(invitationId) {
        return answerInvitation(invitationId, true);
    }

    function declineInvitation(invitationId) {
        return answerInvitation(invitationId, false);
    }

    function renderInvitations() {
        if (!state.invitations.length) return '';
        return '<div class="thub-list" aria-label="Invitations de classe en attente">' + state.invitations.map(function (inv) {
            const iid = Number(inv.id);
            return '<article class="thub-card is-ready">'
                + '<div class="thub-card-main">'
                + '<div class="thub-meta-row">'
                + '<span class="thub-tag is-indiv">✉️ Invitation en attente</span>'
                + (inv.prof_nom ? '<span class="thub-tag">👩‍🏫 ' + esc(inv.prof_nom) + '</span>' : '')
                + (inv.cree_le ? '<span class="thub-date">Reçue le ' + esc(fmtShortDate(inv.cree_le)) + '</span>' : '')
                + '</div>'
                + '<h3 class="thub-card-title">' + esc(inv.nom || 'Classe') + '</h3>'
                + '<div class="thub-card-sub">Un enseignant t\'invite à rejoindre sa classe. Si tu acceptes, il pourra suivre ta progression, t\'envoyer des missions et des messages. Si tu refuses, il n\'aura accès à rien.</div>'
                + '</div>'
                + '<div class="thub-card-side" style="display:flex; gap:6px; flex-wrap:wrap;">'
                + '<button type="button" class="quest-claim-btn" data-on-click="window.TeacherHub.acceptInvitation(' + iid + ')">✓ Accepter</button>'
                + '<button type="button" class="thub-read-btn" data-on-click="window.TeacherHub.declineInvitation(' + iid + ')">✕ Refuser</button>'
                + '</div>'
                + '</article>';
        }).join('') + '</div>';
    }

    function setTab(tab) {
        state.activeTab = (tab === 'messages' || tab === 'classes') ? tab : 'missions';
        state.collapsed = false;
        emitUpdate({ walletChanged: false });
    }

    function renderMissionsList() {
        if (!state.assignments.length) {
            return '<div class="thub-empty">Aucune mission en cours pour le moment.</div>';
        }
        return '<div class="thub-list">' + state.assignments.map(function (a) {
            const pct = Math.min(100, Math.max(0, Number(a.pct) || 0));
            const isDone = a.statut === 'termine';
            let actionHtml = '';
            if (a.canClaim) {
                actionHtml = '<button type="button" class="quest-claim-btn" data-on-click="window.TeacherHub.claim(' + Number(a.id) + ', this)">🎁 Réclamer</button>';
            } else if (isDone) {
                actionHtml = '<span class="thub-done-stamp">✓ Terminé</span>';
            } else {
                actionHtml = '<button type="button" class="thub-play-btn" data-mat="' + esc(a.matiere) + '" data-niv="' + esc(a.niveau || '') + '" data-on-click="window.TeacherHub.launchSubject(this.dataset.mat, this.dataset.niv)">▶ Lancer</button>';
            }

            return '<article class="thub-card ' + (a.canClaim ? 'is-ready' : (isDone ? 'is-done' : (a.isLate ? 'is-late' : ''))) + '">'
                + '<div class="thub-card-main">'
                + '<div class="thub-meta-row">'
                + '<span class="thub-tag">🏫 ' + esc(a.classeNom) + ' · ' + esc(a.profNom) + '</span>'
                + (a.isIndividual ? '<span class="thub-tag is-indiv">👤 Mission personnalisée</span>' : '')
                + (a.dateEcheance
                    ? '<span class="thub-due ' + (a.isLate ? 'is-late' : '') + '">⏰ ' + (a.isLate ? 'En retard (' + esc(fmtShortDate(a.dateEcheance)) + ')' : 'Pour le ' + esc(fmtShortDate(a.dateEcheance))) + '</span>'
                    : '')
                + '</div>'
                + '<h3 class="thub-card-title">' + esc(a.titre) + '</h3>'
                + '<div class="thub-card-sub">📚 <b>' + esc(a.matiereNom) + '</b>'
                + (a.niveau ? ' (' + esc(levelName(a.niveau)) + ')' : '')
                + ' · 🎯 ' + esc(objectiveLabel(a)) + '</div>'
                + (a.consigne ? '<p class="thub-consigne">' + esc(a.consigne) + '</p>' : '')
                + '<div class="thub-prog-row">'
                + '<div class="thub-prog-track"><div class="thub-prog-fill" style="width:' + pct + '%"></div></div>'
                + '<span class="thub-prog-num mono">' + esc(a.current) + '/' + esc(a.objectifCible) + '</span>'
                + '<span class="quest-chip xp">+' + esc(a.recompenseXp) + ' XP</span>'
                + (a.recompenseCoins > 0 ? '<span class="quest-chip coin">+' + esc(a.recompenseCoins) + ' 🪙</span>' : '')
                + '</div>'
                + '</div>'
                + '<div class="thub-card-side">' + actionHtml + '</div>'
                + '</article>';
        }).join('') + '</div>';
    }

    function renderMessagesList() {
        if (!state.messages.length) {
            return '<div class="thub-empty">Aucun message ou annonce de tes professeurs.</div>';
        }
        const catMap = {
            annonce: { icon: '📢', label: 'Annonce', cls: 'is-annonce' },
            conseil: { icon: '💡', label: 'Conseil', cls: 'is-conseil' },
            encouragement: { icon: '🌟', label: 'Encouragement', cls: 'is-encouragement' },
        };
        return (state.unreadCount > 0
            ? '<div style="display:flex; justify-content:flex-end; margin-bottom:8px;">'
              + '<button type="button" class="thub-read-btn" data-on-click="window.TeacherHub.markRead(0)">✓ Tout marquer comme lu (' + state.unreadCount + ')</button>'
              + '</div>'
            : '')
            + '<div class="thub-list">' + state.messages.map(function (m) {
                const cat = catMap[m.categorie] || catMap.annonce;
                return '<article class="thub-msg ' + (!m.isRead ? 'is-unread' : '') + '">'
                    + '<div class="thub-meta-row">'
                    + (m.epingle ? '<span title="Épinglé">📌</span>' : '')
                    + '<span class="thub-cat ' + cat.cls + '">' + cat.icon + ' ' + esc(cat.label) + '</span>'
                    + '<span class="thub-tag">🏫 ' + esc(m.classeNom) + ' · ' + esc(m.profNom) + '</span>'
                    + (m.isIndividual ? '<span class="thub-tag is-indiv">👤 Pour toi</span>' : '')
                    + '<span class="thub-date">' + esc(fmtShortDate(m.createdAt)) + '</span>'
                    + (!m.isRead
                        ? '<button type="button" class="thub-read-btn" style="margin-left:auto;" data-on-click="window.TeacherHub.markRead(' + Number(m.id) + ')">✓ Lu</button>'
                        : '')
                    + '</div>'
                    + '<h3 class="thub-card-title">' + esc(m.titre) + '</h3>'
                    + '<div class="thub-msg-body">' + esc(m.contenu) + '</div>'
                    + '</article>';
            }).join('') + '</div>';
    }

    function renderClassesList() {
        if (!state.classes.length) {
            return '<div class="thub-empty">Tu n\'es inscrit dans aucune classe : tu profites librement de tout EduQuest !</div>';
        }
        return '<div class="thub-list">' + state.classes.map(function (c) {
            const cid = Number(c.id);
            const nom = String(c.nom || 'Classe');
            return '<article class="thub-card">'
                + '<div class="thub-card-main">'
                + '<div class="thub-meta-row">'
                + '<span class="thub-tag">🏫 Classe active</span>'
                + (c.niveau_defaut ? '<span class="thub-tag">' + esc(levelName(c.niveau_defaut)) + '</span>' : '')
                + (c.rejoint_le ? '<span class="thub-date">Rejoint le ' + esc(fmtShortDate(c.rejoint_le)) + '</span>' : '')
                + '</div>'
                + '<h3 class="thub-card-title">' + esc(nom) + '</h3>'
                + '<div class="thub-card-sub">Les missions sont optionnelles : tu restes libre de jouer à toutes les matières et tous les niveaux.</div>'
                + '</div>'
                + '<div class="thub-card-side">'
                + '<button type="button" class="thub-read-btn" data-leave-cid="' + cid + '" data-leave-nom="' + esc(nom) + '" data-on-click="window.TeacherHub.leaveClass(this.dataset.leaveCid, this.dataset.leaveNom)">Quitter</button>'
                + '</div>'
                + '</article>';
        }).join('') + '</div>';
    }

    function renderHtml() {
        if (!canUseSqlApi()) return '';
        const asgnCount = state.assignments.length;
        const msgCount = state.messages.length;
        const clsCount = state.classes.length;
        const invCount = state.invitations.length;
        if (asgnCount === 0 && msgCount === 0 && clsCount === 0 && invCount === 0) return '';

        const claimableCount = state.assignments.filter(function (a) { return a.canClaim; }).length;
        const todoCount = state.assignments.filter(function (a) { return a.statut !== 'termine'; }).length;
        const unread = state.unreadCount;

        return '<section class="quest-board thub-board ' + (state.collapsed ? 'is-collapsed' : '') + '" aria-label="Espace classe et professeurs">'
            + '<div class="quest-board-head">'
            + '<div class="quest-board-head-main">'
            + '<div class="quest-board-title-row">'
            + '<h2 class="quest-board-title">🎓 Espace de ma classe</h2>'
            + (claimableCount > 0 ? '<span class="quest-ready-pill">' + claimableCount + ' récompense' + (claimableCount > 1 ? 's' : '') + '</span>' : '')
            + (todoCount > 0 ? '<span class="thub-pill is-todo">🎯 ' + todoCount + ' à faire</span>' : '')
            + (unread > 0 ? '<span class="thub-pill is-unread">💬 ' + unread + ' nouveau' + (unread > 1 ? 'x' : '') + '</span>' : '')
            + (invCount > 0 ? '<span class="thub-pill is-todo">✉️ ' + invCount + ' invitation' + (invCount > 1 ? 's' : '') + '</span>' : '')
            + '</div>'
            + '<div class="quest-timer">Missions et conseils envoyés par tes enseignants</div>'
            + '</div>'
            + '<div class="quest-board-side">'
            + (asgnCount > 0
                ? '<button type="button" class="thub-tab-btn ' + (state.activeTab === 'missions' ? 'is-active' : '') + '" data-on-click="window.TeacherHub.setTab(\'missions\')">🎯 Missions (' + asgnCount + ')</button>'
                : '')
            + (msgCount > 0
                ? '<button type="button" class="thub-tab-btn ' + (state.activeTab === 'messages' ? 'is-active' : '') + '" data-on-click="window.TeacherHub.setTab(\'messages\')">💬 Messages (' + msgCount + ')' + (unread > 0 ? ' · <b>' + unread + '</b>' : '') + '</button>'
                : '')
            + (clsCount > 0
                ? '<button type="button" class="thub-tab-btn ' + (state.activeTab === 'classes' ? 'is-active' : '') + '" data-on-click="window.TeacherHub.setTab(\'classes\')">🏫 Mes classes (' + clsCount + ')</button>'
                : '')
            + '<button type="button" class="quest-toggle-btn" data-on-click="window.TeacherHub.toggleCollapse()" aria-expanded="' + String(!state.collapsed) + '" title="' + (state.collapsed ? 'Afficher' : 'Réduire') + '">'
            + (state.collapsed ? '▸' : '▾')
            + '</button>'
            + '</div></div>'
            // Les invitations restent visibles même panneau replié : l'élève doit pouvoir y répondre
            + renderInvitations()
            + (state.collapsed ? '' : (state.activeTab === 'messages' ? renderMessagesList() : (state.activeTab === 'classes' ? renderClassesList() : renderMissionsList())))
            + '</section>';
    }

    function init(callbacks) {
        state.callbacks = Object.assign(state.callbacks, callbacks || {});
        try {
            state.collapsed = sessionStorage.getItem('eduquest_thub_collapsed') === '1';
        } catch (_e) { /* ignore */ }
        if (!state.initialized) {
            state.initialized = true;
            root.addEventListener('eduquest:class-joined', function () {
                refresh();
            });
        }
        refresh();
    }

    root.TeacherHub = {
        init: init,
        refresh: refresh,
        refreshAfterLevel: refreshAfterLevel,
        renderHtml: renderHtml,
        claim: claim,
        markRead: markRead,
        leaveClass: leaveClass,
        acceptInvitation: acceptInvitation,
        declineInvitation: declineInvitation,
        launchSubject: launchSubject,
        toggleCollapse: toggleCollapse,
        setTab: setTab,
    };
})(typeof globalThis !== 'undefined' ? globalThis : window);
