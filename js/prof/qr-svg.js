/* =============================================================================
   JS/PROF/QR-SVG.JS — EDUQUEST v3.2.0
   Générateur local autonome de QR Code vectoriel SVG (ISO/IEC 18004, Mode Octet,
   Niveau ECC L, Versions 1 à 6 — jusqu'à 134 octets UTF-8).
   Zéro dépendance externe, zéro appel réseau (100 % conforme CSP 'self' & RGPD).
   ============================================================================= */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.EduQrSvg = factory();
    }
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';

    // Versions 1 à 6 en niveau de correction L : [totalDataCodewords, ecPerBlock, numBlocks, alignCenters]
    const VERSIONS = [
        null,
        { size: 21, data: 19,  ec: 7,  blocks: 1, align: [] },
        { size: 25, data: 34,  ec: 10, blocks: 1, align: [6, 18] },
        { size: 29, data: 55,  ec: 15, blocks: 1, align: [6, 22] },
        { size: 33, data: 80,  ec: 20, blocks: 1, align: [6, 26] },
        { size: 37, data: 108, ec: 26, blocks: 1, align: [6, 30] },
        { size: 41, data: 136, ec: 18, blocks: 2, align: [6, 34] },
    ];

    // Tables GF(256) polynôme primitif 0x11D
    const EXP = new Uint8Array(512);
    const LOG = new Uint8Array(256);
    (function initGf() {
        let x = 1;
        for (let i = 0; i < 255; i++) {
            EXP[i] = x;
            LOG[x] = i;
            x <<= 1;
            if (x & 0x100) x ^= 0x11d;
        }
        for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
    })();

    function gfMul(a, b) {
        return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
    }

    function rsGeneratorPoly(degree) {
        let poly = [1];
        for (let i = 0; i < degree; i++) {
            const next = new Array(poly.length + 1).fill(0);
            const root = EXP[i];
            for (let j = 0; j < poly.length; j++) {
                next[j] ^= poly[j];
                next[j + 1] ^= gfMul(poly[j], root);
            }
            poly = next;
        }
        return poly;
    }

    function rsRemainder(data, ecLen) {
        const gen = rsGeneratorPoly(ecLen);
        const rem = new Uint8Array(ecLen);
        for (let i = 0; i < data.length; i++) {
            const factor = data[i] ^ rem[0];
            for (let j = 0; j < ecLen - 1; j++) rem[j] = rem[j + 1];
            rem[ecLen - 1] = 0;
            for (let j = 0; j < ecLen; j++) {
                rem[j] ^= gfMul(gen[j + 1], factor);
            }
        }
        return rem;
    }

    function utf8Bytes(str) {
        if (typeof TextEncoder !== 'undefined') {
            return Array.from(new TextEncoder().encode(String(str)));
        }
        const out = [];
        const s = unescape(encodeURIComponent(String(str)));
        for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
        return out;
    }

    function pickVersion(byteLen) {
        for (let v = 1; v < VERSIONS.length; v++) {
            // 4 bits mode + 8 bits longueur + 8*byteLen <= data*8
            if (byteLen + 2 <= VERSIONS[v].data) return v;
        }
        return 0;
    }

    function buildCodewords(bytes, spec) {
        const bits = [];
        const pushBits = function (val, len) {
            for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
        };
        pushBits(0b0100, 4);        // Mode Octet
        pushBits(bytes.length, 8);  // Longueur sur 8 bits (Versions 1–9)
        for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

        const maxBits = spec.data * 8;
        const term = Math.min(4, maxBits - bits.length);
        pushBits(0, term);
        while (bits.length % 8 !== 0) bits.push(0);

        const dataCw = [];
        for (let i = 0; i < bits.length; i += 8) {
            let b = 0;
            for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
            dataCw.push(b);
        }
        const pads = [0xec, 0x11];
        let pIdx = 0;
        while (dataCw.length < spec.data) {
            dataCw.push(pads[pIdx % 2]);
            pIdx++;
        }

        if (spec.blocks === 1) {
            const ec = rsRemainder(dataCw, spec.ec);
            return dataCw.concat(Array.from(ec));
        }

        // Entrelacement multi-blocs (Version 6 : 2 blocs égaux)
        const perBlock = spec.data / spec.blocks;
        const dataBlocks = [];
        const ecBlocks = [];
        for (let b = 0; b < spec.blocks; b++) {
            const slice = dataCw.slice(b * perBlock, (b + 1) * perBlock);
            dataBlocks.push(slice);
            ecBlocks.push(Array.from(rsRemainder(slice, spec.ec)));
        }
        const out = [];
        for (let i = 0; i < perBlock; i++) {
            for (let b = 0; b < spec.blocks; b++) out.push(dataBlocks[b][i]);
        }
        for (let i = 0; i < spec.ec; i++) {
            for (let b = 0; b < spec.blocks; b++) out.push(ecBlocks[b][i]);
        }
        return out;
    }

    function formatBitsL(mask) {
        // ECC Level L = 01
        const data = (0b01 << 3) | (mask & 7);
        let rem = data << 10;
        for (let i = 14; i >= 10; i--) {
            if ((rem >>> i) & 1) rem ^= (0x537 << (i - 10));
        }
        return ((data << 10) | rem) ^ 0x5412;
    }

    function makeBaseMatrix(spec) {
        const n = spec.size;
        const modules = Array.from({ length: n }, function () { return new Uint8Array(n); });
        const isFunc = Array.from({ length: n }, function () { return new Uint8Array(n); });

        function setFunc(r, c, dark) {
            if (r < 0 || c < 0 || r >= n || c >= n) return;
            modules[r][c] = dark ? 1 : 0;
            isFunc[r][c] = 1;
        }

        function drawFinder(top, left) {
            for (let dr = -1; dr <= 7; dr++) {
                for (let dc = -1; dc <= 7; dc++) {
                    const r = top + dr;
                    const c = left + dc;
                    if (r < 0 || c < 0 || r >= n || c >= n) continue;
                    const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
                    const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
                    const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
                    setFunc(r, c, inOuter && (onBorder || inCore));
                }
            }
        }

        drawFinder(0, 0);
        drawFinder(0, n - 7);
        drawFinder(n - 7, 0);

        for (let i = 8; i < n - 8; i++) {
            setFunc(6, i, i % 2 === 0);
            setFunc(i, 6, i % 2 === 0);
        }

        // Motifs d'alignement
        const al = spec.align;
        for (let i = 0; i < al.length; i++) {
            for (let j = 0; j < al.length; j++) {
                if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) {
                    continue;
                }
                const cr = al[i];
                const cc = al[j];
                for (let dr = -2; dr <= 2; dr++) {
                    for (let dc = -2; dc <= 2; dc++) {
                        setFunc(cr + dr, cc + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
                    }
                }
            }
        }

        // Module sombre fixe + réserve des zones de format
        setFunc(n - 8, 8, true);
        for (let i = 0; i <= 8; i++) {
            if (i !== 6) {
                if (!isFunc[8][i]) setFunc(8, i, false);
                if (!isFunc[i][8]) setFunc(i, 8, false);
            }
        }
        for (let i = 0; i < 8; i++) {
            if (!isFunc[8][n - 1 - i]) setFunc(8, n - 1 - i, false);
            if (!isFunc[n - 1 - i][8]) setFunc(n - 1 - i, 8, false);
        }

        return { modules: modules, isFunc: isFunc };
    }

    function writeFormatBits(modules, n, mask) {
        const bits = formatBitsL(mask);
        for (let i = 0; i <= 5; i++) modules[i][8] = (bits >>> i) & 1;
        modules[7][8] = (bits >>> 6) & 1;
        modules[8][8] = (bits >>> 7) & 1;
        modules[8][7] = (bits >>> 8) & 1;
        for (let i = 9; i < 15; i++) modules[8][14 - i] = (bits >>> i) & 1;

        for (let i = 0; i < 8; i++) modules[8][n - 1 - i] = (bits >>> i) & 1;
        for (let i = 8; i < 15; i++) modules[n - 15 + i][8] = (bits >>> i) & 1;
        modules[n - 8][8] = 1;
    }

    function maskBit(mask, r, c) {
        switch (mask) {
            case 0: return (r + c) % 2 === 0;
            case 1: return r % 2 === 0;
            case 2: return c % 3 === 0;
            case 3: return (r + c) % 3 === 0;
            case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
            case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
            case 6: return (((r * c) % 2 + (r * c) % 3) % 2) === 0;
            default: return (((r + c) % 2 + (r * c) % 3) % 2) === 0;
        }
    }

    function buildMatrix(text) {
        const bytes = utf8Bytes(text);
        if (!bytes.length) return null;
        const ver = pickVersion(bytes.length);
        if (!ver) return null;
        const spec = VERSIONS[ver];
        const n = spec.size;
        const codewords = buildCodewords(bytes, spec);
        const base = makeBaseMatrix(spec);

        // Placement zigzag des bits de données
        let bitIdx = 0;
        const totalBits = codewords.length * 8;
        let upward = true;
        for (let right = n - 1; right >= 1; right -= 2) {
            if (right === 6) right = 5;
            for (let vert = 0; vert < n; vert++) {
                const r = upward ? (n - 1 - vert) : vert;
                for (let j = 0; j < 2; j++) {
                    const c = right - j;
                    if (base.isFunc[r][c]) continue;
                    let dark = 0;
                    if (bitIdx < totalBits) {
                        dark = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
                        bitIdx++;
                    }
                    base.modules[r][c] = dark;
                }
            }
            upward = !upward;
        }

        // Sélection du masque minimisant les pénalités de lignes adjacentes
        let bestMask = 0;
        let bestPenalty = Infinity;
        let bestGrid = null;

        for (let m = 0; m < 8; m++) {
            const grid = base.modules.map(function (row, r) {
                const copy = new Uint8Array(n);
                for (let c = 0; c < n; c++) {
                    let val = row[c];
                    if (!base.isFunc[r][c] && maskBit(m, r, c)) val ^= 1;
                    copy[c] = val;
                }
                return copy;
            });
            writeFormatBits(grid, n, m);

            let pen = 0;
            for (let r = 0; r < n; r++) {
                let run = 1;
                for (let c = 1; c < n; c++) {
                    if (grid[r][c] === grid[r][c - 1]) {
                        run++;
                        if (run === 5) pen += 3;
                        else if (run > 5) pen += 1;
                    } else run = 1;
                }
            }
            for (let c = 0; c < n; c++) {
                let run = 1;
                for (let r = 1; r < n; r++) {
                    if (grid[r][c] === grid[r - 1][c]) {
                        run++;
                        if (run === 5) pen += 3;
                        else if (run > 5) pen += 1;
                    } else run = 1;
                }
            }
            if (pen < bestPenalty) {
                bestPenalty = pen;
                bestMask = m;
                bestGrid = grid;
            }
        }

        return { size: n, mask: bestMask, modules: bestGrid };
    }

    function toSvg(text, margin) {
        const qr = buildMatrix(text);
        if (!qr) return '';
        const pad = typeof margin === 'number' ? margin : 2;
        const dim = qr.size + pad * 2;
        let path = '';
        for (let r = 0; r < qr.size; r++) {
            for (let c = 0; c < qr.size; c++) {
                if (qr.modules[r][c]) {
                    path += 'M' + (c + pad) + ',' + (r + pad) + 'h1v1h-1z';
                }
            }
        }
        return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim + '" shape-rendering="crispEdges" role="img" aria-label="QR Code d\'invitation classe">'
            + '<rect width="' + dim + '" height="' + dim + '" fill="#ffffff"/>'
            + '<path d="' + path + '" fill="#0b122b"/>'
            + '</svg>';
    }

    return {
        buildMatrix: buildMatrix,
        toSvg: toSvg,
    };
});
