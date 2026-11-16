import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nomeComDocumento } from './documento-no-nome.js';

test('CPF, CNPJ ou e-mail no lugar do nome são reconhecidos', () => {
  assert.equal(nomeComDocumento('123.456.789-09'), true);
  assert.equal(nomeComDocumento('12345678909'), true);
  assert.equal(nomeComDocumento('12.345.678/0001-90'), true);
  assert.equal(nomeComDocumento('fulana@exemplo.com'), true);
});

test('o CPF da própria pessoa, mesmo sem os zeros à esquerda, também', () => {
  // A célula numérica do xlsx perde o zero à esquerda: 01234567890 vira 1234567890.
  assert.equal(nomeComDocumento('1234567890', '01234567890'), true);
});

test('nome de verdade não é documento — nem com número curto no fim', () => {
  assert.equal(nomeComDocumento('MARIA JOSÉ DA SILVA'), false);
  assert.equal(nomeComDocumento('ANTONIA PEREIRA 98.765'), false);
  assert.equal(nomeComDocumento('JOANA 2'), false);
});
