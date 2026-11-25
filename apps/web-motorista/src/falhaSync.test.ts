import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  depoisDaReconciliacao,
  falhasDasEnviadas,
  juntarFalha,
  podarEnviadas,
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

test('conferência da fila na abertura: o que a rota do SERVIDOR diz do que este aparelho mandou', () => {
  // Sintoma: confirmação feita sem sinal, o WhatsApp do recibo matou o app, e
  // a recusa ao voltar a rede não avisava nada — os .catch tinham morrido.
  const rota = {
    paradas: [
      { pedidoId: 'p1', status: 'entregue' },
      { pedidoId: 'p2', status: 'em_rota' },
    ],
    excecoes: [{ pedidoId: 'e1', status: 'insucesso' }],
  };
  assert.deepEqual(falhasDasEnviadas([{ pedidoId: 'p1' }, { pedidoId: 'e1' }], rota), []);
  // Lote recusado: a parada ficou "em rota" (a API devolve pelo registro).
  assert.deepEqual(falhasDasEnviadas([{ pedidoId: 'p2' }], rota), ['confirmacao']);
  // Pedido tirado da rota no escritório: o registro foi recusado junto.
  assert.deepEqual(falhasDasEnviadas([{ pedidoId: 'p9' }, { pedidoId: 'p2' }], rota).sort(), ['confirmacao', 'registro']);
  // Rota desfeita.
  assert.deepEqual(falhasDasEnviadas([{ pedidoId: 'p1' }], null), ['registro']);
});

test('ENTREGUE do app vencido por "não entregue" do painel pede a conferência', () => {
  // O escritório deu a baixa antes de o celular sincronizar: a parada diz
  // "insucesso" (não "em rota"), e a conferência calava — o pedido entregue
  // ficava na montagem.
  const baixa = { em: '2026-11-17T20:00:00Z', por: 'admin' };
  const rota = {
    paradas: [
      { pedidoId: 'p1', status: 'insucesso', baixaNoPainel: baixa },
      { pedidoId: 'p2', status: 'insucesso' },
    ],
  };
  assert.deepEqual(falhasDasEnviadas([{ pedidoId: 'p1', resultado: 'entregue' }], rota), ['confirmacao']);
  // Ausente dele e "não entregue" do painel dizem o mesmo.
  assert.deepEqual(falhasDasEnviadas([{ pedidoId: 'p1', resultado: 'insucesso' }], rota), []);
  // Insucesso registrado pelo próprio app: nada a conferir.
  assert.deepEqual(falhasDasEnviadas([{ pedidoId: 'p2', resultado: 'entregue' }], rota), []);
  // Guardada antes do campo `resultado`: como antes.
  assert.deepEqual(falhasDasEnviadas([{ pedidoId: 'p1' }], rota), []);
});

test('a lista guardada de confirmações não cresce para sempre', () => {
  const agora = Date.parse('2026-11-17T12:00:00Z');
  const velha = { rotaId: 'r', pedidoId: 'a', em: agora - 8 * 86_400_000 };
  const nova = { rotaId: 'r', pedidoId: 'b', em: agora - 60_000 };
  assert.deepEqual(podarEnviadas([velha, nova], agora), [nova]);
  const muitas = Array.from({ length: 350 }, (_, i) => ({ rotaId: 'r', pedidoId: String(i), em: agora }));
  const podadas = podarEnviadas(muitas, agora);
  assert.equal(podadas.length, 300);
  assert.equal(podadas.at(-1)!.pedidoId, '349');
});
