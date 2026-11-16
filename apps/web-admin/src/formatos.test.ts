import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diaDoInstante, numeroPtBr } from './formatos.js';

test('número em pt-BR, uma casa: milhar com ponto e decimal com vírgula', () => {
  assert.equal(numeroPtBr(1284.6), '1.284,6');
  assert.equal(numeroPtBr(52.6), '52,6');
  assert.equal(numeroPtBr(3), '3');
  assert.equal(numeroPtBr(3.46), '3,5');
  // Campo faltando num doc antigo não vira "NaN" nem "undefined" na tela.
  assert.equal(numeroPtBr(undefined), '—');
  assert.equal(numeroPtBr(Number.NaN), '—');
});

test('dia de um instante em UTC é o dia de Alagoas, não o de Greenwich', () => {
  // 00:40 UTC do dia 29 = 21:40 do dia 28 em Maceió. O corte `slice(0, 10)`
  // dava "29/10".
  assert.equal(diaDoInstante('2026-10-29T00:40:00.000Z'), '28/10');
  assert.equal(diaDoInstante('2026-10-29T03:00:00.000Z'), '29/10');
  assert.equal(diaDoInstante('2026-10-29T00:40:00.000Z', true), '28/10/2026');
  // Já gravado com o fuso local: o mesmo dia.
  assert.equal(diaDoInstante('2026-10-28T21:40:00-03:00'), '28/10');
  assert.equal(diaDoInstante(''), '—');
  assert.equal(diaDoInstante('lixo'), '—');
  assert.equal(diaDoInstante(null), '—');
});
