import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ParadaRota, Rota } from '@rota/shared';
import {
  confirmacoesForaDaRota,
  distanciaDaConfirmacao,
  fundirAcompanhamento,
  type RotaAcompanhada,
} from './acompanhamento.js';
import { confirmadasPeloApp } from './marcasBaixa.js';

const BAIXA = { em: '2026-11-16T15:00:00.000Z', por: 'admin' };

function parada(pedidoId: string, extra: Partial<ParadaRota> = {}): ParadaRota {
  return {
    pedidoId,
    clienteId: `c-${pedidoId}`,
    nome: pedidoId.toUpperCase(),
    coordenada: { lat: -9.4, lng: -36.6 },
    status: 'em_rota',
    ...extra,
  } as ParadaRota;
}

function rota(paradas: ParadaRota[], excecoes?: Rota['excecoes']): Pick<Rota, 'status' | 'concluidaEm' | 'paradas' | 'excecoes'> {
  return { status: 'em_execucao', concluidaEm: null, paradas, ...(excecoes ? { excecoes } : {}) };
}

function vinda(r: ReturnType<typeof rota>, mudar: (p: RotaAcompanhada['paradas'][number]) => RotaAcompanhada['paradas'][number] = (p) => p): RotaAcompanhada {
  return {
    id: 'r',
    status: r.status,
    concluidaEm: r.concluidaEm ?? null,
    paradas: r.paradas.map((p) =>
      mudar({
        pedidoId: p.pedidoId,
        status: p.status,
        avisadoEm: p.avisadoEm ?? null,
        chegouEm: p.chegouEm ?? null,
        baixaNoPainel: p.baixaNoPainel ?? null,
      }),
    ),
    excecoes: (r.excecoes ?? []).map((e) => ({ pedidoId: e.pedidoId, status: e.status, baixaNoPainel: e.baixaNoPainel ?? null })),
  };
}

test('fusão sem mudança devolve o MESMO objeto (o mapa não é recriado)', () => {
  const r = rota([parada('a'), parada('b')]);
  assert.equal(fundirAcompanhamento(r, vinda(r)), r);
});

test('baixa dada noutra aba chega COM a marca — não vira confirmação do app', () => {
  // Sintoma: a outra aba via "O motorista está confirmando esta rota pelo app"
  // e o chip sem "painel" numa parada baixada no escritório.
  const r = rota([parada('a'), parada('b')], [{ pedidoId: 'e', nome: 'E', endereco: 'x', status: 'em_rota' } as never]);
  const novo = vinda(r, (p) => (p.pedidoId === 'a' ? { ...p, status: 'entregue', baixaNoPainel: BAIXA } : p));
  novo.excecoes = [{ pedidoId: 'e', status: 'insucesso', baixaNoPainel: BAIXA }];
  const fundida = fundirAcompanhamento(r, novo);
  assert.notEqual(fundida, r);
  assert.deepEqual(fundida.paradas[0]!.baixaNoPainel, BAIXA);
  assert.deepEqual(fundida.excecoes![0]!.baixaNoPainel, BAIXA);
  assert.equal(confirmadasPeloApp(fundida), 0);
});

test('API anterior ao campo (sem baixaNoPainel) não apaga a marca que a tela já tinha', () => {
  const r = rota([parada('a', { status: 'entregue', baixaNoPainel: BAIXA }), parada('b')]);
  const novo = vinda(r, (p) => {
    const { baixaNoPainel: _fora, ...resto } = p;
    return p.pedidoId === 'b' ? { ...resto, status: 'entregue' } : resto;
  });
  const fundida = fundirAcompanhamento(r, novo);
  assert.deepEqual(fundida.paradas[0]!.baixaNoPainel, BAIXA);
  assert.equal(fundida.paradas[1]!.status, 'entregue');
  assert.equal(fundida.paradas[1]!.baixaNoPainel, undefined);
});

test('confirmação do app fora da rota: só parada EM ROTA com registro conta', () => {
  const r = rota([parada('a'), parada('b', { status: 'entregue' }), parada('c')], [
    { pedidoId: 'e', nome: 'E', endereco: 'x', status: 'em_rota' } as never,
  ]);
  assert.equal(confirmacoesForaDaRota(r, {}), 0);
  assert.equal(confirmacoesForaDaRota(r, { a: {}, b: {}, e: {} }), 2);
  // "Não entregue" dado no painel e ENTREGUE do app chegando depois conta;
  // ausente do app sobre a mesma baixa, não.
  const comBaixa = rota([parada('a', { status: 'insucesso', baixaNoPainel: BAIXA })]);
  assert.equal(confirmacoesForaDaRota(comBaixa, { a: { resultado: 'entregue' } }), 1);
  assert.equal(confirmacoesForaDaRota(comBaixa, { a: { resultado: 'ausente' } }), 0);
});

test('distância da confirmação mede contra o local CONFIRMADO, não o endereço velho', () => {
  // Sintoma: "confirmado a 3336 m do ponto do cliente" — o motorista estava
  // na porta certa; o ponto da parada era o do endereço antigo.
  const porta = { lat: -9.4, lng: -36.63 };
  const p = parada('a'); // ponto da parada: endereço do romaneio, ~3,3 km dali
  const confirmada = { statusMapeamento: 'mapeado' as const, coordenada: porta };
  assert.equal(distanciaDaConfirmacao(porta, p, confirmada), 'confirmado a 0 m do local confirmado da cliente');

  const aConfirmar = { statusMapeamento: 'geocodificado' as const, coordenada: p.coordenada };
  assert.match(distanciaDaConfirmacao(porta, p, aConfirmar), /^confirmado a 3,3 km do ponto do endereço \(local da cliente ainda não confirmado\)$/);

  // Entrega combinada noutro local: a régua é o ponto da parada.
  const outroLocal = parada('a', { entregaEmOutroLocal: true });
  assert.equal(distanciaDaConfirmacao(outroLocal.coordenada, outroLocal, confirmada), 'confirmado a 0 m do local de entrega combinado');

  assert.equal(distanciaDaConfirmacao(null, p, confirmada), 'sem posição (GPS indisponível na hora)');
});
