/* =============================================================================
   JS/ADMIN/EVENTS-PANEL.JS — EDUQUEST v3.1.0
   Onglet « Événements planifiés » (Admin) :
   - Planification d'événements datés (XP ×1.5–×3, Pièces ×1.5–×3)
   - Ciblage optionnel par matière ou filières
   - Activation automatique sur la plage [date_debut, date_fin] + bandeau joueur
   ============================================================================= */

(function () {
    'use strict';

    const state = { loaded: false, loading: false, error: '', items: [] };

    function getApi() { return window.EduAdminApi; }

    function statusBadge(ev) {
        if (!ev.actif) return '<span class="adm-badge">⏸ Inactif</span>';
        const now = Date.now();
        const start = new Date(String(ev.dateDebut || '').replace(' ', 'T')).getTime();
        const end = new Date(String(ev.dateFin || '').replace(' ', 'T')).getTime();
        if (now >= start && now <= end) {
            return '<span class="adm-badge" style="background:rgba(46,204,113,0.2); color:#7ef0a8; border:1px solid rgba(46,204,113,0.45);">🟢 En cours</span>';
        }
        if (now < start) return '<span class="adm-badge" style="color:#9be7ff;">⏳ Programmé</span>';
        return '<span class="adm-badge">✓ Terminé</span>';
    }

    function render() {
        const root = document.getElementById('admEventsRoot');
        if (!root) return;
        const api = getApi();
        if (!api.isSqlMode()) {
            root.innerHTML = `<div class="adm-card">
                <h2 style="margin-top:0;">🎉 Événements temporaires planifiés</h2>
                <div class="adm-note warn">La planification d'événements nécessite le mode <b>🟢 SQL Prioritaire</b>.</div>
            </div>`;
            return;
        }
        const subs = (typeof AdminStore !== 'undefined' && AdminStore.listEditable && AdminStore.getDefaultSubjects)
            ? AdminStore.listEditable(AdminStore.getDefaultSubjects())
            : [];
        const nowIso = new Date().toISOString().slice(0, 16);
        const weekIso = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 16);

        root.innerHTML = `
            <div class="adm-card">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">🎉 Événements temporaires planifiés (${state.items.length})</h2>
                    <button type="button" class="adm-btn adm-btn-ghost adm-right" data-ev-act="refresh" ${state.loading ? 'disabled' : ''}>↻ Actualiser</button>
                </div>
                <p class="adm-hint">
                    Programmez des bonus automatiques (ex. <i>Semaine révisions Bac : XP ×2</i>). Le bandeau et les multiplicateurs s'activent et s'arrêtent automatiquement aux dates choisies (vérifiés côté serveur).
                </p>
                ${state.error ? `<div class="adm-note warn" style="margin-top:8px;">⚠️ ${api.esc(state.error)}</div>` : ''}

                <div class="adm-grid-2" style="margin-top:12px;">
                    <div class="adm-field"><label>Titre de l'événement</label><input class="adm-input" id="admEvTitre" placeholder="ex. Semaine des Maths — XP ×2"></div>
                    <div class="adm-field"><label>Description courte</label><input class="adm-input" id="admEvDesc" placeholder="Bonus spécial révisions sur tous les quiz !"></div>
                </div>
                <div class="adm-grid-3" style="margin-top:8px;">
                    <div class="adm-field"><label>Début</label><input class="adm-input" id="admEvDebut" type="datetime-local" value="${nowIso}"></div>
                    <div class="adm-field"><label>Fin</label><input class="adm-input" id="admEvFin" type="datetime-local" value="${weekIso}"></div>
                    <div class="adm-field"><label>Matière ciblée (optionnel)</label>
                        <select class="adm-select" id="admEvMat">
                            <option value="">Toutes les matières</option>
                            ${subs.map(s => `<option value="${api.esc(s.id)}">${api.esc(s.name)}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div class="adm-grid-3" style="margin-top:8px;">
                    <div class="adm-field"><label>Multiplicateur XP (1.0 à 3.0)</label><input class="adm-input" id="admEvXp" type="number" min="1" max="3" step="0.25" value="2"></div>
                    <div class="adm-field"><label>Multiplicateur Pièces (1.0 à 3.0)</label><input class="adm-input" id="admEvCoins" type="number" min="1" max="3" step="0.25" value="1.5"></div>
                    <div class="adm-field" style="display:flex; align-items:flex-end;">
                        <button type="button" class="adm-btn adm-btn-ok" style="width:100%;" data-ev-act="create">+ Planifier l'événement</button>
                    </div>
                </div>
            </div>

            <div class="adm-card" style="margin-top:16px;">
                <h3 style="margin-top:0;">Calendrier des événements</h3>
                ${state.items.length === 0
                    ? '<div class="adm-note">Aucun événement planifié pour le moment.</div>'
                    : `<div class="adm-table-wrap"><table class="adm-table">
                        <thead><tr><th>Événement</th><th>Période</th><th>Bonus</th><th>État</th><th>Actions</th></tr></thead>
                        <tbody>
                            ${state.items.map(ev => `<tr>
                                <td><b>${api.esc(ev.titre)}</b>${ev.description ? `<br><small class="adm-hint">${api.esc(ev.description)}</small>` : ''}${ev.matiereId ? `<br><span class="adm-badge">${api.esc(ev.matiereId)}</span>` : ''}</td>
                                <td><small>${api.esc(api.fmtDate(ev.dateDebut))}<br>→ ${api.esc(api.fmtDate(ev.dateFin))}</small></td>
                                <td><b>XP ×${api.esc(ev.xpMult)}</b><br><small>Pièces ×${api.esc(ev.coinsMult)}</small></td>
                                <td>${statusBadge(ev)}</td>
                                <td><button type="button" class="adm-ico-btn danger" data-ev-del="${api.esc(ev.id)}" title="Supprimer">🗑</button></td>
                            </tr>`).join('')}
                        </tbody>
                    </table></div>`}
            </div>
        `;

        root.querySelectorAll('[data-ev-act]').forEach(b => b.addEventListener('click', () => handleAction(b.getAttribute('data-ev-act'))));
        root.querySelectorAll('[data-ev-del]').forEach(b => b.addEventListener('click', () => deleteEvent(parseInt(b.getAttribute('data-ev-del'), 10))));
    }

    async function loadList() {
        const api = getApi();
        if (!api.isSqlMode()) { render(); return; }
        state.loading = true;
        state.error = '';
        render();
        try {
            const res = await api.post('catalog.php', { action: 'list_events' });
            state.items = Array.isArray(res.items) ? res.items : [];
            state.loaded = true;
        } catch (err) {
            state.error = (err && err.message) || 'Impossible de charger les événements.';
        } finally {
            state.loading = false;
            render();
        }
    }

    async function deleteEvent(id) {
        const api = getApi();
        if (!confirm('Supprimer cet événement planifié ?')) return;
        try {
            await api.post('catalog.php', { action: 'delete_event', id });
            api.toast('Événement supprimé ✔', 'ok');
            await loadList();
        } catch (err) {
            api.toast((err && err.message) || 'Suppression impossible.', 'err');
        }
    }

    async function handleAction(act) {
        const api = getApi();
        if (act === 'refresh') { await loadList(); return; }
        if (act === 'create') {
            const titre = String((document.getElementById('admEvTitre') || {}).value || '').trim();
            const description = String((document.getElementById('admEvDesc') || {}).value || '').trim();
            const dateDebut = (document.getElementById('admEvDebut') || {}).value || '';
            const dateFin = (document.getElementById('admEvFin') || {}).value || '';
            const matiereId = (document.getElementById('admEvMat') || {}).value || '';
            const xpMult = parseFloat((document.getElementById('admEvXp') || {}).value || '1') || 1;
            const coinsMult = parseFloat((document.getElementById('admEvCoins') || {}).value || '1') || 1;
            if (!titre || !dateDebut || !dateFin) {
                api.toast('Renseignez un titre et les dates de début et de fin.', 'err');
                return;
            }
            try {
                await api.post('catalog.php', {
                    action: 'save_event',
                    event: { titre, description, dateDebut, dateFin, matiereId, xpMult, coinsMult, actif: true },
                });
                api.toast('Événement planifié ✔', 'ok');
                await loadList();
            } catch (err) {
                api.toast((err && err.message) || 'Enregistrement impossible.', 'err');
            }
        }
    }

    window.EduAdminEventsPanel = {
        renderShell() {
            return '<div id="admEventsRoot"><div class="adm-card"><div class="adm-note">Chargement des événements…</div></div></div>';
        },
        mount(forceRefresh) {
            render();
            if (!state.loaded || forceRefresh) loadList();
        },
    };
})();
