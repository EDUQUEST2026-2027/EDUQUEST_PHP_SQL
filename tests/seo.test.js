/* Référencement : balises communes, pages indexables, sitemap et données structurées. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('Les pages publiques passent par eq_seo_head() et ont un seul <h1>', () => {
    for (const page of ['index.php', 'credits.php', 'legal.php']) {
        const src = read(page);
        assert.match(src, /eq_seo_head\(/, page);
        assert.doesNotMatch(src, /<title>|<meta name="(description|robots)"/, `${page} : balise en double`);
        assert.equal((src.match(/<h1\b/g) || []).length, 1, page);
    }
});

test('Les pages personnelles sont en noindex et absentes du sitemap', () => {
    const sitemap = read('sitemap.php');
    for (const page of ['dashboard.php', 'map.php']) {
        assert.match(read(page), new RegExp(`eq_seo_head\\(.*'${page.replace('.', '\\.')}', false\\)`), page);
        assert.ok(!sitemap.includes(`'${page}'`), page);
    }
    assert.match(sitemap, /const EQ_STATELESS_ENDPOINT = true;/);
});

test('Les données structurées sont un bloc non exécuté et échappé', () => {
    const seo = read('includes/seo.php');
    const tags = (seo.match(/<script\b[^>]*>/g) || []);
    assert.deepEqual(tags, ['<script type="application/ld+json">']);
    assert.match(seo, /JSON_HEX_TAG/);
});

test('matieres.php ne lit jamais les réponses et renvoie 404 pour une matière inconnue', () => {
    const src = read('matieres.php');
    assert.doesNotMatch(src, /bonne_reponse|reponses_acceptees|enonce/);
    assert.match(src, /http_response_code\(404\)/);
    assert.doesNotMatch(src, /<script\b/);
});

test('Les icônes du manifeste existent et robots.txt laisse les polices accessibles', () => {
    for (const icon of JSON.parse(read('manifest.webmanifest')).icons) {
        assert.ok(fs.existsSync(path.join(__dirname, '..', icon.src)), icon.src);
    }
    assert.doesNotMatch(read('robots.txt'), /Disallow: \/fonts\//);
});
