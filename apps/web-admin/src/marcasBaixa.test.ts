import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ParadaRota, ResultadoBaixa, Rota } from '@rota/shared';
import { avisoDasMarcasTiradas, confirmadasPeloApp, podarMarcasBaixa } from './marcasBaixa.js';

const parada = (pedidoId: string, nome: string, status: ParadaRota['status']) =>
  ({ pedidoId, nome, status }) as ParadaRota;

test('marca de parada que o app resolveu enquanto o Admin marcava sai da baixa', () => {
  // "Marcar as que faltam" com A e B em rota; o sync do app confirmou A depois.
  const marcas: Record<string, ResultadoBaixa> = { A: 'entregue', B: 'entregue', E1: 'nao_entregue' };
  const rota = {
    paradas: [parada('A', 'ANA', 'entregue'), parada('B', 'BIA', 'em_rota')],
    excecoes: [{ ...parada('E1', 'SITIO', 'em_rota') }],
  };
  const r = podarMarcasBaixa(marcas, rota);
  assert.deepEqual(r.marcas, { B: 'entregue', E1: 'nao_entregue' });
  assert.deepEqual(r.tiradas, [{ pedidoId: 'A', nome: 'ANA' }]);
});

test('parada que saiu da rota (pedido apagado) também perde a marca', () => {
  const r = podarMarcasBaixa({ X: 'entregue' }, { paradas: [parada('B', 'BIA', 'em_rota')] });
  assert.deepEqual(r.marcas, {});
  assert.deepEqual(r.tiradas, [{ pedidoId: 'X', nome: null }]);
});

test('nada a tirar devolve o MESMO objeto (o efeito não redesenha em laço)', () => {
  const marcas: Record<string, ResultadoBaixa> = { B: 'entregue' };
  assert.equal(podarMarcasBaixa(marcas, { paradas: [parada('B', 'BIA', 'em_rota')] }).marcas, marcas);
  const vazio = {};
  assert.equal(podarMarcasBaixa(vazio, undefined).marcas, vazio);
});

test('o aviso diz quem saiu, sem placeholder vazando', () => {
  const texto = avisoDasMarcasTiradas([{ nome: 'ANA' }, { nome: null }]);
  assert.match(texto, /^A marca de baixa saiu de: ANA, 1 parada\(s\) que saíram da rota\./);
  assert.doesNotMatch(texto, /undefined|null|\$\{/);
});

test('confirmadas pelo app: resolvidas sem a marca da baixa, exceções incluídas', () => {
  const baixa = { em: '2026-11-16T10:00:00-03:00', por: 'admin' };
  const rota = {
    paradas: [
      { status: 'entregue' },
      { status: 'insucesso', baixaNoPainel: baixa },
      { status: 'em_rota' },
    ],
    excecoes: [{ status: 'entregue' }],
  } as unknown as Rota;
  assert.equal(confirmadasPeloApp(rota), 2);
});
