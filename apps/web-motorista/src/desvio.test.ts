import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foraDoTracado } from './desvio.js';

const base = { desvioM: 80, precisaoM: 10, desvioMinimoM: 50, precisaoMaximaM: 50 };

test('rua paralela (80 m) com GPS bom é desvio', () => {
  assert.equal(foraDoTracado(base), true);
});

test('a imprecisão da leitura entra no limiar', () => {
  assert.equal(foraDoTracado({ ...base, desvioM: 60, precisaoM: 40 }), false);
  assert.equal(foraDoTracado({ ...base, desvioM: 70, precisaoM: 40 }), true);
  assert.equal(foraDoTracado({ ...base, desvioM: 40 }), false);
});

test('sem medida ou com leitura de rede, nada', () => {
  assert.equal(foraDoTracado({ ...base, desvioM: null }), false);
  assert.equal(foraDoTracado({ ...base, precisaoM: null }), false);
  assert.equal(foraDoTracado({ ...base, desvioM: 900, precisaoM: 800 }), false);
});
