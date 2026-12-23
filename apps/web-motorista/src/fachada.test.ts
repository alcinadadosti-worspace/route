import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pedirFotoDaFachada } from './fachada.js';

const base = { entregue: true, naPortaDela: true, entregaEmOutroLocal: false, jaTemFoto: false };

test('pede a fachada na porta dela, numa entrega, quando ainda não há foto', () => {
  assert.equal(pedirFotoDaFachada(base), true);
});

test('não pede: longe da porta, outro local, já tem foto, insucesso', () => {
  assert.equal(pedirFotoDaFachada({ ...base, naPortaDela: false }), false);
  assert.equal(pedirFotoDaFachada({ ...base, entregaEmOutroLocal: true }), false);
  assert.equal(pedirFotoDaFachada({ ...base, jaTemFoto: true }), false);
  assert.equal(pedirFotoDaFachada({ ...base, entregue: false }), false);
});
