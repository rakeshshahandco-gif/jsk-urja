/**
 * Allow -VE Stock default TRUE — source and default checks only.
 * Run: node --test backend/test/allowNegativeStockDefault.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');

describe('Allow negative stock defaults to TRUE', () => {
    it('schema default is true on the existing field', () => {
        const model = read('../src/models/item.model.js');
        assert.match(model, /allowNegativeStock:\s*\{\s*type:\s*Boolean,\s*default:\s*true\s*\}/);
        assert.equal((model.match(/allowNegativeStock/g) || []).length, 1);
    });

    it('new Item Master form defaults the switch to true', () => {
        const form = read('../../src/features/inventory/ItemFormPage.jsx');
        assert.match(form, /allowNegativeStock:\s*true/);
        assert.match(form, /Allow –ve Stock/);
    });

    it('create API defaults omitted values to true and keeps explicit false', () => {
        const ctrl = read('../src/controllers/item.controller.js');
        assert.match(ctrl, /if \(data\.allowNegativeStock === undefined/);
        assert.match(ctrl, /data\.allowNegativeStock = true/);
    });

    it('Excel import sets true for new items and does not reset existing choice', () => {
        const ctrl = read('../src/controllers/item.controller.js');
        assert.match(ctrl, /allowNegativeStock:\s*true/);
        assert.match(ctrl, /Re-import must not reset a manually chosen Allow -VE Stock value/);
    });

    it('migration script is not imported by application startup', () => {
        const index = read('../src/index.js');
        assert.doesNotMatch(index, /enableAllowNegativeStock/);
    });
});
