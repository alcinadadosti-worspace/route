import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alternarGrupo, estadoDoGrupo, gruposNoPainel } from './selecaoCidades.js';

const PRONTOS = new Set(['pi1', 'pi2', 'fd1', 'pe1', 'pe2']);
const PIACABUCU = ['pi1', 'pi2'];
const FELIZ_DESERTO = ['fd1'];

test('clicar numa segunda cidade SOMA à seleção, não troca', () => {
  // O que o usuário não conseguia: marcar um bloco a mais.
  const um = alternarGrupo(PIACABUCU, PRONTOS, new Set());
  const dois = alternarGrupo(FELIZ_DESERTO, PRONTOS, um);
  assert.deepEqual([...dois].sort(), ['fd1', 'pi1', 'pi2']);
});

test('clicar de novo numa cidade marcada tira só ela', () => {
  const sel = new Set(['pi1', 'pi2', 'fd1', 'avulso']);
  assert.deepEqual([...alternarGrupo(PIACABUCU, PRONTOS, sel)].sort(), ['avulso', 'fd1']);
});

test('cidade marcada em parte: o clique completa, e o estado diz "em parte"', () => {
  const sel = new Set(['pi1']);
  assert.equal(estadoDoGrupo(PIACABUCU, PRONTOS, sel).marcado, 'mixed');
  assert.deepEqual([...alternarGrupo(PIACABUCU, PRONTOS, sel)].sort(), ['pi1', 'pi2']);
});

test('pedido que já saiu numa rota não conta — a cidade não fica presa "em parte"', () => {
  // pi2 foi publicado depois que a sugestão chegou: não está mais pronto.
  const prontos = new Set(['pi1', 'fd1']);
  const sel = new Set(['pi1']);
  const estado = estadoDoGrupo(PIACABUCU, prontos, sel);
  assert.deepEqual(estado.vivos, ['pi1']);
  assert.equal(estado.marcado, true);
  assert.deepEqual([...alternarGrupo(PIACABUCU, prontos, sel)], []);
  // E não volta para a seleção ao marcar a cidade de novo.
  assert.deepEqual([...alternarGrupo(PIACABUCU, prontos, new Set())], ['pi1']);
});

test('cidades calculadas no painel: o pronto de agora entra no cartão, e a cidade nova ganha o seu', () => {
  const ponto = { lat: -10.28, lng: -36.58 };
  const cliente = (municipio: string, coordenada: { lat: number; lng: number } | null = ponto) =>
    ({ enderecoFiscal: { municipio }, coordenada }) as never;
  const clientes = {
    pe: cliente('PENEDO'),
    pe2: cliente('Penedo'),
    ig: cliente('IGREJA NOVA', { lat: -10.12, lng: -36.66 }),
    semPonto: cliente('PENEDO', null),
  };
  const pedido = (id: string, clienteId: string, extra: Record<string, unknown> = {}) =>
    ({ id, clienteId, status: 'pronto_para_rota', cdId: 'penedo', ...extra }) as never;
  const cds = { penedo: { coordenada: { lat: -10.2807606, lng: -36.5594998 } } };
  const antes = [pedido('a', 'pe'), pedido('b', 'pe')];
  // Depois do "Atualizar": c ficou pronto em Penedo (grafia diferente), d em
  // Igreja Nova — cidade que não tinha cartão nenhum.
  const depois = [
    ...antes,
    pedido('c', 'pe2'),
    pedido('d', 'ig'),
    pedido('e', 'pe', { cdId: 'palmeira' }), // outro galpão
    pedido('f', 'pe', { cdId: null }), // CD não reconhecido: entra
    pedido('g', 'semPonto'), // sem ponto: não entra
    pedido('h', 'pe', { status: 'em_rota' }),
    // Entrega em local diverso (8.4): vale o ponto e a cidade do pedido.
    pedido('i', 'semPonto', {
      usarEnderecoEntrega: true,
      enderecoEntrega: { municipio: 'PIAÇABUÇU' },
      coordenadaEntrega: { lat: -10.4, lng: -36.43 },
    }),
  ];
  assert.deepEqual(gruposNoPainel(antes, clientes, cds, 'penedo').map((g) => g.ids), [['a', 'b']]);
  const grupos = gruposNoPainel(depois, clientes, cds, 'penedo');
  const porCidade = Object.fromEntries(grupos.map((g) => [g.municipio, g.ids.sort()]));
  assert.deepEqual(porCidade, { PENEDO: ['a', 'b', 'c', 'f'], 'IGREJA NOVA': ['d'], PIAÇABUÇU: ['i'] });
  // O clique no cartão marca os prontos de agora, não os de quando o botão foi clicado.
  const penedo = grupos.find((g) => g.municipio === 'PENEDO')!;
  const prontos = new Set(['a', 'b', 'c', 'd', 'f', 'i']);
  assert.deepEqual([...alternarGrupo(penedo.ids, prontos, new Set())].sort(), ['a', 'b', 'c', 'f']);
  assert.equal(estadoDoGrupo(penedo.ids, prontos, new Set(['a', 'b'])).marcado, 'mixed');
});
