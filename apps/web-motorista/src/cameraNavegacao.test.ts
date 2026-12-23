import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cameraSeguindo, rumoValido, INCLINACAO_SEGUINDO } from './cameraNavegacao.js';

test('seguindo: câmera inclinada, girada para o rumo, veículo no terço de baixo', () => {
  const c = cameraSeguindo({ posicao: { lat: -10.18, lng: -36.83 }, rumo: 90, giroAtual: 0, modoTrilha: false, alturaDaTelaPx: 700 });
  assert.deepEqual(c.center, [-36.83, -10.18]);
  assert.equal(c.bearing, 90);
  assert.equal(c.pitch, INCLINACAO_SEGUINDO);
  assert.equal(c.padding.top, 280);
  assert.ok(cameraSeguindo({ posicao: { lat: 0, lng: 0 }, rumo: 0, giroAtual: 0, modoTrilha: true, alturaDaTelaPx: 700 }).zoom > c.zoom);
});

test('sem rumo, a câmera mantém o giro que tinha (não volta para o norte)', () => {
  const c = cameraSeguindo({ posicao: { lat: 0, lng: 0 }, rumo: null, giroAtual: 213, modoTrilha: false, alturaDaTelaPx: 0 });
  assert.equal(c.bearing, 213);
  assert.equal(c.padding.top, 0);
});

test('rumo válido: normaliza e recusa lixo', () => {
  assert.equal(rumoValido(370), 10);
  assert.equal(rumoValido(-90), 270);
  assert.equal(rumoValido(0), 0);
  assert.equal(rumoValido(null), null);
  assert.equal(rumoValido(Number.NaN), null);
});
