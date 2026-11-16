import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExcecaoRota, ParadaRota } from '@rota/shared';
import { aplicarRemendos, aplicarRemendosNaRota, anotarRemendo, VALIDADE_REMENDO_MS, type Remendos } from './remendos.js';
import { paradasComResultado, resultadoNaRota } from './registroEntrega.js';

// Paradas inventadas: só o que a regra lê.
const p = (pedidoId: string, status: ParadaRota['status'] = 'em_rota', extra: Partial<ParadaRota> = {}) =>
  ({ pedidoId, status, ...extra }) as ParadaRota;
const statusDe = (paradas: ParadaRota[]) => paradas.map((x) => `${x.pedidoId}:${x.status}`);
const T0 = 1_000_000;

test('duas confirmações acordadas pelo MESMO fix: a segunda não desfaz a primeira', () => {
  // O snapshot que a tela tem nas duas — o da primeira ainda não voltou.
  const snapshot = [p('A'), p('B'), p('C')];
  let remendos: Remendos = new Map();

  // Confirmação de A, montada do snapshot.
  const a = paradasComResultado(aplicarRemendos(snapshot, remendos, T0).paradas, 'A', 'entregue', [], 'Maria', 'iso-a');
  remendos = anotarRemendo(remendos, 'A', a.campos, T0);

  // Confirmação de B, seguida, montada do MESMO snapshot velho.
  const efetivas = aplicarRemendos(snapshot, remendos, T0 + 2);
  const b = paradasComResultado(efetivas.paradas, 'B', 'entregue', [], null, 'iso-b');

  assert.deepEqual(statusDe(b.paradas), ['A:entregue', 'B:entregue', 'C:em_rota']);
  assert.equal(b.paradas[0]!.recebidoPor, 'Maria', 'o nome de quem recebeu A também sobrevive');
  assert.equal(b.paradas[0]!.confirmadaEm, 'iso-a');
});

test('remendo já refletido no array sai da lista — o snapshot volta a mandar', () => {
  const remendos = anotarRemendo(new Map(), 'A', { status: 'entregue', confirmadaEm: 'iso-a', recebidoPor: null }, T0);
  const comA = [p('A', 'entregue', { confirmadaEm: 'iso-a', recebidoPor: null }), p('B')];
  const { paradas, restantes } = aplicarRemendos(comA, remendos, T0 + 5);
  assert.equal(restantes.size, 0);
  assert.deepEqual(paradas, comA, 'sem remendo a aplicar, o array sai como veio');
});

test('remendo vencido não sobrescreve o que está na tela (ex.: mudança do escritório)', () => {
  const remendos = anotarRemendo(new Map(), 'A', { avisadoEm: 'iso-aviso' }, T0);
  const tela = [p('A', 'em_rota', { avisadoEm: 'iso-escritorio' })];
  const { paradas, restantes } = aplicarRemendos(tela, remendos, T0 + VALIDADE_REMENDO_MS + 1);
  assert.equal(paradas[0]!.avisadoEm, 'iso-escritorio');
  assert.equal(restantes.size, 0);
});

test('relógio que voltou também vence o remendo — nada fica valendo para sempre', () => {
  const remendos = anotarRemendo(new Map(), 'A', { chegouEm: 'iso' }, T0);
  const { paradas, restantes } = aplicarRemendos([p('A')], remendos, T0 - 1);
  assert.equal(paradas[0]!.chegouEm, undefined);
  assert.equal(restantes.size, 0);
});

test('remendo de parada que saiu da rota é descartado', () => {
  const remendos = anotarRemendo(new Map(), 'SAIU', { status: 'entregue' }, T0);
  const { paradas, restantes } = aplicarRemendos([p('A')], remendos, T0 + 1);
  assert.deepEqual(statusDe(paradas), ['A:em_rota']);
  assert.equal(restantes.size, 0);
});

test('duas escritas na mesma parada antes do snapshot voltar se somam', () => {
  let remendos: Remendos = anotarRemendo(new Map(), 'A', { status: 'entregue', confirmadaEm: 'iso-a' }, T0);
  remendos = anotarRemendo(remendos, 'A', { reciboEnviadoEm: 'iso-recibo' }, T0 + 1);
  const { paradas } = aplicarRemendos([p('A')], remendos, T0 + 2);
  assert.equal(paradas[0]!.status, 'entregue');
  assert.equal(paradas[0]!.reciboEnviadoEm, 'iso-recibo');
});

test('exceção confirmada pelo app: remendo vale nos DOIS arrays numa passada só', () => {
  const paradas = [p('A'), p('B')];
  const excecoes = [{ pedidoId: 'E', status: 'em_rota' } as ExcecaoRota];
  // Confirmação da exceção E, montada do snapshot.
  const e = resultadoNaRota(paradas, excecoes, 'E', 'entregue', 'Ana', 'iso-e')!;
  assert.equal(e.naExcecao, true);
  assert.equal(e.excecoes[0]!.status, 'entregue');
  assert.equal(e.excecoes[0]!.recebidoPor, 'Ana');
  assert.equal(e.statusRota, 'em_execucao', 'A e B ainda por entregar');
  let remendos: Remendos = anotarRemendo(new Map(), 'E', e.campos, T0);
  // Logo depois, confirmação de A sobre o snapshot velho: E não pode voltar a "em rota".
  const ef = aplicarRemendosNaRota(paradas, excecoes, remendos, T0 + 1);
  assert.equal(ef.excecoes[0]!.status, 'entregue');
  assert.equal(ef.restantes.has('E'), true, 'o remendo da exceção não cai como "parada que saiu"');
  const a = resultadoNaRota(ef.paradas, ef.excecoes, 'A', 'entregue', null, 'iso-a')!;
  assert.equal(a.naExcecao, false);
  assert.equal(a.excecoes[0]!.status, 'entregue');
  remendos = anotarRemendo(remendos, 'A', a.campos, T0 + 1);
  const b = resultadoNaRota(a.paradas, a.excecoes, 'B', 'ausente', null, 'iso-b')!;
  assert.equal(b.statusRota, 'concluida', 'exceção resolvida conta para fechar a rota');
});

test('pedido que saiu da rota no escritório: nada a aplicar', () => {
  assert.equal(resultadoNaRota([p('A')], [], 'X', 'entregue', null, 'iso'), null);
});
