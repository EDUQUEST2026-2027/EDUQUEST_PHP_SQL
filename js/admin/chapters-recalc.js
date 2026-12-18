/* =============================================================================
   JS/ADMIN/CHAPTERS-RECALC.JS — EDUQUEST v3.4.0
   Carte « Recalculer les chapitres » de l'onglet Banque SQL :
   - lit la banque `questions_bank` par lots (api/questions.php → recalc_chapters_source) ;
   - reclasse chaque question avec le moteur du jeu (`QuestionBank.classifyChapter`),
     sans faire confiance aux anciens chapitres « Libellé · n/m » hérités de l'import JS ;
   - affiche un aperçu avant/après, puis applique sur demande de l'admin.
     Le serveur écrit d'abord les anciens chapitres dans storage/backups/chapitres-*.json
     (restauration possible depuis cette même carte).
   Règles :
   - questions importées depuis la banque JS (`source = import_js`) : recalcul complet ;
   - autres sources (manuelles, n8n, IA, fichiers) : le chapitre choisi par un humain est
     conservé, seul le suffixe « · n/m » est retiré ou un chapitre vide est complété.
   ============================================================================= */

(function () {
    'use strict';

    const MAX_PREVIEW_ROWS = 200;

    const state = {
        busy: '',
        progress: '',
        matiere: '',
        changes: null, // null | Array<{ id, matiere, level, q, before, after }>
        scanned: 0,
        unchanged: 0,
        mixte: 0,
        lastBackup: '',
        backups: [],
    };

    function api() {
        return window.EduAdminApi;
    }

    function rerender() {
        const host = document.getElementById('admChapRecalcRoot');
        if (host) host.outerHTML = renderCard();
        bind();
    }

    /** Calcule le nouveau chapitre d'une ligne SQL, ou null si rien ne change. */
    function proposeChapter(row) {
        const QB = window.QuestionBank;
        const before = String(row.chapitre || '');
        const stripped = QB.stripChapterNumbering(before);
        const full = row.source === 'import_js' || !row.source;
        if (!full && stripped !== '') {
            return stripped !== before ? stripped : null;
        }
        const found = QB.classifyChapter(row.matiere, row.level, { q: row.q, exp: row.exp, opts: row.opts }, { ignoreChapter: true });
        const after = found ? found.label : QB.REVISION_MIXTE.label;
        return after !== before ? after : null;
    }

    async function analyse() {
        const a = api();
        if (typeof window.QuestionBank === 'undefined' && typeof window.ensureFallbackQuestionBank === 'function') {
            state.progress = 'Chargement du moteur de classement…';
            rerender();
            await window.ensureFallbackQuestionBank();
        }
        if (!window.QuestionBank || typeof window.QuestionBank.classifyChapter !== 'function') {
            a.toast('Moteur de classement indisponible (js/question-bank.js).', 'err');
            return;
        }
        state.busy = 'analyse';
        state.changes = [];
        state.scanned = 0;
        state.unchanged = 0;
        state.mixte = 0;
        rerender();
        try {
            for (const source of ['import_js', 'manual', 'n8n', 'ai', 'import_file']) {
                let afterId = 0;
                for (let guard = 0; guard < 200; guard++) {
                    const res = await a.post('questions.php', {
                        action: 'recalc_chapters_source', source, matiere: state.matiere, afterId, limit: 1000,
                    });
                    for (const row of res.items || []) {
                        row.source = source;
                        state.scanned++;
                        const after = proposeChapter(row);
                        if (after === null) {
                            state.unchanged++;
                            continue;
                        }
                        if (after === window.QuestionBank.REVISION_MIXTE.label) state.mixte++;
                        state.changes.push({ id: row.id, matiere: row.matiere, level: row.level, q: row.q, before: row.chapitre, after });
                    }
                    state.progress = `${state.scanned} question(s) analysée(s)…`;
                    rerender();
                    if (res.done || !res.items || res.items.length === 0) break;
                    afterId = res.lastId;
                }
            }
        } catch (err) {
            a.toast((err && err.message) || 'Analyse interrompue.', 'err');
        } finally {
            state.busy = '';
            state.progress = '';
            rerender();
        }
    }

    async function apply() {
        const a = api();
        const list = state.changes || [];
        if (!list.length) return;
        if (!confirm(`Appliquer ${list.length} changement(s) de chapitre ?\nLes anciens chapitres sont sauvegardés sur le serveur avant toute modification (annulation possible).`)) return;
        state.busy = 'apply';
        let updated = 0;
        const backups = [];
        try {
            for (let i = 0; i < list.length; i += 1000) {
                const batch = list.slice(i, i + 1000).map(c => ({ id: c.id, chapitre: c.after }));
                const res = await a.post('questions.php', { action: 'recalc_chapters_apply', changes: batch });
                updated += Number(res.updated) || 0;
                if (res.backup) backups.push(res.backup);
                state.progress = `${Math.min(i + 1000, list.length)} / ${list.length} appliqué(s)…`;
                rerender();
            }
            state.lastBackup = backups.join(', ');
            state.changes = null;
            a.toast(`${updated} chapitre(s) mis à jour ✔`, 'ok');
            await loadBackups();
        } catch (err) {
            a.toast((err && err.message) || 'Application interrompue (les lots déjà appliqués sont sauvegardés).', 'err');
        } finally {
            state.busy = '';
            state.progress = '';
            rerender();
        }
    }

    async function loadBackups() {
        try {
            const res = await api().post('questions.php', { action: 'recalc_chapters_backups' });
            state.backups = Array.isArray(res.backups) ? res.backups : [];
        } catch { /* liste facultative */ }
    }

    async function restore(name) {
        const a = api();
        if (!name || !confirm(`Restaurer les chapitres sauvegardés dans « ${name} » ?`)) return;
        state.busy = 'restore';
        rerender();
        try {
            const res = await a.post('questions.php', { action: 'recalc_chapters_restore', backup: name });
            a.toast(`${Number(res.restored) || 0} chapitre(s) restauré(s) ✔`, 'ok');
        } catch (err) {
            a.toast((err && err.message) || 'Restauration impossible.', 'err');
        } finally {
            state.busy = '';
            rerender();
        }
    }

    function renderCard() {
        const a = api();
        const esc = a.esc;
        const subjects = (typeof AdminStore !== 'undefined' && typeof AdminStore.getDefaultSubjects === 'function')
            ? AdminStore.listEditable(AdminStore.getDefaultSubjects())
            : [];
        const changes = state.changes;
        const preview = Array.isArray(changes) ? changes.slice(0, MAX_PREVIEW_ROWS) : [];
        return `
        <div class="adm-card" id="admChapRecalcRoot">
            <h2>🧭 Recalculer les chapitres</h2>
            <p class="adm-note">
                Reclasse les questions SQL dans les chapitres officiels avec le moteur du jeu.
                Les questions importées depuis la banque JS sont entièrement recalculées ; pour les autres,
                le chapitre choisi à la main est gardé (seul le suffixe « · n/m » est retiré).
                Une question qu'aucun chapitre ne reconnaît va dans « Révision mixte » au lieu d'un chapitre au hasard.
                Les anciens chapitres sont sauvegardés sur le serveur avant chaque application.
            </p>
            <div class="adm-toolbar" style="flex-wrap:wrap; gap:8px;">
                <select class="adm-select" id="admChapRecalcMatiere" ${state.busy ? 'disabled' : ''}>
                    <option value="">Toutes les matières</option>
                    ${subjects.map(s => `<option value="${esc(s.id)}" ${s.id === state.matiere ? 'selected' : ''}>${esc(s.name || s.id)}</option>`).join('')}
                </select>
                <button type="button" class="adm-btn" data-chap-act="analyse" ${state.busy ? 'disabled' : ''}>🔍 ${state.busy === 'analyse' ? 'Analyse…' : 'Analyser (aperçu)'}</button>
                ${Array.isArray(changes) && changes.length ? `<button type="button" class="adm-btn adm-btn-ok" data-chap-act="apply" ${state.busy ? 'disabled' : ''}>✔ Appliquer ${esc(changes.length)} changement(s)</button>` : ''}
                <button type="button" class="adm-btn adm-btn-ghost" data-chap-act="backups" ${state.busy ? 'disabled' : ''}>🗂 Sauvegardes</button>
            </div>
            ${state.progress ? `<div class="adm-note" style="margin-top:10px;">⏳ ${esc(state.progress)}</div>` : ''}
            ${state.lastBackup ? `<div class="adm-note ok" style="margin-top:10px;">Anciens chapitres sauvegardés : ${esc(state.lastBackup)}</div>` : ''}
            ${Array.isArray(changes) ? `
                <div class="adm-note ${changes.length ? '' : 'ok'}" style="margin-top:10px;">
                    ${esc(state.scanned)} question(s) analysée(s) · ${esc(state.unchanged)} inchangée(s) ·
                    <b>${esc(changes.length)} à modifier</b> (dont ${esc(state.mixte)} vers « Révision mixte »).
                </div>
                ${preview.length ? `
                <div class="adm-table-wrap" style="max-height:420px; overflow:auto; margin-top:10px;">
                    <table class="adm-table">
                        <thead><tr><th>#</th><th>Matière · classe</th><th>Énoncé</th><th>Avant</th><th>Après</th></tr></thead>
                        <tbody>
                            ${preview.map(c => `<tr>
                                <td>${esc(c.id)}</td>
                                <td>${esc(c.matiere)} · ${esc(c.level)}</td>
                                <td>${esc(String(c.q || '').slice(0, 110))}</td>
                                <td>${esc(c.before || '—')}</td>
                                <td><b>${esc(c.after)}</b></td>
                            </tr>`).join('')}
                        </tbody>
                    </table>
                </div>
                ${changes.length > preview.length ? `<p class="adm-note">… et ${esc(changes.length - preview.length)} autre(s).</p>` : ''}` : ''}` : ''}
            ${state.backups.length ? `
                <div style="margin-top:10px;">
                    <b>Sauvegardes de chapitres</b>
                    <ul>${state.backups.map(b => `<li>${esc(b.name)} (${esc(new Date(b.date).toLocaleString('fr-FR'))})
                        <button type="button" class="adm-btn adm-btn-ghost" data-chap-restore="${esc(b.name)}" ${state.busy ? 'disabled' : ''}>↩ Restaurer</button></li>`).join('')}</ul>
                </div>` : ''}
        </div>`;
    }

    function bind() {
        const root = document.getElementById('admChapRecalcRoot');
        if (!root || root.dataset.bound === '1') return;
        root.dataset.bound = '1';
        root.addEventListener('change', (e) => {
            if (e.target && e.target.id === 'admChapRecalcMatiere') {
                state.matiere = e.target.value || '';
                state.changes = null;
            }
        });
        root.addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn || btn.disabled) return;
            const act = btn.getAttribute('data-chap-act');
            if (act === 'analyse') analyse();
            else if (act === 'apply') apply();
            else if (act === 'backups') loadBackups().then(rerender);
            const r = btn.getAttribute('data-chap-restore');
            if (r) restore(r);
        });
    }

    window.EduAdminChaptersRecalc = { renderCard, bind, proposeChapter };
})();
