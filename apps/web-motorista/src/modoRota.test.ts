import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buscarParadas } from './modoRota.js';

// Nomes e ruas inventados.
const paradas = [
  { cliente: 'MARIA DO SOCORRO SILVA', endereco: 'RUA DAS FLORES, 12 — CENTRO, IGACI', rotulo: 'PARADA 07', numeroPedido: '537591218' },
  { cliente: 'MARIA JOSÉ SANTOS', endereco: 'POVOADO LAGOA, S/N — ZONA RURAL, PALMEIRA DOS ÍNDIOS', rotulo: 'PARADA 12', numeroPedido: '537591300' },
  { cliente: 'JOANA PEREIRA', endereco: 'SÍTIO BOA VISTA — ZONA RURAL, IGACI', rotulo: 'E1', numeroPedido: null, numeroNota: 291985 },
];
const nomes = (r: typeof paradas) => r.map((p) => p.cliente.split(' ')[0] + ' ' + p.cliente.split(' ')[1]);

test('sem termo, tudo', () => {
  assert.equal(buscarParadas(paradas, '').length, 3);
  assert.equal(buscarParadas(paradas, '   ').length, 3);
});

test('nome sem acento e sem caixa; cada palavra tem de aparecer', () => {
  assert.deepEqual(nomes(buscarParadas(paradas, 'maria')), ['MARIA DO', 'MARIA JOSÉ']);
  assert.deepEqual(nomes(buscarParadas(paradas, 'maria jose')), ['MARIA JOSÉ']);
  assert.deepEqual(nomes(buscarParadas(paradas, 'maria igaci')), ['MARIA DO']);
  assert.deepEqual(nomes(buscarParadas(paradas, 'sitio')), ['JOANA PEREIRA']);
});

test('número do pedido, da nota e da parada — com ou sem o zero do papel', () => {
  assert.deepEqual(nomes(buscarParadas(paradas, '537591300')), ['MARIA JOSÉ']);
  assert.deepEqual(nomes(buscarParadas(paradas, '291985')), ['JOANA PEREIRA']);
  assert.deepEqual(nomes(buscarParadas(paradas, '7')), ['MARIA DO']);
  assert.deepEqual(nomes(buscarParadas(paradas, '07')), ['MARIA DO']);
  assert.deepEqual(nomes(buscarParadas(paradas, 'e1')), ['JOANA PEREIRA']);
  // Pedaço do pedido também acha (o motorista lê os últimos dígitos da caixa).
  assert.deepEqual(nomes(buscarParadas(paradas, '1218')), ['MARIA DO']);
});
