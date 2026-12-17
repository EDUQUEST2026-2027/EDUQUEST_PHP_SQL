/* =============================================================================
   JS/PROF/MESSAGES-VIEW.JS — EDUQUEST v3.2.0
   Vue « Annonces & Messages » de l'Espace Enseignant (prof.php) :
   - Envoi d'annonces de classe épinglables et de conseils/encouragements individuels
   - Suivi des accusés de lecture (« Lu par X / Y élèves »)
   ============================================================================= */
(function () {
    'use strict';

    const api = window.EduProfApi;
    const CAT_META = {
        annonce: { label: '📢 Annonce de classe', cls: 'is-annonce' },
        conseil: { label: '💡 Conseil pédagogique', cls: 'is-conseil' },
        encouragement: { label: '🌟 Encouragement', cls: 'is-encouragement' },
    };

    const state = {
        loaded: false,
        loading: false,
        error: '',
        filterClasseId: 0,
        messages: [],
        composeOpen: false,
        formClasseId: 0,
        formJoueurId: 0,
        formCat: 'annonce',
        classMembersCache: {},
    };

    async function ensureClassMembers(classeId) {
        const cid = Number(classeId) || 0;
        if (cid <= 0) return [];
        if (Array.isArray(state.classMembersCache[cid])) {
            return state.classMembersCache[cid];
        }
        try {
            const res = await api.post('teacher.php', { action: 'class_dashboard', classeId: cid });
            const list = Array.isArray(res.members) ? res.members : [];
            state.classMembersCache[cid] = list;
            return list;
        } catch (_e) {
            return [];
        }
    }

    async function load() {
        state.loading = true;
        state.error = '';
        if (window.PROF) window.PROF.rerender();
        try {
            const res = await api.post('teacher-messages.php', {
                action: 'list',
                classeId: state.filterClasseId || 0,
            });
            state.messages = Array.isArray(res.messages) ? res.messages : [];
            state.loaded = true;
        } catch (err) {
            state.error = (err && err.message) || 'Impossible de charger les messages.';
        } finally {
            state.loading = false;
            if (window.PROF) window.PROF.rerender();
        }
    }

    async function openCompose(prefill) {
        const classes = (window.PROF ? window.PROF.getClasses() : []).filter(function (c) { return !c.archivee; });
        const cid = (prefill && Number(prefill.classeId)) || state.filterClasseId || (classes[0] ? Number(classes[0].id) : 0);
        const jid = (prefill && Number(prefill.joueurId)) || 0;
        state.composeOpen = true;
        state.formClasseId = cid;
        state.formJoueurId = jid;
        state.formCat = (prefill && prefill.categorie) || (jid > 0 ? 'conseil' : 'annonce');
        if (cid > 0) {
            await ensureClassMembers(cid);
        }
        if (window.PROF) window.PROF.rerender();
    }

    function renderCompose(classes) {
        if (!state.composeOpen) return '';
        const cid = state.formClasseId || (classes[0] ? Number(classes[0].id) : 0);
        const members = state.classMembersCache[cid] || [];

        return '<div class="prf-card prf-card-gold" style="margin-bottom:14px;">'
            + '<div class="prf-toolbar">'
            + '<h3 style="margin:0; color:var(--gold-soft);">💬 Nouvelle annonce ou conseil élève</h3>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm prf-right" id="prfMsgCancelBtn">✕ Fermer</button>'
            + '</div>'
            + '<form id="prfMsgForm" style="display:flex; flex-direction:column; gap:12px;">'
            + '<div class="prf-grid-3">'
            + '<div class="prf-field"><label for="prfMsgClasse">Classe *</label>'
            + '<select class="prf-select" id="prfMsgClasse" required>'
            + classes.map(function (c) {
                return '<option value="' + Number(c.id) + '"' + (Number(c.id) === cid ? ' selected' : '') + '>' + api.esc(c.nom) + '</option>';
            }).join('')
            + '</select></div>'
            + '<div class="prf-field"><label for="prfMsgJoueur">Destinataire</label>'
            + '<select class="prf-select" id="prfMsgJoueur">'
            + '<option value="0">🏫 Toute la classe (' + members.length + ' élève' + (members.length > 1 ? 's' : '') + ')</option>'
            + members.map(function (m) {
                return '<option value="' + Number(m.id) + '"' + (Number(m.id) === Number(state.formJoueurId) ? ' selected' : '') + '>👤 ' + api.esc(m.username) + ' (message privé)</option>';
            }).join('')
            + '</select></div>'
            + '<div class="prf-field"><label for="prfMsgCat">Catégorie</label>'
            + '<select class="prf-select" id="prfMsgCat">'
            + Object.keys(CAT_META).map(function (k) {
                return '<option value="' + k + '"' + (k === state.formCat ? ' selected' : '') + '>' + api.esc(CAT_META[k].label) + '</option>';
            }).join('')
            + '</select></div>'
            + '</div>'

            + '<div class="prf-field"><label for="prfMsgTitre">Objet / Titre *</label>'
            + '<input class="prf-input" id="prfMsgTitre" maxlength="140" required placeholder="Ex. Contrôle de vendredi — points clés à réviser"></div>'
            + '<div class="prf-field"><label for="prfMsgContenu">Message *</label>'
            + '<textarea class="prf-textarea" id="prfMsgContenu" maxlength="2000" required placeholder="Écrivez votre annonce de classe, conseil méthodologique ou mot d\'encouragement…"></textarea></div>'

            + '<label style="display:inline-flex; align-items:center; gap:8px; cursor:pointer; font-size:0.92rem;">'
            + '<input type="checkbox" id="prfMsgPin"> 📌 Épingler en tête sur le tableau de bord élève'
            + '</label>'

            + '<div style="display:flex; gap:8px;">'
            + '<button type="submit" class="prf-btn prf-btn-ok">📨 Envoyer</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost" id="prfMsgCancelBtn2">Annuler</button>'
            + '</div></form></div>';
    }

    function render() {
        if (!state.loaded && !state.loading && !state.error) {
            setTimeout(load, 0);
        }
        const allClasses = window.PROF ? window.PROF.getClasses() : [];
        const activeClasses = allClasses.filter(function (c) { return !c.archivee; });

        return '<div class="prf-toolbar">'
            + '<div><h2 style="margin:0; font-family:\'Cinzel\',serif; color:var(--gold-soft);">💬 Annonces &amp; Messagerie pédagogique</h2>'
            + '<p class="prf-hint" style="margin:2px 0 0;">Publiez une annonce pour toute une classe ou envoyez un conseil / encouragement individuel visible dès l\'ouverture du tableau de bord élève.</p></div>'
            + '<div class="prf-right" style="display:flex; gap:8px; flex-wrap:wrap;">'
            + '<select class="prf-select" id="prfMsgFilterCls" style="width:auto; min-width:190px;">'
            + '<option value="0">Toutes mes classes</option>'
            + allClasses.map(function (c) {
                return '<option value="' + Number(c.id) + '"' + (Number(c.id) === state.filterClasseId ? ' selected' : '') + '>' + api.esc(c.nom) + '</option>';
            }).join('')
            + '</select>'
            + (activeClasses.length > 0
                ? '<button type="button" class="prf-btn prf-btn-cyan" id="prfMsgNewBtn">+ Nouveau message</button>'
                : '')
            + '</div></div>'

            + (activeClasses.length === 0
                ? '<div class="prf-note warn">Créez d\'abord une classe active dans l\'onglet <b>Mes classes</b> pour envoyer des annonces ou conseils.</div>'
                : renderCompose(activeClasses))

            + (state.error ? '<div class="prf-note warn">⚠️ ' + api.esc(state.error) + '</div>' : '')
            + (state.loading && !state.messages.length
                ? '<div class="prf-note">Chargement des messages…</div>'
                : (state.messages.length === 0
                    ? '<div class="prf-card"><div class="prf-note">Aucun message envoyé sur ce filtre.</div></div>'
                    : '<div style="display:flex; flex-direction:column; gap:10px;">'
                      + state.messages.map(function (m) {
                          const cat = CAT_META[m.categorie] || CAT_META.annonce;
                          const readTxt = m.joueurId
                              ? (m.readCount > 0 ? '👁 Lu par l\'élève' : '⏳ Non lu')
                              : ('👁 Lu par ' + Number(m.readCount || 0) + ' / ' + Number(m.targetCount || 0) + ' élève' + ((m.targetCount || 0) > 1 ? 's' : ''));
                          return '<article class="prf-card" style="padding:14px 16px;">'
                              + '<div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap; margin-bottom:6px;">'
                              + '<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">'
                              + (m.epingle ? '<span title="Épinglé">📌</span>' : '')
                              + '<span class="prf-cat-badge ' + cat.cls + '">' + api.esc(cat.label) + '</span>'
                              + '<strong style="font-size:1.05rem; color:#fff;">' + api.esc(m.titre) + '</strong>'
                              + '</div>'
                              + '<div style="display:flex; align-items:center; gap:6px;">'
                              + '<span class="prf-pill ' + (m.readCount > 0 ? 'ok' : 'attention') + '">' + api.esc(readTxt) + '</span>'
                              + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-msg-pin="' + Number(m.id) + '" title="Épingler / Désépingler">' + (m.epingle ? '📌 Désépingler' : '📌 Épingler') + '</button>'
                              + '<button type="button" class="prf-btn prf-btn-danger prf-btn-sm" data-msg-del="' + Number(m.id) + '" title="Supprimer">🗑</button>'
                              + '</div></div>'
                              + '<div class="prf-hint" style="margin-bottom:8px;">'
                              + '🏫 <b>' + api.esc(m.classeNom) + '</b> · '
                              + (m.joueurId ? ('👤 Pour <b>' + api.esc(m.eleveNom || ('Élève #' + m.joueurId)) + '</b>') : 'Toute la classe')
                              + ' · 📅 ' + api.esc(api.fmtDate(m.createdAt, true))
                              + '</div>'
                              + '<div style="white-space:pre-wrap; font-size:0.96rem; line-height:1.45;">' + api.esc(m.contenu) + '</div>'
                              + '</article>';
                      }).join('')
                      + '</div>'));
    }

    function bind() {
        const filterSel = document.getElementById('prfMsgFilterCls');
        if (filterSel) {
            filterSel.addEventListener('change', function () {
                state.filterClasseId = Number(filterSel.value) || 0;
                load();
            });
        }
        const newBtn = document.getElementById('prfMsgNewBtn');
        if (newBtn) {
            newBtn.addEventListener('click', function () {
                openCompose(null);
            });
        }
        ['prfMsgCancelBtn', 'prfMsgCancelBtn2'].forEach(function (id) {
            const b = document.getElementById(id);
            if (b) {
                b.addEventListener('click', function () {
                    state.composeOpen = false;
                    if (window.PROF) window.PROF.rerender();
                });
            }
        });

        const clsSel = document.getElementById('prfMsgClasse');
        if (clsSel) {
            clsSel.addEventListener('change', async function () {
                state.formClasseId = Number(clsSel.value) || 0;
                state.formJoueurId = 0;
                await ensureClassMembers(state.formClasseId);
                if (window.PROF) window.PROF.rerender();
            });
        }
        const jSel = document.getElementById('prfMsgJoueur');
        if (jSel) {
            jSel.addEventListener('change', function () {
                const jid = Number(jSel.value) || 0;
                state.formJoueurId = jid;
                const catSel = document.getElementById('prfMsgCat');
                if (catSel && jid > 0 && catSel.value === 'annonce') {
                    catSel.value = 'conseil';
                }
            });
        }

        const form = document.getElementById('prfMsgForm');
        if (form) {
            form.addEventListener('submit', async function (e) {
                e.preventDefault();
                const payload = {
                    action: 'send',
                    classeId: Number((document.getElementById('prfMsgClasse') || {}).value) || 0,
                    joueurId: Number((document.getElementById('prfMsgJoueur') || {}).value) || 0,
                    categorie: (document.getElementById('prfMsgCat') || {}).value || 'annonce',
                    titre: String((document.getElementById('prfMsgTitre') || {}).value || '').trim(),
                    contenu: String((document.getElementById('prfMsgContenu') || {}).value || '').trim(),
                    epingle: Boolean((document.getElementById('prfMsgPin') || {}).checked),
                };
                try {
                    await api.post('teacher-messages.php', payload);
                    api.toast('Message envoyé ✔', 'ok');
                    state.composeOpen = false;
                    await load();
                    if (window.PROF) await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Envoi impossible.', 'err');
                }
            });
        }

        const root = document.getElementById('prfContent');
        if (!root) return;

        root.querySelectorAll('[data-msg-pin]').forEach(function (b) {
            b.addEventListener('click', async function () {
                const id = Number(b.getAttribute('data-msg-pin'));
                try {
                    await api.post('teacher-messages.php', { action: 'toggle_pin', messageId: id });
                    await load();
                } catch (err) {
                    api.toast((err && err.message) || 'Action impossible.', 'err');
                }
            });
        });
        root.querySelectorAll('[data-msg-del]').forEach(function (b) {
            b.addEventListener('click', async function () {
                const id = Number(b.getAttribute('data-msg-del'));
                if (!confirm('Supprimer ce message pour les destinataires ?')) return;
                try {
                    await api.post('teacher-messages.php', { action: 'delete', messageId: id });
                    api.toast('Message supprimé ✔', 'ok');
                    await load();
                    if (window.PROF) await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Suppression impossible.', 'err');
                }
            });
        });
    }

    window.EduProfMessagesView = {
        render: render,
        bind: bind,
        load: load,
        openCompose: openCompose,
    };
})();
