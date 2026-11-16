import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarOrdemDasLeituras } from './ordemDasLeituras.js';

test('a leitura certa vale mesmo com uma mais nova que falhou', () => {
  // Publicar dispara a 1 (lenta, certa); o Atualizar dispara a 2, que falha.
  const ordem = criarOrdemDasLeituras();
  const publicar = ordem.sair();
  const atualizar = ordem.sair();
  assert.equal(ordem.erroVale(atualizar), true, 'a falha da última aparece');
  // "Só a última que saiu" descartava esta — e os publicados voltavam a "prontos".
  assert.equal(ordem.aplicar(publicar), true);
});

test('leitura mais velha que chega depois de uma mais nova não entra', () => {
  const ordem = criarOrdemDasLeituras();
  const velha = ordem.sair();
  const nova = ordem.sair();
  assert.equal(ordem.aplicar(nova), true);
  assert.equal(ordem.aplicar(velha), false, 'punha de volta a rota de antes da baixa');
  assert.equal(ordem.erroVale(velha), false, 'falha antiga com uma nova a caminho não assusta');
});

test('em ordem, todas entram', () => {
  const ordem = criarOrdemDasLeituras();
  const um = ordem.sair();
  assert.equal(ordem.aplicar(um), true);
  const dois = ordem.sair();
  assert.equal(ordem.aplicar(dois), true);
  assert.equal(ordem.aplicar(dois), false, 'a mesma resposta não entra duas vezes');
});
