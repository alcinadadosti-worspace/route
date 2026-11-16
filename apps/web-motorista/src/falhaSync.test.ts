import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  depoisDaReconciliacao,
  juntarFalha,
  pedeReconciliacao,
  textoDaFalha,
  type FalhaDeSincronizacao,
  type TipoDeFalha,
} from './falhaSync.js';

const TIPOS: TipoDeFalha[] = ['confirmacao', 'registro', 'chegada', 'recibo', 'aviso'];

test('texto de cada falha concorda em gênero — nada de "Uma recibo"', () => {
  for (const tipo of TIPOS) {
    const texto = textoDaFalha(tipo);
    assert.ok(texto.length > 20, tipo);
    assert.doesNotMatch(texto, /\bUma (recibo|aviso|chegada)\b/, tipo);
    assert.doesNotMatch(texto, /[{}]/, `${tipo}: placeholder não vaza`);
  }
});

test('só a confirmação promete conferência; o registro recusado diz que NÃO ficou guardado', () => {
  assert.equal(pedeReconciliacao('confirmacao'), true);
  for (const tipo of ['registro', 'chegada', 'recibo', 'aviso'] as const) {
    assert.equal(pedeReconciliacao(tipo), false, tipo);
    assert.doesNotMatch(textoDaFalha(tipo), /confere sozinho|devolvê-la/, tipo);
  }
  assert.match(textoDaFalha('registro'), /NÃO ficou guardado/);
});

test('conferência que não aplicou nada NÃO tira a confirmação da faixa', () => {
  const falhas: FalhaDeSincronizacao[] = [{ rotaId: 'r1', tipo: 'confirmacao' }];
  assert.deepEqual(depoisDaReconciliacao(falhas, 'r1', 0), falhas);
});

test('conferência que aplicou tira só a confirmação daquela rota', () => {
  const falhas: FalhaDeSincronizacao[] = [
    { rotaId: 'r1', tipo: 'confirmacao' },
    { rotaId: 'r1', tipo: 'registro' },
    { rotaId: 'r2', tipo: 'confirmacao' },
  ];
  assert.deepEqual(depoisDaReconciliacao(falhas, 'r1', 2), [
    { rotaId: 'r1', tipo: 'registro' },
    { rotaId: 'r2', tipo: 'confirmacao' },
  ]);
});

test('a mesma falha repetida aparece uma vez só', () => {
  const uma = juntarFalha([], { rotaId: 'r1', tipo: 'aviso' });
  assert.deepEqual(juntarFalha(uma, { rotaId: 'r1', tipo: 'aviso' }), uma);
  assert.equal(juntarFalha(uma, { rotaId: 'r1', tipo: 'recibo' }).length, 2);
});
