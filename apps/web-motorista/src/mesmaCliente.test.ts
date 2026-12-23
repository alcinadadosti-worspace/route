import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ParadaRota } from '@rota/shared';
import { outrasNotasDaCliente } from './mesmaCliente.js';

const p = (pedidoId: string, clienteId: string, extra: Partial<ParadaRota> = {}) =>
  ({ pedidoId, clienteId, status: 'em_rota', nome: 'X', numeroNota: Number(pedidoId), ...extra }) as ParadaRota;

test('as outras notas da mesma cliente que ainda esperam vão junto', () => {
  const paradas = [p('1', 'a'), p('2', 'b'), p('3', 'a'), p('4', 'a')];
  assert.deepEqual(outrasNotasDaCliente(paradas, '1').map((x) => x.pedidoId), ['3', '4']);
  assert.deepEqual(outrasNotasDaCliente(paradas, '2'), []);
});

test('nota já resolvida, de outro local ou desconhecida não vai junto', () => {
  const paradas = [
    p('1', 'a'),
    p('2', 'a', { status: 'entregue' }),
    p('3', 'a', { status: 'insucesso' }),
    p('4', 'a', { entregaEmOutroLocal: true }),
    p('5', 'a'),
  ];
  assert.deepEqual(outrasNotasDaCliente(paradas, '1').map((x) => x.pedidoId), ['5']);
  // A de outro local leva só as outras do MESMO local (nenhuma aqui).
  assert.deepEqual(outrasNotasDaCliente(paradas, '4'), []);
  assert.deepEqual(outrasNotasDaCliente(paradas, '99'), []);
});
